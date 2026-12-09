"""Fit the 'looks like concrete' profile from the SDNET training tiles.   Run: ml\\.venv\\Scripts\\python.exe ml\\fit_concrete_profile.py"""
import json
import numpy as np
from PIL import Image
from sklearn.covariance import LedoitWolf
from common import IMAGES_DIR
from texture_profile import tile_features, NAMES, PROFILE_FILE, ConcreteProfile


def features_of(split: str) -> np.ndarray:
    files = sorted((IMAGES_DIR / split).rglob("*.jpg")); return np.stack([tile_features(Image.open(f)) for f in files])


train = features_of("train"); mean, scale = train.mean(0), train.std(0) + 1e-9
z = (train - mean) / scale; cov = LedoitWolf().fit(z); prec = cov.precision_
d = np.einsum("ij,jk,ik->i", z, prec, z); threshold = float(np.percentile(d, 99))    # 99% of real training tiles are inside
PROFILE_FILE.write_text(json.dumps({"features": NAMES, "mean": mean.tolist(), "scale": scale.tolist(), "precision": prec.tolist(), "threshold": threshold,
                                    "rule": "a tile is 'concrete-like' if its squared Mahalanobis distance <= threshold (99th percentile of the training tiles)"}, indent=1))
p = ConcreteProfile()
for split in ("val", "test"):
    inside = p.distance(features_of(split)) <= p.threshold; print(f"{split}: {inside.mean():.1%} of real concrete tiles are inside the profile ({int((~inside).sum())} of {len(inside)} rejected)")
print(f"train: 99.0% inside by construction; threshold {threshold:.1f}; saved {PROFILE_FILE}")
