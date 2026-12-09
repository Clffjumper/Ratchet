"""Fine-tune a small MobileNetV3 on the SDNET2018 sample to tell cracked concrete from sound concrete.

Run:  ml\\.venv\\Scripts\\python.exe ml\\train_vision.py            (about 10 minutes on a laptop CPU)
Saves: ml/models/damage_classifier.pth, ml/models/class_names.json (incl. temperature), ml/models/vision_metrics.json
The test split is never used for training or for choosing the model: it is scored once, at the end.
"""
import argparse, csv, json, random, time
from collections import defaultdict
import numpy as np
import torch
import torch.nn as nn
from torch.utils.data import DataLoader
from torchvision import datasets, models, transforms as T
from common import IMAGES_DIR, MODELS_DIR

IMG = 224
MEAN, STD = [0.485, 0.456, 0.406], [0.229, 0.224, 0.225]


class RandomShadow:
    """Darkens a random band or corner of the tile, like the shadows and uneven light in SDNET2018 photos."""
    def __init__(self, p=0.4): self.p = p
    def __call__(self, img):
        if random.random() > self.p: return img
        a = np.asarray(img).astype(np.float32); h, w = a.shape[:2]
        yy, xx = np.mgrid[0:h, 0:w]
        x0, y0 = random.uniform(0, w), random.uniform(0, h)
        ang = random.uniform(0, np.pi); soft = random.uniform(0.05, 0.4) * max(h, w)
        side = ((xx - x0) * np.cos(ang) + (yy - y0) * np.sin(ang)) / soft
        factor = 1 - random.uniform(0.25, 0.6) / (1 + np.exp(-side))   # smooth edge, one side darker
        return T.functional.to_pil_image(np.clip(a * factor[..., None], 0, 255).astype(np.uint8))


def build_model(num_classes=2, pretrained=True):
    try:
        m = models.mobilenet_v3_small(weights=models.MobileNet_V3_Small_Weights.DEFAULT if pretrained else None)
        if pretrained: print("using ImageNet-pretrained MobileNetV3-Small")
    except Exception as e:  # offline: train from scratch rather than fail
        print("pretrained weights unavailable (", e, ") - training from scratch")
        m = models.mobilenet_v3_small(weights=None)
    m.classifier[3] = nn.Linear(m.classifier[3].in_features, num_classes)
    return m


def loaders(batch, workers):
    train_tf = T.Compose([T.RandomResizedCrop(IMG, scale=(0.6, 1.0)), T.RandomHorizontalFlip(), T.RandomVerticalFlip(),
                          T.RandomRotation(20), T.ColorJitter(0.35, 0.35, 0.3, 0.03), RandomShadow(),
                          T.RandomApply([T.GaussianBlur(3, (0.1, 1.2))], p=0.2), T.ToTensor(), T.Normalize(MEAN, STD)])
    eval_tf = T.Compose([T.Resize((IMG, IMG)), T.ToTensor(), T.Normalize(MEAN, STD)])
    sets = {s: datasets.ImageFolder(IMAGES_DIR / s, train_tf if s == "train" else eval_tf) for s in ("train", "val", "test")}
    dl = {s: DataLoader(d, batch_size=batch, shuffle=(s == "train"), num_workers=workers, persistent_workers=workers > 0) for s, d in sets.items()}
    return sets, dl


@torch.no_grad()
def logits_of(model, loader):
    model.eval(); out, ys = [], []
    for x, y in loader: out.append(model(x)); ys.append(y)
    return torch.cat(out), torch.cat(ys)


