"""See exactly what the photo models say about any photo.

    ml\\.venv\\Scripts\\python.exe ml\\check_photo.py "C:\\path\\to\\photo.jpg" [more photos...]
"""
import sys
from pathlib import Path
import analyzer
from object_engine import CONFIDENT

if len(sys.argv) < 2: sys.exit(__doc__)
E, V = analyzer.object_engine, analyzer.vision_engine
for name in sys.argv[1:]:
    path = Path(name)
    if not path.exists(): print(f"{name}: file not found"); continue
    data = path.read_bytes(); out = V.analyse([data]); p = out["photos"][0] if out["photos"] else {}
    print(f"\n{path.name}  ({p.get('width','?')}x{p.get('height','?')})")
    print("  -- equipment detector --")
    if not E.loaded: print("  (not loaded: ml/models/object_detector.pt missing)")
    else:
        seen = E.detect(data)
        if not seen: print("  nothing detected at all (not even a weak match)")
        for d in sorted(seen, key=lambda d: -d["confidence"]):
            print(f"  {d['label'].replace('_', ' '):14s} {d['confidence']:4.0%}  ->  " + ("REPORTED on the page" if d["confidence"] >= CONFIDENT and d["label"] in E.reliable else "hidden (this class is not reliable enough yet)" if d["label"] not in E.reliable else f"hidden (below the {CONFIDENT:.0%} the page needs)"))
        print(f"  (trained on: {', '.join(n.replace('_', ' ') for n in E.names)}; the page only REPORTS: {', '.join(sorted(E.reliable))})")
    print("  -- crack check (concrete / plaster only) --")
    print(f"  looks like concrete/plaster : {p.get('concrete_fraction', 0):.0%} of {p.get('tiles', '?')} tiles  ->  {'YES, crack check can run' if p.get('concrete_like') else 'NO, crack check skipped'}")
    if p.get("concrete_like"): print(f"  strongest crack match        : {out['crack_prob']:.0%}")
    print(f"  photo quality                : {p.get('quality_issue') or 'ok'}")
