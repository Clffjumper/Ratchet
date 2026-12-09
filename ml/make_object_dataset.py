"""Merge one or more Roboflow YOLOv8 downloads into ML_Dataset/objects (images + YOLO labels), re-split by SOURCE PHOTO.

Roboflow's own train/valid/test split is often tiny (the ceilFan200 download has only 5 test images), and a photo can appear several times
(augmented copies), so everything is pooled and split again 70/15/15 so no source photo is in more than one split.

Usage:   ml\\.venv\\Scripts\\python.exe ml\\make_object_dataset.py "<download folder>" [more folders ...] [--rename old=new ...]
Example: ml\\.venv\\Scripts\\python.exe ml\\make_object_dataset.py "C:\\Users\\TOXEN\\Downloads\\ceilFan200.v1i.yolov8" --rename ceiling-fan=ceiling_fan
Re-running with more downloads rebuilds the whole set (classes from all folders are merged by name).
Keep it small:   add  --shrink 416 --max-per-folder 250   (pictures at most 416 px, at most 250 per download). ML_Dataset must stay under 50 MB.
"""
import argparse, random, re, shutil
from collections import Counter, defaultdict
from pathlib import Path
import yaml
from common import DATASET_DIR

OUT = DATASET_DIR / "objects"
ap = argparse.ArgumentParser(); ap.add_argument("folders", nargs="+"); ap.add_argument("--rename", nargs="*", default=[], help="oldname=newname for class names")
ap.add_argument("--seed", type=int, default=42); ap.add_argument("--no-negatives", action="store_true", help="do not add fan-free background images")
ap.add_argument("--shrink", type=int, default=0, help="make every picture at most this many pixels on its longest side (for example 416); 0 = keep the original size")
ap.add_argument("--quality", type=int, default=82, help="JPEG quality used with --shrink")
ap.add_argument("--max-per-folder", type=int, default=0, help="keep at most this many pictures from each download (random, photos with objects first); 0 = all")
ap.add_argument("--out", default="", help="write here instead of ML_Dataset/objects (for trying options out)")
args = ap.parse_args()
if args.out: OUT = Path(args.out)
rename = dict(r.split("=", 1) for r in args.rename)
random.seed(args.seed)

items = []   # (source_id, image path, [(class name, x, y, w, h)])
for folder in map(Path, args.folders):
    cfg = yaml.safe_load((folder / "data.yaml").read_text()); names = cfg["names"] if isinstance(cfg["names"], list) else [cfg["names"][k] for k in sorted(cfg["names"])]
    names = [rename.get(n, n).strip().replace(" ", "_").replace("-", "_").lower() for n in names]
    tag = re.sub(r"[^a-z0-9]+", "", folder.name.lower())[:12]; before = len(items)
    for img in sorted(folder.glob("*/images/*")):
        if img.suffix.lower() not in (".jpg", ".jpeg", ".png"): continue
        lab = img.parent.parent / "labels" / (img.stem + ".txt"); boxes = []
        if lab.exists():
            for line in lab.read_text().splitlines():
                p = line.split()
                if len(p) >= 5: boxes.append((names[int(p[0])], *map(float, p[1:5])))
        source = tag + "_" + re.split(r"[_.]jpg[_.]rf", img.name)[0].split(".rf.")[0]      # same photo, augmented copies -> same source
        items.append((source, img, boxes))
    if args.max_per_folder and len(items) - before > args.max_per_folder:       # keep a random subset of this download, preferring pictures that contain an object
        mine = items[before:]; random.shuffle(mine); mine.sort(key=lambda it: not it[2]); del items[before:]; items.extend(mine[:args.max_per_folder])

classes = sorted({b[0] for _, _, boxes in items for b in boxes}); idx = {c: i for i, c in enumerate(classes)}
sources = sorted({s for s, _, _ in items}); random.shuffle(sources); n = len(sources); cut1, cut2 = round(n * 0.70), round(n * 0.85)
split_of = {s: ("train" if i < cut1 else "val" if i < cut2 else "test") for i, s in enumerate(sources)}

