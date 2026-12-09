"""Object side of the photo analyser: finds known equipment (ceiling fans now; sockets, lights and damaged wiring once trained) in a photo.

It only reports what the detector actually found, with its confidence. A photo cannot show whether a fan turns or makes noise, and the
description says so. If models/object_detector.pt does not exist the service simply works without it.
"""
import io
from PIL import Image, ImageOps
from common import MODELS_DIR

WEIGHTS = MODELS_DIR / "object_detector.pt"
# Chosen from measured trade-offs (eval_objects.py): fewer false alarms on photos with no fan, at a small cost in found fans.
# There is no "may show" tier: a weak detection on a concrete wall would be a false claim, so only confident detections are ever mentioned.
CONFIDENT = 0.50; POSSIBLE = CONFIDENT      # 0.50 measured best: 90% of unseen fan photos found, 0% false reports on wallpapers and concrete
# A class is only ever reported if the detector measured well on it (mAP50 on unseen test photos, from object_metrics.json). Classes that did not
# learn (tube lights and bulbs with the current data) are detected internally but never mentioned: a wrong "tube light" claim is worse than silence.
RELIABLE_MIN_MAP50 = 0.60
# Scored 1.0 mAP50 on their own test split but did not hold up on outside photos (checked on the other laptop, 2026-12-05): 1/45 catalogue chairs found
# as chair, 9/45 TVs called table or sofa. Detected internally, never reported (the CLIP check covers furniture when it is installed).
NOT_REPORTED = {"chair", "sofa", "table"}
# What each detected object suggests for Ratchet's categories (used as one extra hint for the text model).
CATEGORY_OF = {"ceiling_fan": "Electrical", "fan": "Electrical", "tube_light": "Electrical", "bulb": "Electrical", "light": "Electrical", "tube_light": "Electrical", "socket": "Electrical", "outlet": "Electrical", "switch": "Electrical",
               "burned_socket": "Electrical", "damaged_wire": "Electrical", "overloaded_socket": "Electrical", "open_copper": "Electrical",
               "chair": "Furniture", "sofa": "Furniture", "table": "Furniture"}
HAZARD_OBJECTS = {"burned_socket", "damaged_wire", "overloaded_socket", "open_copper"}    # seeing one of these is itself a safety signal


def pretty(label: str) -> str: return label.replace("_", " ")


class ObjectEngine:
    def __init__(self):
        self.loaded = False; self.metrics = {}; self.reload()

    def reload(self):
        self.loaded = False
        if not WEIGHTS.exists(): return
        try:
            from ultralytics import YOLO
            self.model = YOLO(str(WEIGHTS)); self.names = list(self.model.names.values()); self.loaded = True
            import json; m = MODELS_DIR / "object_metrics.json"; self.metrics = json.loads(m.read_text()) if m.exists() else {}
            per = (self.metrics.get("test") or {}).get("per_class")
            self.reliable = {c for c, s in per.items() if s.get("map50", 0) >= RELIABLE_MIN_MAP50} if per else set(self.names)
            self.reliable -= NOT_REPORTED
        except Exception as e:   # a broken or missing library must not take the whole service down
            print("object detector not loaded:", e)

    def detect(self, data: bytes) -> list:
        img = ImageOps.exif_transpose(Image.open(io.BytesIO(data))).convert("RGB")
        res = self.model.predict(img, conf=POSSIBLE, imgsz=512, device="cpu", verbose=False)[0]
        return [{"label": self.names[int(c)], "confidence": float(p), "box": [round(float(v), 1) for v in b]} for c, p, b in zip(res.boxes.cls, res.boxes.conf, res.boxes.xyxy)]

    def analyse(self, photos: list) -> dict:
        """Returns {'found': {label: best_confidence}, 'possible': {...}, 'sentence': str, 'categories': {...}, 'hazard': bool}. Empty and harmless if not loaded."""
        empty = {"loaded": self.loaded, "found": {}, "possible": {}, "sentence": "", "categories": {}, "hazard": False}
        if not (self.loaded and photos): return empty
        best = {}
        for raw in photos[:6]:
            try:
                for d in self.detect(raw): best[d["label"]] = max(best.get(d["label"], 0.0), d["confidence"])
            except Exception: continue
        best = {k: v for k, v in best.items() if k in self.reliable}      # only classes that proved themselves on unseen photos
        found = {k: v for k, v in best.items() if v >= CONFIDENT}; possible = {k: v for k, v in best.items() if POSSIBLE <= v < CONFIDENT}
        parts = [f"{'an' if pretty(k)[0] in 'aeiou' else 'a'} {pretty(k)} ({v:.0%} match)" for k, v in sorted(found.items(), key=lambda x: -x[1])]
        sentence = ""
        if parts: sentence = "The photo shows " + ", ".join(parts) + "."
        elif possible: sentence = "The photo may show " + ", ".join(f"{'an' if pretty(k)[0] in 'aeiou' else 'a'} {pretty(k)} (only {v:.0%} sure)" for k, v in sorted(possible.items(), key=lambda x: -x[1])) + ", but the model is not sure."
        return {"loaded": True, "found": found, "possible": possible, "sentence": sentence, "categories": {CATEGORY_OF[k]: 1 for k in found if k in CATEGORY_OF},
                "hazard": any(k in HAZARD_OBJECTS for k in found)}
