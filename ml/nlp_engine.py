"""Text side of the report analyser: category, severity, safety hazards, missing details, duplicates and the written summary."""
import json
import re
from pathlib import Path
import joblib
import numpy as np
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity
from common import MODELS_DIR, COMPLAINTS_CSV, SEVERITIES

# ---------------------------------------------------------------------------------------------------------------- safety hazards
# The rules live in hazards.json, which the Node server reads too (server/hazards.ts), so the ML button and the AI button use the same list.
HAZARDS_FILE = Path(__file__).with_name("hazards.json")
_rules = json.loads(HAZARDS_FILE.read_text(encoding="utf-8"))
HAZARDS = [(r["label"], r["pattern"]) for r in _rules["hazards"]]      # (label, regex) - checked against title + description; a match ignores a "no / not / without" just before it
NEGATIONS = re.compile(_rules["negation"])
SAFETY_MESSAGE = "Keep clear of the affected area and contact campus security if anyone is in danger. This portal is not an emergency service."


NEGATED_HAZARD = re.compile(r"\b(no|not|without|never|nothing)\s+(\w+\s+){0,2}?(spark\w*|smok\w*|smell\w*|burn\w*|shock\w*|fire|flame\w*)\b", re.I)


def for_model(text: str) -> str:
    """Drop phrases like 'no sparks' or 'not smoking' before the text model sees them, so a denial is not read as a warning."""
    return NEGATED_HAZARD.sub(" ", text)


def hazards_in(text: str) -> list:
    t = text.lower(); found = []
    for label, pattern in HAZARDS:
        for m in re.finditer(pattern, t):
            if not NEGATIONS.search(t[max(0, m.start() - 24):m.start()]):
                found.append(label); break
    return found


# ------------------------------------------------------------------------------------------------------------- object words -> category
# A short report like "Fan - broken" gives the text model almost nothing to work with, so the thing that is named counts too.
# Longer phrases are matched first ("ceiling fan" must not be read as a ceiling).
OBJECT_HINTS = {
    "Electrical": ["ceiling fan", "wall fan", "exhaust fan", "tube light", "tubelight", "wall socket", "power socket", "switch board", "switchboard", "air conditioner",
                   "fan", "light", "lights", "bulb", "lamp", "led", "socket", "sockets", "switch", "plug", "wire", "wires", "wiring", "mcb", "ups", "ac", "charger", "extension", "regulator", "electric", "electrical", "power"],
    "Plumbing": ["tap", "taps", "faucet", "pipe", "pipes", "flush", "toilet", "urinal", "basin", "drain", "geyser", "shower", "tank", "sink", "water cooler"],   # not "leak" / "water": a roof can leak too
    "Carpentry": ["door", "doors", "window", "windows", "hinge", "lock", "latch", "cupboard", "shelf", "frame", "glass"],
    "Furniture": ["bench", "benches", "desk", "chair", "chairs", "table", "podium", "locker", "whiteboard", "blackboard", "cot", "mattress", "almirah"],
    "IT / Networking": ["wifi", "wi-fi", "internet", "network", "lan", "router", "projector", "computer", "pc", "monitor", "keyboard", "mouse", "printer", "laptop", "server", "cctv", "smart board", "smartboard"],
    "Mechanical": ["lift", "elevator", "generator", "pump", "motor", "compressor", "gate", "machine", "lathe"],
    "Civil / Structural": ["beam", "column", "pillar", "slab", "roof", "parapet", "foundation", "lintel"],
    "Civil Maintenance": ["tile", "tiles", "paint", "plaster", "floor", "stairs", "staircase", "step", "steps", "ramp", "pavement", "wall", "whitewash", "seepage", "dampness", "ceiling"],
    "Cleaning / Sanitation": ["dirty", "dust", "dusty", "garbage", "dustbin", "smell", "cleaning", "mosquito", "mosquitoes", "washroom"],
}
_PHRASES = sorted({(w, c) for c, ws in OBJECT_HINTS.items() for w in ws}, key=lambda x: (-len(x[0]), x[0]))


def hinted_categories(text: str) -> dict:
    """{category: number of distinct object words found}. Matched words are removed so a phrase cannot count twice."""
    t = " " + re.sub(r"[^a-z0-9\- ]", " ", text.lower()) + " "; found = {}
    for word, cat in _PHRASES:
        pat = f" {word} "
        if pat in t:
            found[cat] = found.get(cat, 0) + 1; t = t.replace(pat, "  ")
    return found