def fit_temperature(logits, labels):
    """One number that makes the reported confidence match how often the model is really right (fitted on validation only)."""
    t = nn.Parameter(torch.ones(1)); opt = torch.optim.LBFGS([t], lr=0.1, max_iter=60)
    def closure():
        opt.zero_grad(); loss = nn.functional.cross_entropy(logits / t.clamp(min=0.05), labels); loss.backward(); return loss
    opt.step(closure); return float(t.clamp(min=0.05).item())


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("--epochs", type=int, default=8); ap.add_argument("--batch", type=int, default=32)
    ap.add_argument("--workers", type=int, default=3); ap.add_argument("--seed", type=int, default=42); args = ap.parse_args()
    random.seed(args.seed); np.random.seed(args.seed); torch.manual_seed(args.seed)
    sets, dl = loaders(args.batch, args.workers); classes = sets["train"].classes
    print("classes:", classes, {s: len(d) for s, d in sets.items()})
    model = build_model(len(classes))
    opt = torch.optim.AdamW(model.parameters(), lr=5e-4, weight_decay=1e-4)
    sched = torch.optim.lr_scheduler.OneCycleLR(opt, max_lr=1e-3, total_steps=args.epochs * len(dl["train"]))
    best, best_state = -1.0, None
    for epoch in range(1, args.epochs + 1):
        model.train(); t0 = time.time(); total = correct = 0; loss_sum = 0.0
        for x, y in dl["train"]:
            opt.zero_grad(); out = model(x); loss = nn.functional.cross_entropy(out, y, label_smoothing=0.05); loss.backward(); opt.step(); sched.step()
            total += len(y); correct += int((out.argmax(1) == y).sum()); loss_sum += float(loss) * len(y)
        vl, vy = logits_of(model, dl["val"]); vacc = float((vl.argmax(1) == vy).float().mean())
        print(f"epoch {epoch}/{args.epochs}  train loss {loss_sum/total:.3f} acc {correct/total:.3f} | val acc {vacc:.3f} | {time.time()-t0:.0f}s", flush=True)
        if vacc >= best: best, best_state = vacc, {k: v.clone() for k, v in model.state_dict().items()}
    model.load_state_dict(best_state)
    vl, vy = logits_of(model, dl["val"]); temp = fit_temperature(vl, vy)
    tl, ty = logits_of(model, dl["test"]); pred = tl.argmax(1)
    crack = classes.index("crack")
    tp = int(((pred == crack) & (ty == crack)).sum()); fp = int(((pred == crack) & (ty != crack)).sum()); fn = int(((pred != crack) & (ty == crack)).sum()); tn = int(((pred != crack) & (ty != crack)).sum())
    precision, recall = tp / max(tp + fp, 1), tp / max(tp + fn, 1)
    # per-surface accuracy on the test split
    surf = {}; rows = [r for r in csv.DictReader(open(IMAGES_DIR / "manifest.csv", encoding="utf-8")) if r["split"] == "test"]
    by_name = {r["file"].split("/")[-1]: r["surface"] for r in rows}; per = defaultdict(lambda: [0, 0])
    for (path, label), p in zip(sets["test"].samples, pred.tolist()):
        s = by_name.get(path.replace("\\", "/").split("/")[-1], "?"); per[s][1] += 1; per[s][0] += int(p == label)
    metrics = {"model": "MobileNetV3-Small (ImageNet-pretrained, fine-tuned)", "classes": classes, "images": {s: len(d) for s, d in sets.items()},
               "epochs": args.epochs, "val_accuracy": round(best, 4), "temperature": round(temp, 3),
               "test": {"accuracy": round((tp + tn) / len(ty), 4), "crack_precision": round(precision, 4), "crack_recall": round(recall, 4),
                        "f1": round(2 * precision * recall / max(precision + recall, 1e-9), 4), "confusion": {"tp": tp, "fp": fp, "fn": fn, "tn": tn},
                        "accuracy_by_surface": {k: round(a / n, 4) for k, (a, n) in per.items()}},
               "note": "Test photos come from different source photos than training; trained on concrete surfaces only (SDNET2018)."}
    torch.save(model.state_dict(), MODELS_DIR / "damage_classifier.pth")
    (MODELS_DIR / "class_names.json").write_text(json.dumps({"classes": classes, "temperature": temp, "image_size": IMG, "mean": MEAN, "std": STD}, indent=2))
    (MODELS_DIR / "vision_metrics.json").write_text(json.dumps(metrics, indent=2))
    print(json.dumps(metrics["test"], indent=2)); print("saved to", MODELS_DIR)


if __name__ == "__main__":
    main()

