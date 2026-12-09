"""Compare trained object detectors and say which one to install.

Usage:   python ml\\pick_best_detector.py <folder> [<folder> ...]
Each folder must hold object_detector.pt and object_metrics.json (what train_objects.py --out writes). Include ml\\models to compare with the detector in use.

The score is the average test mAP50 of the classes the app cares about (fan, tube_light, bulb), counting a class only if it reaches 0.60,
because the service never reports a class below that. So a model that makes tube lights usable beats one that is slightly better on fans only.
"""
import json, sys
from pathlib import Path

CARE = ["fan", "tube_light", "bulb"]; RELIABLE = 0.60
rows = []
for arg in sys.argv[1:]:
    f = Path(arg) / "object_metrics.json"
    if not f.exists(): print("skipped (no object_metrics.json):", arg); continue
    m = json.loads(f.read_text()); per = (m.get("test") or {}).get("per_class", {})
    usable = {c: per[c]["map50"] for c in CARE if c in per and per[c]["map50"] >= RELIABLE}
    score = sum(usable.values()) / len(CARE)      # a class that is not reliable counts as 0
    rows.append((score, arg, m, per, usable))
if not rows: raise SystemExit("nothing to compare")
rows.sort(key=lambda r: -r[0])
print(f"{'folder':42s} {'model':22s} {'imgsz':>5s} " + " ".join(f"{c:>10s}" for c in CARE) + "   score")
for score, arg, m, per, usable in rows:
    cells = " ".join(f"{per[c]['map50']:10.3f}" if c in per else f"{'-':>10s}" for c in CARE)
    print(f"{arg[-42:]:42s} {m.get('model','?')[:22]:22s} {m.get('image_size','?'):>5} {cells}   {score:.3f}")
best = rows[0]
print(f"\nBest: {best[1]}  (reliable classes: {', '.join(best[4]) or 'none'})")
print("To install it:  copy object_detector.pt and object_metrics.json from that folder into ml\\models (keep a backup of the old pair first), then restart `npm run ml`.")
for c in CARE:
    if c not in best[4]: print(f"  note: {c} is still below {RELIABLE}, so the service will not report it. It needs more labelled photos (see ml\\GPU_TRAINING.md).")
