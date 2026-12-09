"""Shared paths for the Ratchet report-analyser service. Everything is relative to this file, so the whole project folder can be
copied to another laptop and still work offline."""
from pathlib import Path

ML_DIR = Path(__file__).resolve().parent            # .../RATCHET/ml
ROOT = ML_DIR.parent                                 # .../RATCHET
DATASET_DIR = ROOT / "ML_Dataset"                    # training data (SDNET2018 sample, complaints.csv, feedback)
IMAGES_DIR = DATASET_DIR / "sdnet_sample"            # train/ val/ test/ -> crack/ no_crack/
COMPLAINTS_CSV = DATASET_DIR / "complaints.csv"      # title, description, building_zone, category, severity, status
FEEDBACK_CSV = DATASET_DIR / "feedback_log.csv"      # verified corrections from the HoD / Maintenance Head
FEEDBACK_IMAGES = DATASET_DIR / "feedback_images"    # photos that came with verified corrections
MODELS_DIR = ML_DIR / "models"
BACKUP_DIR = MODELS_DIR / "backup"

# Ratchet's own category list (server/validation.ts), so results plug straight into the app.
CATEGORIES = ["Electrical", "Plumbing", "Carpentry", "Civil Maintenance", "Civil / Structural", "Furniture",
              "IT / Networking", "Cleaning / Sanitation", "Mechanical", "Other"]
SEVERITIES = ["Minor", "Major"]     # two levels only: whatever used to be "Medium" is now "Major"


def two_level(severity):
    """Old three-level labels (training data, saved corrections) become two levels: Medium -> Major."""
    return "Major" if severity == "Medium" else severity

for _d in (MODELS_DIR, BACKUP_DIR, FEEDBACK_IMAGES):
    _d.mkdir(parents=True, exist_ok=True)
