"""Photo side of the report analyser: finds cracks in concrete / masonry photos and writes the "what the photos show" description.

The classifier is trained on SDNET2018 (256x256 px tiles of concrete). A phone photo is much larger, so each photo is cut into tiles the
same way and every tile is scored; the photo is judged by its worst tiles. It can ONLY judge cracks in concrete-like surfaces. It cannot
see wiring, plumbing, furniture or equipment faults, and the description says so.
"""
import io, json
import numpy as np
import torch
from PIL import Image, ImageOps, ImageFilter
from torchvision import transforms as T
from common import MODELS_DIR

TILE, MAX_SIDE, MAX_TILES = 256, 1536, 36
CONFIDENT = 0.90   # a crack is only reported as "visible" at this probability or higher; 0.5-0.9 is worded as "may show"
MIN_CONCRETE_SHARE = 0.60   # the crack check runs only if at least this share of the photo's tiles look like concrete / plaster
LIMITATION = "This photo check only recognises cracks in concrete and masonry; it cannot judge wiring, plumbing, furniture or equipment from a photo."


class VisionEngine:
    def __init__(self):
        self.loaded = False; self.metrics = {}; self.reload()

    def reload(self):
        weights, meta = MODELS_DIR / "damage_classifier.pth", MODELS_DIR / "class_names.json"
        if not (weights.exists() and meta.exists()): self.loaded = False; return
        from train_vision import build_model
        cfg = json.loads(meta.read_text()); self.classes = cfg["classes"]; self.temp = float(cfg.get("temperature", 1.0)); size = cfg["image_size"]
        self.model = build_model(len(self.classes), pretrained=False); self.model.load_state_dict(torch.load(weights, map_location="cpu")); self.model.eval()
        self.crack_idx = self.classes.index("crack"); from texture_profile import ConcreteProfile; self.profile = ConcreteProfile()
        self.tf = T.Compose([T.Resize((size, size)), T.ToTensor(), T.Normalize(cfg["mean"], cfg["std"])])
        mfile = MODELS_DIR / "vision_metrics.json"; self.metrics = json.loads(mfile.read_text()) if mfile.exists() else {}
        self.loaded = True

    # --------------------------------------------------------------------------------------------------------------- one photo
    def _tiles(self, img: Image.Image) -> list:
        w, h = img.size
        if min(w, h) < TILE: return [img.resize((TILE, TILE))]
        scale = min(1.0, MAX_SIDE / max(w, h)); img = img.resize((max(TILE, int(w * scale)), max(TILE, int(h * scale))))
        w, h = img.size; xs = list(range(0, w - TILE + 1, TILE)) or [0]; ys = list(range(0, h - TILE + 1, TILE)) or [0]
        boxes = [(x, y, x + TILE, y + TILE) for y in ys for x in xs]
        if len(boxes) > MAX_TILES: boxes = [boxes[i] for i in np.linspace(0, len(boxes) - 1, MAX_TILES).astype(int)]
        return [img.crop(b) for b in boxes]

    @torch.no_grad()
    def _score(self, tiles: list) -> np.ndarray:
        probs = []
        for i in range(0, len(tiles), 16):
            logits = self.model(torch.stack([self.tf(t) for t in tiles[i:i + 16]])) / self.temp
            probs.append(torch.softmax(logits, 1)[:, self.crack_idx].numpy())
        return np.concatenate(probs)

    @staticmethod
    def _stats(img: Image.Image) -> dict:
        small = img.resize((256, int(256 * img.size[1] / img.size[0]))) if img.size[0] > 256 else img
        a = np.asarray(small.convert("RGB")).astype(np.float32) / 255; gray = np.asarray(small.convert("L")).astype(np.float32)
        mx, mn = a.max(2), a.min(2); sat = float(np.mean((mx - mn) / np.maximum(mx, 1e-6)))
        lap = np.asarray(small.convert("L").filter(ImageFilter.Kernel((3, 3), (0, 1, 0, 1, -4, 1, 0, 1, 0), 1, 128)), dtype=np.float32) - 128
        return {"brightness": float(gray.mean() / 255), "sharpness": float(lap.var()), "saturation": sat}

    @staticmethod
    def _flat_fraction(tile: Image.Image) -> float:
        """Share of 16x16 blocks that are perfectly smooth. Real concrete/plaster is grainy (SDNET2018: 99% of tiles are under 0.13);
        screenshots, flat colours and many object photos are far smoother."""
        g = np.asarray(tile.convert("L").resize((256, 256)), dtype=np.float32)
        b = g.reshape(16, 16, 16, 16).transpose(0, 2, 1, 3).reshape(-1, 256)
        return float((b.std(1) < 1.5).mean())

    def analyse_one(self, data: bytes, surface_ok: bool = False) -> dict:
        img = ImageOps.exif_transpose(Image.open(io.BytesIO(data))).convert("RGB"); st = self._stats(img)
        res = {"width": img.size[0], "height": img.size[1], **st, "concrete_like": st["saturation"] < 0.5}
        res["quality_issue"] = None
        if st["brightness"] < 0.18: res["quality_issue"] = "very dark"
        elif st["sharpness"] < 12: res["quality_issue"] = "blurry"
        elif min(img.size) < 200: res["quality_issue"] = "low resolution"
        if self.loaded:
            tiles = self._tiles(img); p = self._score(tiles)
            if self.profile.loaded:
                # Which tiles look like the concrete the model was trained on? Only those are judged for cracks.
                inside = self.profile.inside(tiles)
                if surface_ok: inside = np.ones_like(inside, dtype=bool)      # CLIP is sure the photo is a concrete / plaster surface
                res["concrete_fraction"] = float(inside.mean())
                res["concrete_like"] = res["concrete_fraction"] >= MIN_CONCRETE_SHARE
                p = np.where(inside, p, 0.0)
            else:   # no profile fitted yet: fall back to the simple smoothness check
                res["texture_flat"] = float(np.median([self._flat_fraction(t) for t in tiles]))
                res["concrete_like"] = res["concrete_like"] and res["texture_flat"] < 0.35
                res["concrete_fraction"] = 1.0 if res["concrete_like"] else 0.0
            res.update(tiles=int(len(p)), max_crack_prob=float(p.max()), mean_crack_prob=float(p.mean()), cracked_tiles=int((p >= 0.5).sum()))
        return res

    # --------------------------------------------------------------------------------------------------------------- all photos
    def analyse(self, photos: list, surface_ok: list | None = None) -> dict:
        """photos: list of raw image bytes. Returns {'description', 'crack_prob', 'crack_found', 'photos': [...], 'quality_issue'}"""
        if not photos:
            return {"description": "No photograph was attached, so nothing could be checked visually.", "crack_prob": 0.0, "crack_found": False, "possible_crack": False, "checked": False, "photos": [], "quality_issue": None, "analysed": False}
        results, errors = [], 0
        for i, raw in enumerate(photos[:6]):
            try: results.append(self.analyse_one(raw, bool(surface_ok and i < len(surface_ok) and surface_ok[i])))
            except Exception: errors += 1
        if not results:
            return {"description": "A photo was attached but could not be read as an image.", "crack_prob": 0.0, "crack_found": False, "possible_crack": False, "checked": False, "photos": [], "quality_issue": "unreadable", "analysed": False}
        if not self.loaded:
            return {"description": f"{len(results)} photo(s) attached. The photo model is not trained yet, so they were not analysed.", "crack_prob": 0.0, "crack_found": False, "possible_crack": False, "checked": False, "photos": results, "quality_issue": None, "analysed": False}
        sentences = []
        for i, r in enumerate(results, 1):
            tag = f"Photo {i}" if len(results) > 1 else "The photo"
            p, k, n = r["max_crack_prob"], r["cracked_tiles"], r["tiles"]
            if not r["concrete_like"]:   # a screenshot, a plain colour, an object: the crack model would only be guessing
                r["crack_checked"] = False; r["max_crack_prob"] = 0.0
                share = r.get("concrete_fraction", 0.0)
                s = (f"{tag} does not look like a bare concrete or plaster surface (only {share:.0%} of it does), so no crack check was made." if share > 0
                     else f"{tag} does not look like a bare concrete or plaster surface, so no crack check was made.")
            else:
                r["crack_checked"] = True
                if p >= CONFIDENT: s = f"{tag} shows visible cracking on the surface (found in {k} of {n} area{'s' if n != 1 else ''} checked; strongest match {p:.0%})."
                elif p >= 0.5: s = f"{tag} may show fine cracks, but the model is not sure (strongest match {p:.0%}); a closer photo would help."
                else: s = f"{tag} shows no cracks on the surface in the {n} area{'s' if n != 1 else ''} checked."
            if r["quality_issue"]: s += f" The image is {r['quality_issue']}."
            sentences.append(s)
        best = max(results, key=lambda r: r["max_crack_prob"]); issue = next((r["quality_issue"] for r in results if r["quality_issue"]), None)
        return {"description": " ".join(sentences[:3]) + " " + LIMITATION, "crack_prob": best["max_crack_prob"],
                "crack_found": best["max_crack_prob"] >= CONFIDENT, "possible_crack": best["max_crack_prob"] >= 0.5, "checked": any(r.get("crack_checked") for r in results),
                "photos": results, "quality_issue": issue, "analysed": True}
