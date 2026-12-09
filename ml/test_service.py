"""Checks the report-analyser service end to end without starting a server.   Run: ml\\.venv\\Scripts\\python.exe ml\\test_service.py"""
import io, json, sys
from PIL import Image, ImageDraw
from fastapi.testclient import TestClient
import app as service
import analyzer

client = TestClient(service.app)
fails = []


def check(label, ok, extra=""):
    print(("PASS " if ok else "FAIL ") + label + (f"  [{extra}]" if extra and not ok else ""))
    if not ok: fails.append(label)


def jpeg(size=(640, 480), color=(150, 150, 150), crack=False, noise=True) -> bytes:
    import random
    img = Image.new("RGB", size, color); d = ImageDraw.Draw(img)
    if noise:
        for _ in range(size[0] * size[1] // 40): d.point((random.randrange(size[0]), random.randrange(size[1])), fill=tuple(max(0, min(255, c + random.randint(-25, 25))) for c in color))
    if crack:
        x, y = size[0] // 5, 0
        while y < size[1]: nx = x + random.randint(-14, 14); d.line([(x, y), (nx, y + 12)], fill=(25, 25, 25), width=3); x, y = nx, y + 12
    b = io.BytesIO(); img.save(b, "JPEG", quality=88); return b.getvalue()


def post(title="", description="", zone="", photos=(), existing=None):
    files = [("photos", (f"p{i}.jpg", data, "image/jpeg")) for i, data in enumerate(photos)]
    data = {"title": title, "description": description, "building_zone": zone}
    if existing is not None: data["existing"] = json.dumps(existing)
    return client.post("/analyze-report", data=data, files=files or None)


h = client.get("/health").json()
check("health reports both models", h["status"] == "ok" and h["text_model"], str(h)[:120]); print("   vision model loaded:", h["vision_model"])

r = post("Sparks from socket", "When I plugged in my charger there were sparks and the socket turned black.", "LH 101")
j = r.json(); check("analyze-report answers 200", r.status_code == 200, r.text[:200])
for key in ("suggested_category", "suggested_severity", "safety_concern", "summary", "key_points", "what_photos_show", "missing_details", "duplicate_check"):
    check(f"response has '{key}'", key in j)
check("sparks -> Electrical, Major, safety shown", j["suggested_category"] == "Electrical" and j["suggested_severity"] == "Major" and j["safety_concern"]["show"] and j["safety_concern"]["title"] == "Possible safety concern", str(j)[:200])
check("2-3 sentence summary", 2 <= j["summary"].count(". ") + 1 <= 4, j["summary"])
check("3-4 key points", 3 <= len(j["key_points"]) <= 4, str(j["key_points"]))
check("no photo is stated plainly", "No photograph was attached" in j["what_photos_show"])
check("asks for a photo (no photo attached)", any("photo" in m.lower() for m in j["missing_details"]), str(j["missing_details"]))
check("duplicate_check has the required keys", set(j["duplicate_check"]) == {"is_duplicate", "matching_complaint_id", "similarity"})

r = post("Fan noise", "Ceiling fan makes a loud rattling noise since yesterday in LH 204, but no sparks or smell.", "LH 204")
j = r.json(); check("a denied hazard is not flagged ('no sparks or smell')", not j["safety_concern"]["show"] and not j["details"]["hazards"], str(j["suggested_severity"]) + str(j["details"]["hazards"]))   # severity itself can now be Major from the model alone (there is no middle level)

pool = [{"id": "CMP-0007", "title": "Projector shows no signal", "description": "The projector in LH 101 shows no signal from the laptop.", "building_zone": "LH 101", "status": "Pending HoD Review"},
        {"id": "CMP-0008", "title": "Projector shows no signal", "description": "The projector in LH 101 shows no signal from the laptop.", "building_zone": "LH 101", "status": "Resolved"},
        {"id": "CMP-0009", "title": "Tap leaking", "description": "Tap in the hostel washroom leaks.", "building_zone": "Hostel B", "status": "Open"}]
j = post("Projector no display", "Projector in LH 101 is on but shows no signal when the laptop is connected.", "LH 101", existing=pool).json()["duplicate_check"]
check("duplicate found among OPEN complaints of the same place", j["is_duplicate"] and j["matching_complaint_id"] == "CMP-0007" and j["similarity"] > 0.55, str(j))
j = post("Projector no display", "Projector in the seminar hall is on but shows no signal.", "Seminar hall", existing=pool).json()["duplicate_check"]
check("same wording in a different place is a weaker match", j["similarity"] < 0.8, str(j))
j = post("Broken bench", "The bench leg is broken.", "Library", existing=pool).json()["duplicate_check"]
check("unrelated complaint is not a duplicate", not j["is_duplicate"], str(j))
j = post("Projector no display", "Projector in LH 101 shows no signal.", "LH 101", existing=[pool[1]]).json()["duplicate_check"]
check("a RESOLVED complaint is never a duplicate", not j["is_duplicate"])

if h["vision_model"]:
    crack, plain = jpeg(crack=True), jpeg()
    j = post("Wall crack", "There is a crack on the wall near the staircase in Block B since last week.", "Block B", photos=[crack]).json()
    print("   crack photo ->", j["what_photos_show"][:150]); check("a photo is described and analysed", "photo" in j["what_photos_show"].lower() and j["details"]["photos_analysed"] == 1)
    j = post("Wall", "Wall looks old.", "Block B", photos=[plain, plain]).json(); check("two photos are analysed together", j["details"]["photos_analysed"] == 2)
    r = post("x", "y", photos=[b"not an image"]); check("an unreadable 'photo' does not crash the service", r.status_code == 200 and "could not be read" in r.json()["what_photos_show"], r.text[:150])
    blurry = Image.new("RGB", (640, 480), (120, 120, 120)); b = io.BytesIO(); blurry.save(b, "JPEG"); j = post("Wall", "Wall issue", "Block B", photos=[b.getvalue()]).json()
    check("a featureless photo is flagged as low quality and a clearer one is requested", any("clearer" in m.lower() for m in j["missing_details"]), str(j["missing_details"]) + j["what_photos_show"])

# ---- the "Fan / Broken" case: very short reports, and photos that are not about a wall ----
for t, d, cat in [("Fan", "Broken", "Electrical"), ("Light", "Not working", "Electrical"), ("Tap", "Leaking", "Plumbing"), ("Door", "Broken", "Carpentry"), ("Bench", "Broken", "Furniture"), ("Wifi", "Slow", "IT / Networking")]:
    j = post(t, d, "LH001").json()
    check(f"a one-word report '{t} / {d}' is read as {cat}", j["suggested_category"] == cat, j["suggested_category"])
    check(f"  ... and flagged as low confidence, asking for more detail", j["details"]["low_confidence"] and "low confidence" in j["key_points"][0] and any("exactly is broken" in m for m in j["missing_details"]))
from common import IMAGES_DIR
tile = IMAGES_DIR / "test" / "crack" / "pavement_074-125.jpg"
if h["vision_model"] and tile.exists():
    crack_tile = tile.read_bytes()
    j = post("Wall crack", "A long crack on the wall near the staircase since last week.", "Block B", photos=[crack_tile]).json()
    check("a wall-crack report with a real cracked-concrete photo: cracking is found", "visible cracking" in j["what_photos_show"] and "cracking detected" in j["key_points"][1], j["what_photos_show"][:120])
    j = post("Fan", "Broken", "LH001", photos=[crack_tile]).json()
    check("the SAME concrete-looking photo on a FAN report makes no crack claim", "crack" not in j["key_points"][1].lower().replace("not checked for cracks", "") and "not checked for cracks" in j["what_photos_show"] and j["details"]["crack_probability"] == 0.0, str(j["key_points"][1]) + " | " + j["what_photos_show"][:140])
    check("the fan report's severity is not raised by the photo", j["suggested_severity"] == post("Fan", "Broken", "LH001").json()["suggested_severity"] and "cracking" not in " ".join(j["details"]["severity_reasons"]))
    j = post("Ceiling fan not working", "The fan above the back bench does not rotate at all.", "LH 204", photos=[crack_tile]).json()
    check("'ceiling fan' is not mistaken for a ceiling", "not checked for cracks" in j["what_photos_show"], j["what_photos_show"][:140])

# ---- the object detector (ceiling fans): only if models/object_detector.pt exists ----
if h.get("object_model"):
    from common import DATASET_DIR
    labels = DATASET_DIR / "objects" / "labels" / "test"
    fan_photos = [p for p in sorted((DATASET_DIR / "objects" / "images" / "test").glob("*.*")) if (labels / (p.stem + ".txt")).exists() and (labels / (p.stem + ".txt")).read_text().strip()]
    seen = [(p, analyzer.object_engine.analyse([p.read_bytes()])) for p in fan_photos[:12]]; rate = sum(bool({"ceiling_fan", "fan"} & set(o["found"])) for _, o in seen) / max(len(seen), 1)
    check(f"the detector finds a fan in most unseen fan photos ({rate:.0%} of {len(seen)})", rate >= 0.6, f"{rate:.0%}")
    fan_photo = next((p for p, o in seen if {"ceiling_fan", "fan"} & set(o["found"])), None)
    if fan_photo:
        j = post("Fan", "Broken", "LH001", photos=[fan_photo.read_bytes()]).json()
        check("a report with a fan photo says the photo shows a ceiling fan", " fan " in (" " + j["what_photos_show"].lower()) and "% match" in j["what_photos_show"], j["what_photos_show"][:140])
        check("... no crack claim for a fan photo", "crack" not in j["what_photos_show"].lower() and "crack" not in j["key_points"][1].lower().replace("not checked for cracks", ""), j["key_points"][1])
        check("... listed as 'fan is visible' in the key points, category Electrical", "fan is visible" in j["key_points"][1] and j["suggested_category"] == "Electrical", j["key_points"][1] + " | " + j["suggested_category"])
        check("... the fault is stated as the complainant's report, and a seen fan is described as 'doesn't seem to be working'",
              "reported broken by the complainant" in j["key_points"][0] and "doesn't seem to be working" in j["key_points"][1] and "doesn't seem to be working" in j["what_photos_show"] and "doesn't seem to be working" in j["summary"],
              j["key_points"][0] + " | " + j["key_points"][1])
        j = post("Problem", "Something is not working properly in the classroom since yesterday in LH 204", "LH 204", photos=[fan_photo.read_bytes()]).json()
        check("a vague report is read as Electrical because the photo shows a fan", j["suggested_category"] == "Electrical" and bool({"ceiling_fan", "fan"} & set(j["details"]["objects_found"])), j["suggested_category"] + str(j["details"]["objects_found"]))
        check("a fan report asks what the fan actually does", any("fan" in m.lower() for m in j["missing_details"]), str(j["missing_details"]))
    tile_path = IMAGES_DIR / "test" / "crack" / "pavement_074-125.jpg"
    if tile_path.exists():
        j = post("Wall crack", "A long crack on the wall near the staircase since last week.", "Block B", photos=[tile_path.read_bytes()]).json()
        check("a cracked-concrete photo is not mistaken for a fan", " fan " not in (" " + j["what_photos_show"].lower()) and j["details"]["objects_found"] == {}, j["what_photos_show"][:120])

j = post("Fan", "Not working", "LH001").json()
check("a text-only fan report says what was reported, as the complainant's claim", "reported not working by the complainant" in j["key_points"][0], j["key_points"][0])
from nlp_engine import reported_problem
for words, label in [("The blade is bent and the fan wobbles", "bent"), ("Fan stopped working yesterday", "not working"), ("Cover is damaged", "damaged"), ("Tap is leaking", "leaking"), ("Everything is fine here", None)]:
    check(f"the reported fault is read from '{words}' -> {label}", reported_problem(words) == label, str(reported_problem(words)))
check("empty request is refused (400)", post().status_code == 400)
check("more than 6 photos is refused (400)", post("t", "d", photos=[jpeg((64, 64))] * 7).status_code == 400)
check("a bad 'existing' value is refused (400)", client.post("/analyze-report", data={"title": "t", "description": "d", "existing": "{not json"}).status_code == 400)
check("feedback with an unknown category is refused", client.post("/feedback", data={"complaint_id": "x", "title": "t", "category": "Aliens", "severity": "Major"}).status_code == 400)
check("feedback with an unknown severity is refused", client.post("/feedback", data={"complaint_id": "x", "title": "t", "category": "Electrical", "severity": "High"}).status_code == 400)
check("CORS allows the portal origin", client.options("/analyze-report", headers={"Origin": "http://127.0.0.1:5174", "Access-Control-Request-Method": "POST"}).headers.get("access-control-allow-origin") == "http://127.0.0.1:5174")
check("CORS refuses other origins", "access-control-allow-origin" not in client.options("/analyze-report", headers={"Origin": "http://evil.example", "Access-Control-Request-Method": "POST"}).headers)
check("a web page cannot trigger /retrain or /feedback (Origin header, no admin token)", client.post("/retrain", headers={"Origin": "http://evil.example"}).status_code == 403 and client.post("/feedback", headers={"Origin": "http://evil.example"}, data={"complaint_id": "x", "title": "t", "category": "Electrical", "severity": "Major"}).status_code == 403)
check("severity has two levels only: Minor and Major (there is no Medium)", client.get("/health").json()["severities"] == ["Minor", "Major"] and all(post(t, d, "LH 1").json()["suggested_severity"] in ("Minor", "Major") for t, d in [("Fan", "Broken"), ("Tap leaking", "The tap keeps dripping"), ("Bench", "A bench is scratched"), ("Sparks", "Sparks from the socket")]))

print(f"\n{'ALL PASSED' if not fails else str(len(fails)) + ' FAILED'}"); sys.exit(1 if fails else 0)
