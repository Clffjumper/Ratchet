"""Make a small, balanced sample of SDNET2018 for training (about 35-40 MB instead of 500 MB).

SDNET2018 (Dorafshan, Thomas, Maguire; Utah State University; CC BY 4.0) is 56,092 tiles of 256x256 px, cut from only 230 larger
photos. Neighbouring tiles of one photo look almost identical, so a random train/test split would leak near-copies into the test
set and over-state the accuracy. This script splits by SOURCE PHOTO (the number before the dash in the file name), so every tile of
a photo lands in the same split, then samples evenly from all six groups.

Usage (from the project folder):
    py ml/make_sdnet_sample.py "<path to SDNET2018.zip>" ML_Dataset/sdnet_sample --per-group 700
Only the sampled files are read out of the zip; nothing else is extracted.
"""
import argparse, csv, random, shutil, zipfile
from collections import defaultdict
from pathlib import Path

GROUPS = {  # zip folder -> (surface, label)
    "D/CD": ("deck", "crack"), "D/UD": ("deck", "no_crack"),
    "P/CP": ("pavement", "crack"), "P/UP": ("pavement", "no_crack"),
    "W/CW": ("wall", "crack"), "W/UW": ("wall", "no_crack"),
}
SPLITS = (("train", 0.70), ("val", 0.15), ("test", 0.15))

def parent_of(name: str) -> str:
    return name.rsplit(".", 1)[0].split("-")[0]  # "7001-115.jpg" -> "7001"

def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("zip_path"); ap.add_argument("out_dir")
    ap.add_argument("--per-group", type=int, default=700, help="images per group (6 groups)")
    ap.add_argument("--seed", type=int, default=42)
    args = ap.parse_args()
    rng = random.Random(args.seed)
    out = Path(args.out_dir)
    if out.exists():
        shutil.rmtree(out)

    with zipfile.ZipFile(args.zip_path) as z:
        by_group = defaultdict(list)
        for info in z.infolist():
            if info.is_dir() or not info.filename.lower().endswith(".jpg"):
                continue
            folder = info.filename.rsplit("/", 1)[0]
            key = next((g for g in GROUPS if folder.endswith(g)), None)
            if key:
                by_group[key].append(info)
        assert set(by_group) == set(GROUPS), f"unexpected zip layout: {sorted(by_group)}"

        # 1) Decide each source photo's split, per surface type, so that tiles of one photo never straddle splits.
        split_of_parent = {}
        for surface_dir in ("D", "P", "W"):
            parents = sorted({parent_of(i.filename.rsplit("/", 1)[1]) for g, infos in by_group.items() if g.startswith(surface_dir) for i in infos})
            rng.shuffle(parents)
            n = len(parents); cut1 = round(n * SPLITS[0][1]); cut2 = cut1 + round(n * SPLITS[1][1])
            for i, p in enumerate(parents):
                split_of_parent[(surface_dir, p)] = SPLITS[0][0] if i < cut1 else SPLITS[1][0] if i < cut2 else SPLITS[2][0]

        # 2) Sample the same share of every split inside every group.
        rows = []
        for group, infos in sorted(by_group.items()):
            surface, label = GROUPS[group]
            buckets = defaultdict(list)
            for info in infos:
                name = info.filename.rsplit("/", 1)[1]
                buckets[split_of_parent[(group[0], parent_of(name))]].append(info)
            for split, share in SPLITS:
                pool = buckets[split]; rng.shuffle(pool)
                for info in pool[: round(args.per_group * share)]:
                    name = info.filename.rsplit("/", 1)[1]
                    target = out / split / label / f"{surface}_{name}"
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.write_bytes(z.read(info))
                    rows.append((f"{split}/{label}/{target.name}", split, label, surface, parent_of(name)))

    rows.sort()
    with open(out / "manifest.csv", "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f); w.writerow(["file", "split", "label", "surface", "source_photo"]); w.writerows(rows)
    (out / "README.txt").write_text(
        "Sample of SDNET2018 for the Ratchet campus-complaint analyser.\n"
        "Source: Dorafshan, Thomas & Maguire (2018), Utah State University, https://doi.org/10.15142/T3TD19 , licence CC BY 4.0.\n"
        "Paper: Data in Brief 21 (2018) 1664-1668, https://doi.org/10.1016/j.dib.2018.11.015\n"
        "Balanced sample (crack / no_crack across bridge decks, pavements, walls), split by source photo so train/val/test never\n"
        "share a photo. Made by ml/make_sdnet_sample.py (seed 42). manifest.csv lists every file.\n", encoding="utf-8")

    total = sum(p.stat().st_size for p in out.rglob("*") if p.is_file())
    counts = defaultdict(int)
    for _, split, label, *_ in rows:
        counts[(split, label)] += 1
    print(f"{len(rows)} images, {total / 1e6:.1f} MB written to {out}")
    for split, _ in SPLITS:
        print(f"  {split:5s} crack {counts[(split, 'crack')]:4d}   no_crack {counts[(split, 'no_crack')]:4d}")

if __name__ == "__main__":
    main()
