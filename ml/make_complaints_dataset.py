"""Generate a SYNTHETIC campus-complaint dataset (ML_Dataset/complaints.csv) for training the text model.

There is no public dataset of campus maintenance complaints, so this writes realistic ones from templates. It is a starting set, not
real data: replace it (or add to it) with real, HoD-verified complaints through the /feedback and /retrain endpoints as they accumulate.
Severity follows the rule used by Ratchet: Major = a hazard to people or property (sparks, exposed wires, burning smell, structural
failure, flooding near electrics, stuck lift...), Medium = something that does not work or leaks, Minor = cosmetic or low-impact.
About 4% of severities are deliberately flipped, so the model does not learn that the labels are perfect.

Run:  ml\\.venv\\Scripts\\python.exe ml\\make_complaints_dataset.py
"""
import csv, random
from common import COMPLAINTS_CSV

R = random.Random(7)
LOCATIONS = ["LH 101", "LH 204", "LH 008", "LH-12", "CL 3", "CL-05", "Block A, 2nd floor", "Block B, ground floor", "Main building corridor",
             "Library reading hall", "Hostel B, room 214", "Boys hostel washroom", "Girls hostel, 3rd floor", "Canteen", "Seminar hall",
             "Computer Lab 2", "Electronics Lab", "Mechanical workshop", "Admin block", "Staff room, Block C", "Parking area",
             "Sports complex", "Auditorium", "CSE department office", "Physics lab", "Chemistry lab", "Gate 2", "Playground", "Cafeteria", "Seminar Hall 2"]
IMPACT = ["Students are finding it difficult to attend lectures.", "This is the second time I am reporting it.", "Please look into it at the earliest.",
          "It has been like this for a few days.", "Reporting on behalf of the class.", "", "", "", "It started yesterday evening.",
          "Nobody has checked it so far.", "We informed the office earlier but nothing happened.", "Kindly fix it before the next class.",
          "It is affecting the whole batch.", "It was fine last week.", "Noticed it while coming for the morning session."]

