"""How well does the 'looks like concrete' guard separate real concrete from everything else?   Run: ml\\.venv\\Scripts\\python.exe ml\\eval_guard.py"""
import csv, io, random
from pathlib import Path
import numpy as np
from PIL import Image
import analyzer
from common import IMAGES_DIR
random.seed(11); V = analyzer.vision_engine
def verdict(img):
    b = io.BytesIO(); img.convert("RGB").save(b, "JPEG", quality=90); o = V.analyse([b.getvalue()]); p = o["photos"][0]
    return p["concrete_fraction"], o["crack_found"], o["possible_crack"], o["crack_prob"]
rows = [r for r in csv.DictReader(open(IMAGES_DIR / "manifest.csv", encoding="utf-8")) if r["split"] == "test"]
print("== real concrete (must be accepted: crack check runs) ==")
single = [verdict(Image.open(IMAGES_DIR / r["file"])) for r in random.sample(rows, 80)]
print(f"  80 single test tiles : accepted {np.mean([s[0] >= 0.6 for s in single]):.0%}")
accepted = 0
for _ in range(10):
    canvas = Image.new("RGB", (1024, 768)); tiles = random.sample([r for r in rows if r["surface"] == "wall"], 12)
    for i, r in enumerate(tiles): canvas.paste(Image.open(IMAGES_DIR / r["file"]).convert("RGB"), ((i % 4) * 256, (i // 4) * 256))
    accepted += verdict(canvas)[0] >= 0.6
print(f"  10 large wall photos (12 real tiles each): accepted {accepted}/10")
print("\n== NOT concrete (must be rejected: no crack check, no crack claim) ==")
sets = {"Windows wallpapers": sorted(Path(r"C:\Windows\Web\Wallpaper").rglob("*.jpg")) + sorted(Path(r"C:\Windows\Web\Screen").rglob("*.jpg")) + sorted(Path(r"C:\Windows\Web\4K").rglob("*.jpg")),
        "Ratchet screenshots": sorted(Path(r"C:\Users\TOXEN\AppData\Local\Temp\claude\11863b94e60fb8e2\88bf65da-7660-491d-8251-7fc5396cd8c1\scratchpad\report-shots").glob("*.png"))}
for name, files in sets.items():
    res = [verdict(Image.open(f)) for f in files]
    print(f"  {name:20s} n={len(res):2d}  rejected {np.mean([r[0] < 0.6 for r in res]):.0%}   crack claimed (possible or confident): {np.mean([r[2] for r in res]):.0%}")
rng = np.random.default_rng(1)
syn = {"random colour noise": Image.fromarray(rng.integers(0, 255, (480, 640, 3), dtype=np.uint8)), "solid grey": Image.new("RGB", (640, 480), (128,) * 3),
       "horizontal gradient": Image.fromarray(np.tile(np.linspace(0, 255, 640, dtype=np.uint8), (480, 1))).convert("RGB"),
       "grey noise (fake grain)": Image.fromarray(np.clip(rng.normal(128, 12, (480, 640)), 0, 255).astype(np.uint8)).convert("RGB")}
for k, im in syn.items(): v = verdict(im); print(f"  {k:24s} concrete share {v[0]:.0%} -> {'rejected' if v[0] < 0.6 else 'ACCEPTED'}; crack claimed: {v[2]}")
