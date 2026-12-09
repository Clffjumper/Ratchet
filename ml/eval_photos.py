"""Runs the whole analyser (not just the classifier) on real photos and on images that are NOT concrete.
Run:  ml\\.venv\\Scripts\\python.exe ml\\eval_photos.py [--n 60]
"""
import argparse, csv, io, random
from pathlib import Path
import numpy as np
from PIL import Image
import analyzer
from common import IMAGES_DIR, ROOT

ap = argparse.ArgumentParser(); ap.add_argument("--n", type=int, default=60); args = ap.parse_args(); random.seed(1)
rows = [r for r in csv.DictReader(open(IMAGES_DIR / "manifest.csv", encoding="utf-8")) if r["split"] == "test"]
V = analyzer.vision_engine


def run(path_or_img):
    if isinstance(path_or_img, Path): data = path_or_img.read_bytes()
    else: b = io.BytesIO(); path_or_img.save(b, "JPEG"); data = b.getvalue()
    return V.analyse([data])


print("== real SDNET2018 test tiles, full pipeline (crack_found = confident and concrete-like) ==")
for label in ("crack", "no_crack"):
    pick = random.sample([r for r in rows if r["label"] == label], args.n // 2); found = possible = 0
    for r in pick:
        out = run(IMAGES_DIR / r["file"]); found += out["crack_found"]; possible += out["possible_crack"]
    print(f"  {label:9s} n={len(pick)}  confident crack: {found/len(pick):.0%}   at least 'possible crack': {possible/len(pick):.0%}")

print("\n== bigger photos built from several real tiles (a 4x3 grid = 1024x768; the tiler must find the cracked tile) ==")
for trial in range(4):
    cracked = random.sample([r for r in rows if r["label"] == "crack" and r["surface"] == "wall"], 1)[0]; plain = random.sample([r for r in rows if r["label"] == "no_crack" and r["surface"] == "wall"], 11)
    canvas = Image.new("RGB", (1024, 768)); tiles = [cracked] + plain; random.shuffle(tiles)
    for i, r in enumerate(tiles): canvas.paste(Image.open(IMAGES_DIR / r["file"]).convert("RGB"), ((i % 4) * 256, (i // 4) * 256))
    out = run(canvas); print(f"  grid with 1 cracked tile of 12: crack_found={out['crack_found']}  strongest {out['crack_prob']:.0%}  |  {out['description'][:105]}")
canvas = Image.new("RGB", (1024, 768))
for i, r in enumerate(random.sample([r for r in rows if r["label"] == "no_crack"], 12)): canvas.paste(Image.open(IMAGES_DIR / r["file"]).convert("RGB"), ((i % 4) * 256, (i // 4) * 256))
out = run(canvas); print(f"  grid with 0 cracked tiles:       crack_found={out['crack_found']}  strongest {out['crack_prob']:.0%}  |  {out['description'][:105]}")

print("\n== images that are NOT concrete (must not claim cracks with confidence) ==")
shots = sorted((ROOT.parent.parent / "Users").glob("x")) or []
extra = []
scratch = Path(r"C:\Users\TOXEN\AppData\Local\Temp\claude\11863b94e60fb8e2\88bf65da-7660-491d-8251-7fc5396cd8c1\scratchpad\report-shots")
for name in ("login.png", "student-overview.png", "twin-student.png"):
    if (scratch / name).exists(): extra.append((name, Image.open(scratch / name).convert("RGB").resize((1024, 640))))
rng = np.random.default_rng(3)
extra += [("random colourful noise", Image.fromarray(rng.integers(0, 255, (480, 640, 3), dtype=np.uint8))),
          ("solid red wall", Image.new("RGB", (640, 480), (200, 40, 40))), ("solid white", Image.new("RGB", (640, 480), (245, 245, 245))),
          ("black photo", Image.new("RGB", (640, 480), (5, 5, 5)))]
for name, img in extra:
    out = run(img); p = out["photos"][0]
    print(f"  {name:24s} crack_found={out['crack_found']!s:5} possible={out['possible_crack']!s:5} strongest {out['crack_prob']:.0%}  concrete_like={p['concrete_like']}  quality={p['quality_issue']}")
