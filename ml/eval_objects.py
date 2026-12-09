"""Does the object detector find each kind of equipment in unseen photos, and does it wrongly see equipment where there is none?
Run:  ml\\.venv\\Scripts\\python.exe ml\\eval_objects.py
"""
import random
from pathlib import Path
import analyzer
from common import DATASET_DIR, IMAGES_DIR
from object_engine import CONFIDENT

E = analyzer.object_engine
if not E.loaded: raise SystemExit("No object detector loaded (ml/models/object_detector.pt).")
random.seed(4); OBJ = DATASET_DIR / "objects"


def labels_of(p: Path) -> set:
    f = OBJ / "labels" / p.parent.name / (p.stem + ".txt")
    return {E.names[int(l.split()[0])] for l in f.read_text().splitlines() if l.strip()} if f.exists() else set()


def detected(p: Path) -> dict: return E.analyse([p.read_bytes()])["found"]


print(f"classes: {E.names}   (an object is reported at {CONFIDENT:.0%} confidence or more)\n")
print("FINDING objects: photos that contain the class (never trained on) -> found by the detector")
for split in ("test", "val"):
    imgs = sorted((OBJ / "images" / split).glob("*.*")); res = {p: (labels_of(p), detected(p)) for p in imgs}
    for cls in E.names:
        has = [p for p, (lab, _) in res.items() if cls in lab]; hits = sum(cls in det for p, (_, det) in ((p, res[p]) for p in has))
        if has: print(f"  {split:4s} {cls:11s} found in {hits:3d}/{len(has):3d} = {hits/len(has):4.0%}")
print("\nFALSE ALARMS: photos with none of these objects (a report here is wrong)")
sets = {"Windows wallpaper photos": sorted(Path(r"C:\Windows\Web\Wallpaper").rglob("*.jpg")) + sorted(Path(r"C:\Windows\Web\Screen").rglob("*.jpg")) + sorted(Path(r"C:\Windows\Web\4K").rglob("*.jpg")),
        "concrete tiles (SDNET test split)": random.sample(sorted((IMAGES_DIR / "test").rglob("*.jpg")), 80),
        "Ratchet screenshots": sorted(Path(r"C:\Users\TOXEN\AppData\Local\Temp\claude\11863b94e60fb8e2\88bf65da-7660-491d-8251-7fc5396cd8c1\scratchpad\report-shots").glob("*.png"))}
for name, files in sets.items():
    if not files: continue
    hits = [detected(p) for p in files]; any_hit = sum(bool(d) for d in hits)
    by = {c: sum(c in d for d in hits) for c in E.names}; detail = ", ".join(f"{c} {n}" for c, n in by.items() if n)
    print(f"  {name:36s} n={len(files):3d}  false report: {any_hit:2d} ({any_hit/len(files):.0%})" + (f"   [{detail}]" if detail else ""))