# What the complainant says is wrong, in their own terms (first match wins; more specific wordings first).
REPORTED_PROBLEMS = [
    (r"\bnot\s+(working|rotating|turning|spinning|switching\s+on|starting)\b|\b(stopped|stops|doesn'?t|does\s+not|won'?t|isn'?t|is\s+not)\s+(working|work|rotate|rotating|turn|turning|spin|spinning|start|starting)\b|\bdead\b", "not working"),
    (r"\bbent\b", "bent"), (r"\bbroken\b|\bbroke\b|\bsnapped\b|\bcrack(ed)?\b", "broken"), (r"\bdamag\w*", "damaged"), (r"\bmissing\b", "missing a part"),
    (r"\b(loose|hanging|wobbl\w*|falling)\b", "loose"), (r"\b(noisy|noise|rattl\w*|grinding|humming)\b", "making a noise"), (r"\bleak\w*|\bdripp\w*", "leaking"),
    (r"\b(burnt|burned|burning)\b", "burnt"), (r"\b(slow|slowly)\b", "running slowly"), (r"\bflicker\w*|\bblink\w*", "flickering"), (r"\bblocked\b|\bclogged\b", "blocked"),
]


def reported_problem(text: str) -> str | None:
    """The fault the complainant describes ('broken', 'not working', 'bent'...), or None. It is their claim, not something a photo has shown."""
    t = text.lower()
    return next((label for pattern, label in REPORTED_PROBLEMS if re.search(pattern, t)), None)


STRUCTURE_WORDS = re.compile(r"\b(cracks?|cracked|wall|walls|ceiling|floor|beam|column|pillar|slab|roof|plaster|paint|damp\w*|seepage|concrete|stairs?|staircase|tiles?|pavement|parapet|lintel|foundation|masonry|brick)\b")
OBJECT_PHRASES_TO_IGNORE = re.compile(r"\b(ceiling|wall)\s+(fan|light|lights|socket|sockets|clock|switch|mounted)\b|\b(floor|wall)\s+(lamp)\b")


def crack_relevant(text: str, category: str) -> bool:
    """Is a crack check on the photo meaningful for this report? Only when it is about a wall, ceiling, floor, beam... not about a fan or a tap."""
    if category in ("Civil / Structural", "Civil Maintenance"): return True
    return bool(STRUCTURE_WORDS.search(OBJECT_PHRASES_TO_IGNORE.sub(" ", text.lower())))


# ---------------------------------------------------------------------------------------------------------------------- text model
class TextEngine:
    def __init__(self):
        self.loaded = False; self.metrics = {}; self.reload()

    def reload(self):
        path = MODELS_DIR / "text_model.joblib"
        if not path.exists(): self.loaded = False; return
        bundle = joblib.load(path)
        self.vec, self.cat, self.sev, self.metrics = bundle["vectorizer"], bundle["category"], bundle["severity"], bundle.get("metrics", {})
        self.loaded = True

    def predict(self, title: str, description: str, extra_hints: dict | None = None) -> dict:
        text = f"{title}. {description}".lower(); X = self.vec.transform([text])
        cp, sp = self.cat.predict_proba(X)[0].copy(), self.sev.predict_proba(X)[0]
        # What the report names counts too: add weight to categories whose object words appear (a lone "Fan" -> Electrical).
        hints = hinted_categories(f"{title}. {description}")
        weight = 1.0 if len(text.split()) < 6 else 0.35   # with only a word or two ("Fan - broken") the thing named matters most
        # Equipment the photo detector is confident about (a ceiling fan -> Electrical) decides when the text is vague ("Other" or unsure),
        # but only nudges when the text is clear (a wall-crack report with a fan somewhere in the photo stays a wall-crack report).
        vague = str(self.cat.classes_[int(np.argmax(cp))]) == "Other" or float(cp.max()) < 0.6
        photo_weight = 1.5 if vague else 0.3
        for i, c in enumerate(self.cat.classes_):
            cp[i] += weight * min(hints.get(str(c), 0), 2)
            cp[i] += photo_weight * min((extra_hints or {}).get(str(c), 0), 1)
        cp = cp / cp.sum()
        ci, si = int(np.argmax(cp)), int(np.argmax(sp))
        return {"category": str(self.cat.classes_[ci]), "category_confidence": float(cp[ci]), "severity": str(self.sev.classes_[si]),
                "severity_confidence": float(sp[si]), "severity_probs": {str(c): round(float(p), 3) for c, p in zip(self.sev.classes_, sp)},
                "category_probs": {str(c): round(float(p), 3) for c, p in sorted(zip(self.cat.classes_, cp), key=lambda x: -x[1])[:3]}}


