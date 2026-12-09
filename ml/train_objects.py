"""Train a YOLOv8 object detector (fans, tube lights, bulbs ...) on ML_Dataset/objects.

CPU laptop (as before):   ml\\.venv\\Scripts\\python.exe ml\\train_objects.py [--epochs 50]
GPU laptop (best result): see ml\\GPU_TRAINING.md   (bigger model, bigger pictures, more epochs, stronger augmentation)

Needs: a dataset made by make_object_dataset.py. The first run downloads the pretrained weights (yolov8n.pt is 6 MB, yolov8s.pt 22 MB, yolov8m.pt 50 MB).
Saves: object_detector.pt and object_metrics.json into --out (default ml/models, which is what the service loads)
       scored on the test split, which training never sees.
"""
import argparse, json, shutil, time
from pathlib import Path
from common import DATASET_DIR, MODELS_DIR, ML_DIR

ap = argparse.ArgumentParser()
ap.add_argument("--model", default="yolov8n.pt", help="starting weights: yolov8n.pt (fastest), yolov8s.pt, yolov8m.pt (best on a GPU)")
ap.add_argument("--epochs", type=int, default=50); ap.add_argument("--imgsz", type=int, default=640); ap.add_argument("--batch", type=int, default=16, help="-1 lets Ultralytics pick the largest batch that fits the GPU")
ap.add_argument("--patience", type=int, default=0, help="0 = never stop early (a tiny validation set makes early stopping unreliable); on a bigger set 30 is sensible")
ap.add_argument("--data", default="", help="path to a data.yaml (default ML_Dataset/objects/data.yaml)")
ap.add_argument("--out", default="", help="folder that receives object_detector.pt and object_metrics.json (default ml/models = what the service loads; use a candidate folder to compare first)")
ap.add_argument("--name", default="objects", help="name of the training run folder under ml/runs")
ap.add_argument("--workers", type=int, default=-1, help="data loader workers; default 0 on CPU, 4 on a GPU")
ap.add_argument("--strong-aug", action="store_true", help="more rotation, scale, colour and mixup augmentation; helps small datasets such as bulbs and tube lights")
ap.add_argument("--seed", type=int, default=42)
args = ap.parse_args()
from ultralytics import YOLO
import torch
DEVICE = 0 if torch.cuda.is_available() else "cpu"      # an NVIDIA GPU is used automatically when PyTorch can see one
print("training on:", "GPU " + torch.cuda.get_device_name(0) if DEVICE == 0 else "CPU")
WORKERS = args.workers if args.workers >= 0 else (4 if DEVICE == 0 else 0)
OUT = Path(args.out) if args.out else MODELS_DIR; OUT.mkdir(parents=True, exist_ok=True)

data = Path(args.data) if args.data else DATASET_DIR / "objects" / "data.yaml"
if not data.exists(): raise SystemExit(f"{data} not found. Run make_object_dataset.py first.")
runs = ML_DIR / "runs"; t0 = time.time()
model = YOLO(args.model)
aug = dict(degrees=10.0, translate=0.1, scale=0.6, shear=2.0, fliplr=0.5, hsv_h=0.02, hsv_s=0.7, hsv_v=0.45, mosaic=1.0, mixup=0.1) if args.strong_aug else {}
model.train(data=str(data), epochs=args.epochs, imgsz=args.imgsz, batch=args.batch, device=DEVICE, workers=WORKERS, patience=args.patience, optimizer="AdamW", lr0=0.001, cos_lr=True, close_mosaic=10,
            project=str(runs), name=args.name, exist_ok=True, plots=False, seed=args.seed, verbose=False, pretrained=True, amp=(DEVICE == 0), **aug)
best = runs / args.name / "weights" / "best.pt"; shutil.copy2(best, OUT / "object_detector.pt")

final = YOLO(str(OUT / "object_detector.pt"))
test = final.val(data=str(data), split="test", imgsz=args.imgsz, device=DEVICE, workers=WORKERS, plots=False, verbose=False)
val = final.val(data=str(data), split="val", imgsz=args.imgsz, device=DEVICE, workers=WORKERS, plots=False, verbose=False)
per = {name: {"precision": round(float(p), 3), "recall": round(float(r), 3), "map50": round(float(m), 3)} for name, p, r, m in
       zip(final.names.values(), test.box.p, test.box.r, test.box.ap50)}
metrics = {"model": f"{Path(args.model).stem} fine-tuned", "classes": list(final.names.values()), "epochs_run": args.epochs, "early_stopping": bool(args.patience), "image_size": args.imgsz, "minutes": round((time.time() - t0) / 60, 1),
           "trained_on": "GPU " + torch.cuda.get_device_name(0) if DEVICE == 0 else "CPU", "strong_augmentation": bool(args.strong_aug),
           "val": {"map50": round(float(val.box.map50), 3), "precision": round(float(val.box.mp), 3), "recall": round(float(val.box.mr), 3)},
           "test": {"map50": round(float(test.box.map50), 3), "map50_95": round(float(test.box.map), 3), "precision": round(float(test.box.mp), 3), "recall": round(float(test.box.mr), 3), "per_class": per},
           "note": "Scored on photos the model never saw (split by source photo). Small dataset: treat as indicative."}
(OUT / "object_metrics.json").write_text(json.dumps(metrics, indent=2)); print(json.dumps(metrics["test"], indent=2)); print("saved", OUT / "object_detector.pt")
