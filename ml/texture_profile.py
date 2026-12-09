"""'Does this tile look like the concrete / plaster the crack model was trained on?'

The crack model only knows concrete (SDNET2018). Shown a fan or a wall socket it still has to answer "crack" or "no crack", so it can
make something up. This module measures what real concrete tiles look like statistically (grain, edges, colour, contrast) from the
training tiles, then flags tiles that fall outside that range, so the crack check can be skipped for them.

Fit once:  ml\\.venv\\Scripts\\python.exe ml\\fit_concrete_profile.py   ->  ml/models/concrete_profile.json
"""
import json
import numpy as np
from PIL import Image
from common import MODELS_DIR

PROFILE_FILE = MODELS_DIR / "concrete_profile.json"
NAMES = ["flat_blocks", "grain_strength", "grain_variation", "edge_share", "gradient_level", "colourfulness", "saturation", "brightness", "contrast", "fine_detail"]


def tile_features(tile: Image.Image) -> np.ndarray:
    rgb = np.asarray(tile.convert("RGB").resize((256, 256)), dtype=np.float32)
    g = rgb.mean(2)
    blocks = g.reshape(16, 16, 16, 16).transpose(0, 2, 1, 3).reshape(-1, 256).std(1)             # how grainy each 16x16 patch is
    gx, gy = np.abs(np.diff(g, axis=1))[:-1], np.abs(np.diff(g, axis=0))[:, :-1]; mag = gx + gy       # edge strength
    lap = np.abs(g[1:-1, 1:-1] * 4 - g[:-2, 1:-1] - g[2:, 1:-1] - g[1:-1, :-2] - g[1:-1, 2:])            # fine detail / noise
    r, gr, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]; rg, yb = r - gr, 0.5 * (r + gr) - b
    colour = np.sqrt(rg.std() ** 2 + yb.std() ** 2) + 0.3 * np.sqrt(rg.mean() ** 2 + yb.mean() ** 2)  # Hasler-Suesstrunk colourfulness
    mx, mn = rgb.max(2), rgb.min(2); sat = float(np.mean((mx - mn) / np.maximum(mx, 1.0)))
    return np.array([float((blocks < 1.5).mean()), float(np.log1p(blocks.mean())), float(blocks.std() / (blocks.mean() + 1e-3)), float((mag > 25).mean()),
                     float(np.log1p(mag.mean())), float(np.log1p(colour)), sat, float(g.mean() / 255), float(g.std() / 255), float(np.log1p(lap.mean()))], dtype=np.float64)


class ConcreteProfile:
    def __init__(self):
        self.loaded = False
        if PROFILE_FILE.exists():
            p = json.loads(PROFILE_FILE.read_text()); self.mean = np.array(p["mean"]); self.scale = np.array(p["scale"]); self.prec = np.array(p["precision"])
            self.threshold = float(p["threshold"]); self.info = p; self.loaded = True

    def distance(self, feats: np.ndarray) -> np.ndarray:
        z = (np.atleast_2d(feats) - self.mean) / self.scale
        return np.einsum("ij,jk,ik->i", z, self.prec, z)      # squared Mahalanobis distance from "typical concrete"

    def inside(self, tiles: list) -> np.ndarray:
        return self.distance(np.stack([tile_features(t) for t in tiles])) <= self.threshold
