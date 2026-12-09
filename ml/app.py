"""Ratchet report-analyser service (FastAPI). Runs offline on 127.0.0.1:8001.

Start:  ml\\.venv\\Scripts\\python.exe ml\\app.py        (or: npm run ml)
Docs:   http://127.0.0.1:8001/docs
"""
import json, os
from typing import List
from fastapi import FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
import analyzer, feedback_trainer
from common import CATEGORIES, SEVERITIES

app = FastAPI(title="Ratchet report analyser", version="1.0")
ORIGINS = [f"http://{h}:{p}" for h in ("127.0.0.1", "localhost") for p in (5173, 5174, 5175, 5176, 5180, 4000)]
app.add_middleware(CORSMiddleware, allow_origins=ORIGINS, allow_methods=["*"], allow_headers=["*"])
MAX_PHOTO = 8 * 1024 * 1024
ADMIN_TOKEN = os.environ.get("ML_ADMIN_TOKEN", "")   # optional: if set, /retrain and /feedback need this in the X-Admin-Token header


def _admin(token: str | None, origin: str | None = None):
    if ADMIN_TOKEN and token != ADMIN_TOKEN: raise HTTPException(403, "Admin token required.")
    # Browsers always send an Origin header on cross-site POSTs. The Ratchet pages never call this service directly (the Node server does),
    # so without a token a request from a web page is refused: otherwise any site open in the user's browser could poison or retrain the model.
    if not ADMIN_TOKEN and origin: raise HTTPException(403, "This action cannot be started from a web page. Set ML_ADMIN_TOKEN to allow it.")


@app.get("/health")
def health():
    return {"status": "ok", "text_model": analyzer.text_engine.loaded, "vision_model": analyzer.vision_engine.loaded,
            "text_metrics": {k: analyzer.text_engine.metrics.get(k) for k in ("rows", "category_accuracy", "severity_accuracy", "trained_at")},
            "vision_metrics": (analyzer.vision_engine.metrics or {}).get("test"), "object_model": analyzer.object_engine.loaded,
            "object_classes": (analyzer.object_engine.metrics or {}).get("classes"), "object_metrics": (analyzer.object_engine.metrics or {}).get("test"),
            "categories": CATEGORIES, "severities": SEVERITIES}


@app.post("/analyze-report")
def analyze_report(title: str = Form(""), description: str = Form(""), building_zone: str = Form(""), existing: str = Form(""),
                   photos: List[UploadFile] = File(default=[])):
    """existing: optional JSON list of open complaints [{id,title,description,building_zone,status}] used for the duplicate check."""
    if not title.strip() and not description.strip() and not photos: raise HTTPException(400, "Add a title, description or photo first.")
    if len(photos) > 6: raise HTTPException(400, "At most 6 photos.")
    blobs = []
    for p in photos:
        data = p.file.read(MAX_PHOTO + 1)
        if len(data) > MAX_PHOTO: raise HTTPException(413, "A photo is larger than 8 MB.")
        if data: blobs.append(data)
    try: pool = json.loads(existing) if existing.strip() else None
    except ValueError: raise HTTPException(400, "'existing' must be a JSON list.")
    try: return analyzer.analyze_report(title, description, building_zone, blobs, pool if isinstance(pool, list) else None)
    except RuntimeError as e: raise HTTPException(503, str(e))


@app.post("/feedback")
def feedback(complaint_id: str = Form(...), title: str = Form(...), description: str = Form(""), building_zone: str = Form(""),
             category: str = Form(...), severity: str = Form(...), verified_by: str = Form(""), photo_label: str = Form(""),
             photo: UploadFile | None = File(default=None), x_admin_token: str | None = Header(default=None), origin: str | None = Header(default=None)):
    """Record a verified correction (what the HoD / Maintenance Head decided the category and severity really are)."""
    _admin(x_admin_token, origin)
    try: return feedback_trainer.log_feedback(complaint_id, title, description, building_zone, category, severity, verified_by, photo.file.read() if photo else None, photo_label)
    except ValueError as e: raise HTTPException(400, str(e))


@app.post("/retrain")
def retrain(vision: bool = False, x_admin_token: str | None = Header(default=None), origin: str | None = Header(default=None)):
    """Retrain on complaints.csv + verified corrections. Old models are backed up first. vision=true also fine-tunes the photo model."""
    _admin(x_admin_token, origin)
    result = feedback_trainer.retrain(vision=vision); analyzer.reload_models(); return result


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host=os.environ.get("ML_HOST", "127.0.0.1"), port=int(os.environ.get("ML_PORT", "8001")))