if OUT.exists(): shutil.rmtree(OUT)
count = Counter(); boxes_per_class = defaultdict(Counter)
for source, img, boxes in items:
    sp = split_of[source]; (OUT / "images" / sp).mkdir(parents=True, exist_ok=True); (OUT / "labels" / sp).mkdir(parents=True, exist_ok=True)
    name = f"{source}_{count[sp]:04d}"
    if args.shrink:     # smaller pictures: the labels are relative (0-1), so they stay correct after resizing
        from PIL import Image, ImageOps
        pic = ImageOps.exif_transpose(Image.open(img)).convert("RGB"); pic.thumbnail((args.shrink, args.shrink)); pic.save(OUT / "images" / sp / (name + ".jpg"), quality=args.quality, optimize=True)
    else: shutil.copy2(img, OUT / "images" / sp / (name + img.suffix.lower()))
    (OUT / "labels" / sp / (name + ".txt")).write_text("\n".join(f"{idx[c]} {x:.6f} {y:.6f} {w:.6f} {h:.6f}" for c, x, y, w, h in boxes))
    count[sp] += 1
    for c, *_ in boxes: boxes_per_class[sp][c] += 1
# ---- negatives: images with NO object (empty label file), so the detector also learns what "not a fan" looks like ----
neg_count = Counter()
if not args.no_negatives:
    from PIL import Image
    def free_crop(img, boxes, tries=40):
        w, h = img.size
        for _ in range(tries):
            s = random.randint(int(0.45 * min(w, h)), int(0.7 * min(w, h))); x, y = random.randint(0, w - s), random.randint(0, h - s)
            if all(not (x < (bx + bw / 2 + 0.05) * w and x + s > (bx - bw / 2 - 0.05) * w and y < (by + bh / 2 + 0.05) * h and y + s > (by - bh / 2 - 0.05) * h) for _, bx, by, bw, bh in boxes):
                return img.crop((x, y, x + s, y + s)).resize((416, 416))
        return None
    wanted = {"train": 100, "val": 20, "test": 20}; by_split = defaultdict(list)
    for source, img, boxes in items: by_split[split_of[source]].append((img, boxes))
    for sp, n_wanted in wanted.items():       # 1) room backgrounds cut from fan-free parts of the fan photos (same split as their photo)
        for img, boxes in random.sample(by_split[sp], min(n_wanted, len(by_split[sp]))):
            crop = free_crop(Image.open(img).convert("RGB"), boxes)
            if crop is None: continue
            name = f"negroom_{neg_count[sp]:04d}"; crop.save(OUT / "images" / sp / (name + ".jpg"), quality=85); (OUT / "labels" / sp / (name + ".txt")).write_text(""); neg_count[sp] += 1; count[sp] += 1
    from common import IMAGES_DIR      # 2) concrete tiles: train and val negatives only (the 'test' concrete tiles are kept unseen for the false-alarm check)
    for sp, n_wanted in (("train", 60), ("val", 12)):
        pool = sorted((IMAGES_DIR / sp).rglob("*.jpg"))
        for p in random.sample(pool, min(n_wanted, len(pool))):
            name = f"negconcrete_{neg_count[sp]:04d}"; shutil.copy2(p, OUT / "images" / sp / (name + ".jpg")); (OUT / "labels" / sp / (name + ".txt")).write_text(""); neg_count[sp] += 1; count[sp] += 1
(OUT / "data.yaml").write_text(yaml.safe_dump({"path": str(OUT).replace("\\", "/"), "train": "images/train", "val": "images/val", "test": "images/test", "names": {i: c for c, i in idx.items()}}, sort_keys=False))
(OUT / "README.txt").write_text("Merged YOLOv8 object-detection data for the Ratchet photo analyser. Built by ml/make_object_dataset.py, split by source photo (70/15/15).\n"
                                "Sources: " + "; ".join(args.folders) + "\nEach Roboflow dataset keeps its own licence (ceilFan200: CC BY 4.0, https://universe.roboflow.com/object-detection-bwxix/ceilfan200).\n", encoding="utf-8")
total = sum(p.stat().st_size for p in OUT.rglob("*") if p.is_file())
print(f"{len(items)} images from {n} source photos -> {OUT}  ({total / 1e6:.1f} MB)\nclasses: {classes}")
for sp in ("train", "val", "test"): print(f"  {sp:5s} {count[sp]:4d} images ({neg_count[sp]} with no object), boxes {dict(boxes_per_class[sp])}")