# category -> {"objects": [...], "Minor": [...], "Medium": [...], "Major": [...]}; a problem phrase reads after "<object> ".
BANK = {
 "Electrical": {"objects": ["ceiling fan", "tube light", "LED panel", "power socket", "switch board", "AC", "UPS", "extension board", "wall fan", "exhaust fan", "water cooler", "projector socket", "main panel", "corridor light", "lab bench power strip"],
  "Minor": ["makes a slight humming sound", "regulator knob is loose", "cover plate is cracked", "label is missing", "one bulb is dim", "switch feels a bit stiff", "has a little dust and needs cleaning"],
  "Medium": ["is not working", "stopped working since morning", "keeps tripping the MCB", "flickers continuously", "does not switch on", "runs very slowly", "has no power", "turns off by itself every few minutes"],
  "Major": ["is sparking when switched on", "has exposed wires hanging out", "gives an electric shock when touched", "smells like something is burning", "is smoking", "has a melted switch", "caused a short circuit with a loud bang", "has bare live wires near the students"]},
 "Plumbing": {"objects": ["tap", "wash basin", "flush tank", "urinal", "water cooler", "pipe", "drain", "overhead tank", "geyser", "shower", "water purifier", "washroom tap"],
  "Minor": ["drips slowly", "handle is loose", "has low pressure", "is missing its cap", "makes a little noise when opened"],
  "Medium": ["is leaking continuously", "is blocked", "has no water coming", "is not flushing", "is overflowing slightly", "leaks at the joint", "keeps running all day"],
  "Major": ["burst and is flooding the corridor", "is leaking right next to the electrical panel", "has sewage overflowing into the washroom", "is pouring water onto a switchboard", "flooded the floor and water is reaching the sockets"]},
 "Carpentry": {"objects": ["door", "window", "cupboard", "wooden bench", "notice board", "shelf", "door lock", "hinge", "wooden frame", "locker door"],
  "Minor": ["has peeling paint", "handle is missing", "has scratches", "hinge is slightly loose", "needs polishing", "edge is rough"],
  "Medium": ["will not close properly", "lock is jammed", "glass is stuck", "has fallen off its hinge", "is warped and sticks", "latch is broken"],
  "Major": ["fell off and is hanging dangerously", "frame is about to fall", "has a broken glass pane at head height", "collapsed and nearly hurt someone", "has jagged broken wood sticking out"]},
 "Civil Maintenance": {"objects": ["floor tiles", "wall paint", "corridor floor", "ramp", "steps", "ceiling plaster", "stair railing", "compound wall", "pavement", "washroom floor"],
  "Minor": ["paint is peeling", "has a small hairline crack in the plaster", "a tile is chipped", "has a small damp patch", "needs repainting", "has dust marks"],
  "Medium": ["tiles are broken and loose", "has water seepage", "plaster is coming off", "has a pothole", "is uneven and people trip", "has damp walls after rain"],
  "Major": ["plaster fell down from the ceiling", "has a large crack across the stairs", "floor is sinking", "step is broken and there is a risk of falling", "railing has come off at the stairs"]},
 "Civil / Structural": {"objects": ["beam", "column", "slab", "classroom wall", "roof", "parapet wall", "retaining wall", "ceiling", "lintel", "foundation wall"],
  "Minor": ["has a hairline crack", "has a thin surface crack in the plaster", "shows a small crack near the corner"],
  "Medium": ["crack is widening", "is leaking in the rain", "has spalling concrete", "has a long crack running along it", "shows rust stains and cracks"],
  "Major": ["has a wide diagonal crack and looks unsafe", "is cracked and bending", "is sagging in the middle", "is leaning and may fall", "has concrete pieces falling down", "has exposed rusted rebar and big cracks", "may collapse"]},
 "Furniture": {"objects": ["bench", "desk", "chair", "table", "podium", "locker", "whiteboard", "notice board", "cot", "mattress", "almirah"],
  "Minor": ["is scratched", "wobbles slightly", "has graffiti on it", "is missing a screw", "has a stained surface", "needs cleaning"],
  "Medium": ["is broken", "has a broken leg", "seat collapsed", "drawer is jammed", "board is cracked", "cannot be used", "is damaged and unusable"],
  "Major": ["has sharp broken edges that injure students", "collapsed under a student", "has a loose bolt and may fall on someone", "has metal edges sticking out that cut people"]},
 "IT / Networking": {"objects": ["wifi router", "LAN port", "projector", "desktop computer", "monitor", "network switch", "printer", "smart board", "CCTV camera", "lab server", "keyboard", "mouse"],
  "Minor": ["is slow", "has a stuck key", "is not working properly sometimes", "has a missing label", "has a dead pixel", "cable is untidy"],
  "Medium": ["is down in the lab", "shows no signal", "will not boot", "is jammed", "is dead", "is not responding", "keeps disconnecting", "has stopped working"],
  "Major": ["has the whole lab network down during the exam", "is overheating in the server room", "has all computers off during the practical exam", "is smoking and the network switch is hot", "has a UPS beeping and the server shutting down"]},
 "Cleaning / Sanitation": {"objects": ["washroom", "dustbin", "corridor", "classroom floor", "canteen area", "drain", "garbage point", "stairs", "water tank area", "urinal"],
  "Minor": ["is dusty", "was not swept today", "is full", "has cobwebs", "needs mopping"],
  "Medium": ["has a foul smell", "is dirty and unusable", "has garbage piled up", "has stagnant water breeding mosquitoes", "has no soap or water", "is not cleaned for days"],
  "Major": ["has sewage overflowing and is a health hazard", "has dead rodents and a health risk", "has broken glass all over the floor", "has a chemical spill on the floor"]},
 "Mechanical": {"objects": ["lift", "generator", "water pump", "AC compressor", "lab machine", "motor", "main gate", "lathe machine", "exhaust fan unit", "hydraulic jack"],
  "Minor": ["makes a slight noise", "needs oiling", "squeaks", "has worn paint", "needs a service check"],
  "Medium": ["is not starting", "has stopped working", "stops between floors sometimes", "is vibrating a lot", "is jammed", "does not work properly"],
  "Major": ["got stuck with people inside", "is emitting smoke", "motor is sparking", "has a missing guard and exposed moving parts", "has a gas leak smell", "is overheating and burning"]},
 "Other": {"objects": ["parking area", "signboard", "garden", "road", "street light", "gate", "lawn", "stray dogs issue", "pest problem", "fire exit", "noise problem", "manhole"],
  "Minor": ["is faded", "grass is overgrown", "has a small pothole", "needs attention", "is untidy"],
  "Medium": ["has stray dogs near the entrance", "has no lights at night", "has many potholes", "has a bee hive near the classroom", "needs urgent attention", "is blocked by parked vehicles"],
  "Major": ["has a tree branch about to fall on the walkway", "has a snake near the classroom corridor", "has an open manhole", "is blocked and is a fire hazard", "has a fire exit chained shut"]},
}
STYLES = ["{Obj} {prob} in {loc}.", "{Obj} {prob}", "{Obj} {prob} ({loc})", "Problem with the {obj} in {loc}", "{Obj} in {loc}: {prob}"]
DESC = ["The {obj} in {loc} {prob}. {impact}", "Noticed that the {obj} {prob}. Location: {loc}. {impact}", "{loc}: the {obj} {prob}. {impact} Please check.",
        "I want to report that the {obj} {prob}. It is in {loc}. {impact}", "Dear sir/madam, the {obj} at {loc} {prob}. {impact}", "{obj} {prob}. {impact}",
        "While in {loc} we saw that the {obj} {prob}. {impact} Kindly arrange a repair."]
