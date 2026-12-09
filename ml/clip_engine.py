"""CLIP side of the photo analyser: zero-shot recognition of what a complaint photo shows (open_clip, ViT-B-32, OpenAI weights).

CLIP matches the photo against sentences like "a photo of a desk", so it needs no training. It is a guess, not proof:
  * items are only reported at CONFIDENT or above, and "other" prompts (a wall, a room, a person...) soak up photos of something else;
  * the damage read ("looks broken" / "looks intact") is a hint for the reviewer, never a severity: it is not trained on your data.
The model downloads once (about 350 MB) into the Hugging Face cache and then runs offline. If it is not installed the service works without it.
"""
import io
import torch
from PIL import Image, ImageOps

MODEL, PRETRAINED = "ViT-B-32-quickgelu", "openai"
CONFIDENT = 0.40   # measured: 220/225 furniture photos right, 5 wrong, 0/150 concrete tiles reported (0.60 missed 19)
# prompt label -> (name shown, group used for the text/photo comparison, Ratchet category or None)
ITEMS = {
    "a ceiling fan": ("fan", "fan", "Electrical"), "a table fan or stand fan": ("fan", "fan", "Electrical"),
    "a desk": ("desk", "table", "Furniture"), "a table": ("table", "table", "Furniture"), "a chair": ("chair", "chair", "Furniture"),
    "a bench": ("bench", "table", "Furniture"), "an almirah, wardrobe or cupboard": ("almirah", "almirah", "Furniture"),
    "a refrigerator": ("fridge", "fridge", "Electrical"), "a television": ("tv", "tv", "Electrical"),
    "a tube light": ("tube light", "light", "Electrical"), "a light bulb": ("bulb", "light", "Electrical"),
    "an electrical socket or switch": ("socket", "socket", "Electrical"), "a desktop computer": ("computer", "computer", "IT / Networking"),
    "a laptop": ("laptop", "computer", "IT / Networking"), "a computer monitor": ("monitor", "computer", "IT / Networking"),
    "a computer keyboard": ("keyboard", "computer", "IT / Networking"), "a computer mouse": ("mouse", "computer", "IT / Networking"),
    "a mobile phone": ("phone", "phone", "IT / Networking"),
}
OTHER = ["a concrete wall or floor", "a room interior", "a person", "a tap, sink or toilet", "a door or window", "a drawing or text", "something else"]
PROMPTS = list(ITEMS) + OTHER


class ClipEngine:
    def __init__(self):
        self.loaded = False; self.reload()

    def reload(self):
        self.loaded = False
        try:
            import open_clip
            self.model, _, self.pre = open_clip.create_model_and_transforms(MODEL, pretrained=PRETRAINED)
            self.model.eval(); tok = open_clip.get_tokenizer(MODEL); self.dev = "cpu"
            with torch.no_grad():
                self.text = self._norm(self.model.encode_text(tok([f"a photo of {p}" for p in PROMPTS])))
                self.dmg = {k: self._norm(self.model.encode_text(tok([f"a photo of a broken, damaged {k}", f"a photo of an intact, undamaged {k}"])))
                            for k in ("fan", "chair", "table", "light", "almirah")}
            self.loaded = True
        except Exception as e:    # not installed, offline on first run, ...: the service works without it
            print("CLIP not loaded:", e)

    @staticmethod
    def _norm(x): return x / x.norm(dim=-1, keepdim=True)

    @torch.no_grad()
    def _embed(self, data: bytes):
        img = ImageOps.exif_transpose(Image.open(io.BytesIO(data))).convert("RGB")
        return self._norm(self.model.encode_image(self.pre(img).unsqueeze(0)))

    @torch.no_grad()
    def probs(self, data: bytes) -> dict:
        e = self._embed(data); p = (100 * e @ self.text.T).softmax(-1)[0]
        return dict(zip(PROMPTS, p.tolist()))

    @torch.no_grad()
    def damage(self, data: bytes, group: str) -> float | None:
        """P('broken/damaged') against 'intact' for the item group, or None if there is no prompt for it."""
        if group not in self.dmg: return None
        return float((100 * self._embed(data) @ self.dmg[group].T).softmax(-1)[0][0])

    def closeup_items(self, photos: list, max_room=0.20, min_item=0.50) -> dict:
        """Items in photos that are clearly close-ups of one thing ('a room interior' < max_room and the top item >= min_item).
        Wide room photos are skipped: CLIP picks one item out of a busy room, so 'not seen' would not mean 'not there'.
        Measured on 21 real lab photos: room shots give the mentioned item 0.1-1% even when the room is full of it."""
        out = {}
        if not (self.loaded and photos): return out
        for raw in photos[:6]:
            try: p = self.probs(raw)
            except Exception: continue
            if p["a room interior"] >= max_room: continue
            items = {ITEMS[k][1]: v for k, v in p.items() if k in ITEMS}
            g = max(items, key=items.get)
            if items[g] >= min_item: out[g] = max(out.get(g, 0.0), items[g])
        return out

    def analyse(self, photos: list) -> dict:
        """{'found': {name: confidence}, 'groups': {group,...}, 'sentence': str, 'categories': {...}, 'damage_hint': str}. Empty if not loaded."""
        empty = {"found": {}, "groups": set(), "sentence": "", "categories": {}, "damage_hint": ""}
        if not (self.loaded and photos): return empty
        best, who = {}, {}
        for raw in photos[:6]:
            try:
                pr = self.probs(raw)
                grp = {}
                for p, v in pr.items():
                    if p in ITEMS: grp[ITEMS[p][1]] = grp.get(ITEMS[p][1], 0.0) + v      # near-twins (bulb / tube light) share the confidence
                for p, v in pr.items():
                    if p not in ITEMS: continue
                    name, g = ITEMS[p][0], ITEMS[p][1]
                    top = max((q for q in pr if q in ITEMS and ITEMS[q][1] == g), key=lambda q: pr[q] * (1.15 if q == 'a tube light' else 1.0))      # campus lights are mostly tube lights: break near-ties that way
                    if p == top and grp[g] > best.get(name, 0.0) and (g in ("light", "fan") or v >= CONFIDENT):
                        best[name] = grp[g] if g in ("light", "fan") else v; who[name] = raw
            except Exception: continue
        found = {k: v for k, v in best.items() if v >= CONFIDENT}
        if not found: return empty
        names = {ITEMS[p][0]: ITEMS[p] for p in ITEMS}
        parts = [f"{'an' if k[0] in 'aeiou' else 'a'} {k} ({v:.0%} match)" for k, v in sorted(found.items(), key=lambda x: -x[1])]
        top = max(found, key=found.get); hint = ""
        try:
            d = self.damage(who[top], names[top][1])
            if d is not None and d >= 0.75: hint = f"The {top} in the photo may look damaged (a weak hint, {d:.0%}); the reviewer should check."
        except Exception: pass
        return {"found": found, "groups": {names[k][1] for k in found}, "sentence": "The photo shows " + ", ".join(parts) + ".",
                "categories": {names[k][2]: 1 for k in found if names[k][2]}, "damage_hint": hint}
