"""Self-improving loop: log what a HoD / Maintenance Head verified, then retrain on it.

  log_feedback(...)  appends a verified row to ML_Dataset/feedback_log.csv (and stores any photo in ML_Dataset/feedback_images/)
  retrain(vision)    backs up the current models into ml/models/backup/<timestamp>/, retrains the text model on
                     complaints.csv + feedback_log.csv, and (optionally) fine-tunes the photo model on verified photos.
                     The new photo model is kept only if it does not get worse on the validation images; otherwise the old one stays.
"""
import csv, io, json, random, shutil, time
from pathlib import Path
from common import FEEDBACK_CSV, FEEDBACK_IMAGES, MODELS_DIR, BACKUP_DIR, IMAGES_DIR, CATEGORIES, SEVERITIES, two_level

COLUMNS = ["logged_at", "complaint_id", "title", "description", "building_zone", "category", "severity", "verified_by", "photo_file", "photo_label"]


def log_feedback(complaint_id, title, description, building_zone, category, severity, verified_by="", photo_bytes: bytes | None = None, photo_label=""):
    severity = two_level(severity)
    if category not in CATEGORIES: raise ValueError(f"category must be one of {CATEGORIES}")
    if severity not in SEVERITIES: raise ValueError(f"severity must be one of {SEVERITIES}")
    if photo_label not in ("", "crack", "no_crack"): raise ValueError("photo_label must be 'crack' or 'no_crack'")
    photo_file = ""
    if photo_bytes and photo_label:
        from PIL import Image
        photo_file = f"{int(time.time())}_{str(complaint_id)[:30].replace('/', '_')}.jpg"
        Image.open(io.BytesIO(photo_bytes)).convert("RGB").save(FEEDBACK_IMAGES / photo_file, quality=90)
    new = not FEEDBACK_CSV.exists()
    with open(FEEDBACK_CSV, "a", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=COLUMNS)
        if new: w.writeheader()
        w.writerow(dict(logged_at=time.strftime("%Y-%m-%d %H:%M:%S"), complaint_id=complaint_id, title=title, description=description, building_zone=building_zone,
                        category=category, severity=severity, verified_by=verified_by, photo_file=photo_file, photo_label=photo_label))
    return {"logged": True, "photo_saved": bool(photo_file)}


def _backup() -> str:
    stamp = time.strftime("%Y%m%d_%H%M%S"); dest = BACKUP_DIR / stamp; dest.mkdir(parents=True, exist_ok=True)
    for f in MODELS_DIR.iterdir():
        if f.is_file() and f.suffix in (".pth", ".joblib", ".json"): shutil.copy2(f, dest / f.name)
    return stamp


def _fine_tune_vision() -> dict:
    import numpy as np, torch, torch.nn as nn
    from PIL import Image
    from torchvision import datasets, transforms as T
    import train_vision as tv
    rows = [r for r in csv.DictReader(open(FEEDBACK_CSV, encoding="utf-8")) if r.get("photo_file") and r.get("photo_label") in ("crack", "no_crack") and (FEEDBACK_IMAGES / r["photo_file"]).exists()]
    if len(rows) < 8: return {"vision": "skipped", "reason": f"need at least 8 verified photos, have {len(rows)}"}
    cfg = json.loads((MODELS_DIR / "class_names.json").read_text()); classes = cfg["classes"]
    model = tv.build_model(len(classes), pretrained=False); model.load_state_dict(torch.load(MODELS_DIR / "damage_classifier.pth", map_location="cpu"))
    eval_tf = T.Compose([T.Resize((tv.IMG, tv.IMG)), T.ToTensor(), T.Normalize(tv.MEAN, tv.STD)])
    val = datasets.ImageFolder(IMAGES_DIR / "val", eval_tf); vloader = torch.utils.data.DataLoader(val, batch_size=32)
    def acc(m): l, y = tv.logits_of(m, vloader); return float((l.argmax(1) == y).float().mean())
    before = acc(model)
    train_tf = T.Compose([T.RandomResizedCrop(tv.IMG, scale=(0.5, 1.0)), T.RandomHorizontalFlip(), T.ColorJitter(0.3, 0.3, 0.3), tv.RandomShadow(), T.ToTensor(), T.Normalize(tv.MEAN, tv.STD)])
    items = []
    for r in rows:   # verified photos are repeated so a handful of corrections is not drowned by the replay images
        img = Image.open(FEEDBACK_IMAGES / r["photo_file"]).convert("RGB"); w, h = img.size; s = min(w, h, 512)
        tile = img.crop(((w - s) // 2, (h - s) // 2, (w + s) // 2, (h + s) // 2)); items += [(tile, classes.index(r["photo_label"]))] * 6
    base = datasets.ImageFolder(IMAGES_DIR / "train"); replay = random.sample(base.samples, min(300, len(base.samples)))
    items += [(Image.open(p).convert("RGB"), y) for p, y in replay]; random.shuffle(items)
    opt = torch.optim.AdamW(model.parameters(), lr=1e-4); model.train()
    for _ in range(2):
        for i in range(0, len(items), 32):
            batch = items[i:i + 32]; x = torch.stack([train_tf(im) for im, _ in batch]); y = torch.tensor([c for _, c in batch])
            opt.zero_grad(); nn.functional.cross_entropy(model(x), y, label_smoothing=0.05).backward(); opt.step()
    after = acc(model)
    if after >= before - 0.01:
        torch.save(model.state_dict(), MODELS_DIR / "damage_classifier.pth"); return {"vision": "updated", "val_accuracy_before": round(before, 4), "val_accuracy_after": round(after, 4), "verified_photos": len(rows)}
    return {"vision": "kept old model", "reason": "the fine-tuned model was worse on validation images", "val_accuracy_before": round(before, 4), "val_accuracy_after": round(after, 4)}


def retrain(vision=False) -> dict:
    import train_text
    backup = _backup(); out = {"backup": f"models/backup/{backup}"}
    df = train_text.load_frame(include_feedback=True)
    out["text"] = {k: v for k, v in train_text.train(df).items() if k in ("rows", "category_accuracy", "severity_accuracy", "trained_at")}
    out["feedback_rows"] = int(sum(1 for _ in csv.DictReader(open(FEEDBACK_CSV, encoding="utf-8")))) if FEEDBACK_CSV.exists() else 0
    out.update(_fine_tune_vision() if vision and FEEDBACK_CSV.exists() else {"vision": "not requested" if not vision else "skipped (no feedback yet)"})
    return out