# ------------------------------------------------------------------------------------------------------------------ missing details
LOCATION_WORDS = re.compile(r"\b(lh|cl|room|block|floor|lab|hostel|library|hall|canteen|cafeteria|corridor|building|auditorium|department|office|gate|ground|parking|washroom|stairs?|staff)\b")
TIME_WORDS = re.compile(r"\b(since|yesterday|today|morning|evening|night|days?|weeks?|hours?|started|ago|last|from|monday|tuesday|wednesday|thursday|friday|saturday|sunday|again|second time)\b")
SIZE_WORDS = re.compile(r"\b(\d+\s?(mm|cm|inch|feet|ft|m)|wide|long|thin|hairline|width|length|growing|widening|bigger|spreading)\b")


def missing_details(title, description, zone, n_photos, category, hazards, vision) -> list:
    text = f"{title}. {description}".lower(); out = []
    if not zone.strip() and not LOCATION_WORDS.search(text): out.append("Exact building and room number")
    elif not re.search(r"\d", f"{zone} {text}") and category not in ("Other", "Cleaning / Sanitation"): out.append("Room or floor number")
    if len(description.split()) < 8: out.append("A fuller description of what is wrong")
    if not TIME_WORDS.search(text): out.append("Since when the problem has been there")
    if category == "Electrical" and not re.search(r"spark|hot|smell|burn|shock|smoke|trip|hum|noise", text): out.append("Whether it is sparking, hot or smells of burning")
    if category in ("Plumbing",) and re.search(r"leak|drip|flood|overflow", text) and not re.search(r"near|electric|socket|switch|panel|slow|fast|continuous", text): out.append("How fast the water is leaking, and whether it is near any electrical equipment")
    if category in ("Civil / Structural", "Civil Maintenance") and re.search(r"crack", text) and not SIZE_WORDS.search(text): out.append("How long and how wide the crack is, and whether it is getting bigger")
    if category == "IT / Networking" and not re.search(r"power|on|boot|signal|wifi|lan|network|internet|\d", text): out.append("Whether the device powers on, and which system or lab number it is")
    if category == "Furniture" and not re.search(r"hurt|injur|sharp|unstable|fall|safe", text): out.append("Whether anyone could get hurt (sharp edges, unstable)")
    if hazards: out.append("Whether anyone is at risk and whether the area has been kept clear")
    if n_photos == 0: out.append("A close-up photo of the problem" + (" with a coin or ruler for scale" if "crack" in text else ""))
    elif vision and vision.get("quality_issue"): out.append("A clearer, well-lit photo")
    seen, final = set(), []
    for d in out:
        if d not in seen: seen.add(d); final.append(d)
    return final[:5]


# ------------------------------------------------------------------------------------------------------------------------ duplicates
def _norm_zone(z: str) -> str: return re.sub(r"[^a-z0-9]", "", (z or "").lower())


def find_duplicate(title, description, zone, existing, threshold=0.55) -> dict:
    none = {"is_duplicate": False, "matching_complaint_id": None, "similarity": 0.0}
    pool = [e for e in existing if str(e.get("status", "")).lower() not in ("resolved", "closed", "rejected") and (e.get("title") or e.get("description"))]
    if not pool: return none
    docs = [f"{e.get('title','')} {e.get('description','')}" for e in pool]; query = f"{title} {description}"
    vec = TfidfVectorizer(ngram_range=(1, 2), sublinear_tf=True, stop_words="english").fit(docs + [query])
    sims = cosine_similarity(vec.transform([query]), vec.transform(docs))[0]
    best, best_i = 0.0, -1
    for i, e in enumerate(pool):
        z1, z2 = _norm_zone(zone), _norm_zone(e.get("building_zone") or e.get("location") or "")
        weight = 1.0 if z1 and z1 == z2 else 0.8 if not z1 or not z2 else 0.55   # same place counts for more
        if sims[i] * weight > best: best, best_i = float(sims[i] * weight), i
    if best_i < 0: return none
    return {"is_duplicate": best >= threshold, "matching_complaint_id": str(pool[best_i].get("id") or pool[best_i].get("complaint_id") or "") or None,
            "similarity": round(best, 2), "matching_title": pool[best_i].get("title", "")}


def load_csv_pool() -> list:
    """Open complaints from complaints.csv that are NOT synthetic starter rows (those would give false 'duplicates')."""
    import csv
    if not COMPLAINTS_CSV.exists(): return []
    with open(COMPLAINTS_CSV, encoding="utf-8", newline="") as f:
        return [{"id": r["complaint_id"], **r} for r in csv.DictReader(f) if not r.get("complaint_id", "").startswith("SYN-")]