VAGUE = [("Please fix", "Something is not working properly here, please fix it as soon as possible.", "Other", "Medium"),
         ("Issue in classroom", "There is an issue in the classroom. Please send someone.", "Other", "Medium"),
         ("Not working", "It is not working since yesterday.", "Other", "Medium"),
         ("Problem", "Please check the problem near the entrance.", "Other", "Minor")]


def make_row(idx, category, sev, rng):
    bank = BANK[category]; obj = rng.choice(bank["objects"]); prob = rng.choice(bank[sev]); loc = rng.choice(LOCATIONS)
    style = rng.choice(STYLES); dstyle = rng.choice(DESC)
    fill = dict(obj=obj, Obj=obj[0].upper() + obj[1:], prob=prob, loc=loc, impact=rng.choice(IMPACT))
    title = style.format(**fill).strip(); desc = " ".join(dstyle.format(**fill).split())
    if rng.random() < 0.18: desc = desc.lower()
    if rng.random() < 0.10: desc = desc.replace(" the ", " ", 1)
    if rng.random() < 0.20: title = title.rstrip(".")
    return dict(title=title, description=desc, building_zone=loc if rng.random() < 0.93 else "", category=category, severity=sev, source_template=f"{category}|{obj}|{prob}")


def main():
    rows = []; counts = {"Minor": 0.28, "Medium": 0.45, "Major": 0.27}
    per_cat = 170
    for category in BANK:
        for sev, share in counts.items():
            for _ in range(round(per_cat * share)): rows.append(make_row(len(rows), category, sev, R))
    for title, desc, cat, sev in VAGUE:
        for _ in range(8): rows.append(dict(title=title, description=desc, building_zone=R.choice(LOCATIONS + [""]), category=cat, severity=sev, source_template="vague|" + title))
    R.shuffle(rows)
    flipped = 0
    for r in rows:  # label noise: real reviewers disagree about severity
        if r["source_template"].startswith("vague") or R.random() > 0.04: continue
        r["severity"] = R.choice([s for s in ("Minor", "Medium", "Major") if s != r["severity"]]); flipped += 1
    for i, r in enumerate(rows, 1):
        r["complaint_id"] = f"SYN-{i:04d}"; r["status"] = R.choices(["Open", "In progress", "Resolved"], [0.5, 0.2, 0.3])[0]
    cols = ["complaint_id", "title", "description", "building_zone", "category", "status", "severity", "source_template"]
    with open(COMPLAINTS_CSV, "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=cols); w.writeheader(); w.writerows(rows)
    from collections import Counter
    print(f"{len(rows)} synthetic complaints -> {COMPLAINTS_CSV}  ({flipped} severities flipped as label noise)")
    print("categories:", dict(Counter(r["category"] for r in rows))); print("severity:", dict(Counter(r["severity"] for r in rows)))
    print("distinct templates:", len({r["source_template"] for r in rows}))


if __name__ == "__main__":
    main()
