"""Look inside a Roboflow YOLOv8 download before using it: classes, boxes per class, picture sizes, and a picture sheet with the boxes drawn.
Run:  ml\\.venv\\Scripts\\python.exe ml\\inspect_yolo.py "<download folder>" [--sheet out.png] [--classes fan light]
"""
import argparse, random, re
from collections import Counter, defaultdict
from pathlib import Path
import yaml
from PIL import Image, ImageDraw

ap = argparse.ArgumentParser(); ap.add_argument("folder"); ap.add_argument("--sheet", default=""); ap.add_argument("--classes", nargs="*", default=[]); args = ap.parse_args()
folder = Path(args.folder); cfg = yaml.safe_load((folder / "data.yaml").read_text()); names = cfg["names"] if isinstance(cfg["names"], list) else [cfg["names"][k] for k in sorted(cfg["names"])]
imgs = sorted(p for p in folder.glob("*/images/*") if p.suffix.lower() in (".jpg", ".jpeg", ".png"))
boxes_of = {}; per_class = Counter(); imgs_per_class = Counter(); size_count = Counter(); sources = Counter(); area = defaultdict(list)
for p in imgs:
    lab = p.parent.parent / "labels" / (p.stem + ".txt"); bx = []
    if lab.exists():
        for line in lab.read_text().splitlines():
            v = line.split()
            if len(v) >= 5: bx.append((int(v[0]), *map(float, v[1:5])))
    boxes_of[p] = bx
    for c, *_r in bx: per_class[names[c]] += 1; area[names[c]].append(_r[2] * _r[3])
    for c in {b[0] for b in bx}: imgs_per_class[names[c]] += 1
    with Image.open(p) as im: size_count[im.size] += 1
    sources[re.split(r"[_.]jpg[_.]rf", p.name)[0].split(".rf.")[0]] += 1
print(f"{len(imgs)} images from {len(sources)} distinct source photos; sizes: {dict(size_count)}; images with no box: {sum(1 for b in boxes_of.values() if not b)}")
print(f"{'class':18s} {'boxes':>6s} {'images':>7s} {'typical box size (share of the picture)':>40s}")
for n in names:
    a = sorted(area[n]); med = a[len(a) // 2] if a else 0
    print(f"{n:18s} {per_class[n]:6d} {imgs_per_class[n]:7d} {med:40.0%}")
if args.sheet:
    random.seed(3); want = args.classes or [n for n, _ in per_class.most_common(4)]; pick = []
    for n in want:
        cand = [p for p in imgs if any(names[c] == n for c, *_ in boxes_of[p])]; pick += [(n, p) for p in random.sample(cand, min(4, len(cand)))]
    cell = 256; cols = 4; rows = (len(pick) + cols - 1) // cols; sheet = Image.new("RGB", (cols * cell, rows * (cell + 16)), "white"); d = ImageDraw.Draw(sheet)
    for i, (n, p) in enumerate(pick):
        im = Image.open(p).convert("RGB"); w, h = im.size; dr = ImageDraw.Draw(im)
        for c, x, y, bw, bh in boxes_of[p]:
            col = "red" if names[c] == n else "yellow"; dr.rectangle([(x - bw / 2) * w, (y - bh / 2) * h, (x + bw / 2) * w, (y + bh / 2) * h], outline=col, width=max(2, w // 120))
        im.thumbnail((cell, cell)); x0, y0 = (i % cols) * cell, (i // cols) * (cell + 16); sheet.paste(im, (x0, y0 + 16)); d.text((x0 + 4, y0 + 2), n, fill="black")
    sheet.save(args.sheet); print("picture sheet:", args.sheet)
