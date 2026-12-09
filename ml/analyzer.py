"""Combines the text and photo engines into one report: category, Major/Minor, safety concern, summary, key points,
what the photos show, missing details and a duplicate check."""
import re
from nlp_engine import TextEngine, hazards_in, for_model, missing_details, find_duplicate, load_csv_pool, crack_relevant, reported_problem, SAFETY_MESSAGE
from vision_engine import VisionEngine
from object_engine import ObjectEngine
from clip_engine import ClipEngine

text_engine = TextEngine()
vision_engine = VisionEngine()
object_engine = ObjectEngine()
SURFACE_SURE = 0.80              # CLIP 'a concrete wall or floor' at or above this counts as a surface the crack model may judge
clip_engine = ClipEngine()      # optional: zero-shot 'what is in the photo' (needs open_clip_torch); without it the service works as before
STRUCTURAL = re.compile(r"\b(beam|column|pillar|slab|wall|ceiling|roof|parapet|lintel|stairs?|floor|foundation)\b")


def reload_models():
    text_engine.reload(); vision_engine.reload(); object_engine.reload(); clip_engine.reload()


def _first_sentence(text: str, limit=160) -> str:
    s = re.split(r"(?<=[.!?])\s+", " ".join(text.split()))[0].strip()
    return (s[: limit - 1] + "…") if len(s) > limit else s


def analyze_report(title: str, description: str, building_zone: str = "", photos: list | None = None, existing: list | None = None) -> dict:
    title, description, zone, photos = (title or "").strip(), (description or "").strip(), (building_zone or "").strip(), photos or []
    if not text_engine.loaded: raise RuntimeError("The text model is not trained yet. Run ml/train_text.py.")
    full = f"{title}. {description}"
    obj = object_engine.analyse(photos)                      # equipment found in the photos (ceiling fan, ...)
    if not obj["found"] and clip_engine.loaded:             # the detector found nothing it trusts: let CLIP say what the photo shows (fan, tube light, desk ...)
        clip = clip_engine.analyse(photos)
        if clip["found"]:
            found = {k.replace(" ", "_"): v for k, v in clip["found"].items()}      # "tube light" -> "tube_light", the name the rest of the code uses
            obj = {**obj, "found": found, "sentence": clip["sentence"], "categories": clip["categories"]}
    t = text_engine.predict(for_model(title), for_model(description), obj["categories"]); haz = hazards_in(full)
    if obj["hazard"]: haz.append("damaged or burnt electrical equipment in the photo")
    category, severity, reasons = t["category"], t["severity"], []
    article = lambda word: "an" if word[0] in "AEIOU" else "a"

    # Is a crack check meaningful here? Only if the report is about a wall, ceiling, floor, beam... (not a fan, a tap or a bench).
    vis = vision_engine.analyse(photos)
    if photos and not vis.get("checked") and not obj["found"] and clip_engine.loaded:
        # the texture check did not recognise the concrete (a different mix or finish); if CLIP is sure it is a wall/floor surface, check it anyway
        ok = []
        for raw in photos[:6]:
            try: ok.append(clip_engine.probs(raw).get("a concrete wall or floor", 0.0) >= SURFACE_SURE)
            except Exception: ok.append(False)
        if any(ok): vis = vision_engine.analyse(photos, surface_ok=ok)
    # ...or if the photo itself looks like a concrete / plaster surface, shows no equipment, and the text is vague (not clearly about a fan, tap...)
    names_equipment = re.search(r"\b(fans?|lights?|tube ?lights?|bulbs?|taps?|pipes?|switch(es)?|sockets?|wires?|wiring|computers?|projectors?|ac|cooler|bench(es)?|chairs?|desks?|tables?|doors?|windows?|toilets?|sinks?|wifi|network)\b", full.lower())
    vague = not names_equipment and (category == "Other" or t["category_confidence"] < 0.45 or len(f"{title} {description}".split()) < 6)
    relevant = crack_relevant(full, category) or bool(vis.get("checked") and not obj["found"] and vague)
    crack_found, possible_crack = vis["crack_found"] and relevant, vis["possible_crack"] and relevant
    if relevant and (crack_found and t["category_confidence"] < 0.30 or (crack_found or possible_crack) and category == "Other"): category = "Civil / Structural"
    low_confidence = t["category_confidence"] < 0.45 or len(f"{title} {description}".split()) < 6
    if category in obj["categories"]: low_confidence = False     # the photo itself backs this category (e.g. a fan -> Electrical)

    if haz:
        severity = "Major"; reasons.append("it mentions " + ", ".join(haz[:3]))
    elif crack_found and severity == "Minor":
        severity = "Major"; reasons.append("the photo shows visible cracking")
    if not reasons: reasons.append("the wording of the report points to this level")

    missing = missing_details(title, description, zone, len(photos), category, haz, vis)
    if low_confidence: missing.insert(0, "What exactly is broken and how (for example: the fan does not turn, makes a noise, or sparks)")
    elif ({"ceiling_fan", "fan"} & set(obj["found"]) or re.search(r"\bfan\b", full.lower())) and not re.search(r"rotat|turn|spin|wobbl|noise|slow|speed|regulator|capacitor|hum|stuck|blade", full.lower()):
        missing.insert(0, "What the fan does: does not turn, runs slowly, wobbles or makes a noise")
    elif ({"tube_light", "bulb"} & set(obj["found"]) or re.search(r"\b(tube ?light|bulb|light)s?\b", full.lower())) and not re.search(r"flicker|blink|buzz|hum|dim|switch|dead|fuse|starter|choke|glow|burn|fell|loose|broken|cracked", full.lower()):
        missing.insert(0, "What the light does: does not switch on, flickers, buzzes or is dim")
    missing = list(dict.fromkeys(missing))[:5]
    dup = find_duplicate(title, description, zone, existing if existing is not None else load_csv_pool())

    # ---- what the photos show: only claim cracks when the report is about a surface ----
    photos_text = vis["description"]
    problem = reported_problem(full)      # what the complainant says is wrong: their claim, never something the photo proved
    seen = " and ".join(f"{'an' if k.replace('_', ' ')[0] in 'aeiou' else 'a'} {k.replace('_', ' ')}" for k in obj["found"])      # "a fan"
    if obj["sentence"]:   # something recognisable is in the photo
        if relevant and vis.get("checked"): photos_text = obj["sentence"] + " " + vis["description"]
        else:
            if {"ceiling_fan", "fan"} & set(obj["found"]):
                photos_text = obj["sentence"] + " The fan doesn't seem to be working."     # the user's chosen wording whenever a fan is seen
            else:
                claim = (f" You report it as {problem}. A photo cannot confirm that, or show what is wrong with it, so your HoD and Maintenance Head will need to inspect it."
                         if problem else " A photo cannot show whether equipment works, so your HoD and Maintenance Head will still need to look at it.")
                photos_text = obj["sentence"] + claim + " It was not checked for cracks because your report is not about a wall or surface."
    if photos and not relevant and not obj["sentence"] and vis.get("quality_issue") != "unreadable":
        n = len(photos); quality = f" The image looks {vis['quality_issue']}." if vis.get("quality_issue") else ""
        photos_text = (f"{'A photo was' if n == 1 else f'{n} photos were'} attached but not checked for cracks: your report is about {article(category)} {category.lower()} problem, and the photo "
                       f"check only looks for cracks in concrete and masonry.{quality} Your HoD and Maintenance Head can see the photo{'s' if n > 1 else ''} when they review it.")

    # ---- plain-English summary (2-3 sentences) ----
    issue = f"{title.rstrip('.')} - {description}" if title and len(description.split()) < 6 and description else (_first_sentence(description) or title)
    s1 = f"The complainant reports: {issue}" + ("" if issue.endswith((".", "!", "?", "…")) else ".")
    s2 = f"This looks like {article(category)} {category} issue with {severity} severity ({reasons[0]})" + (", but the report is short, so treat the category as a guess." if low_confidence else ".")
    checked = relevant and vis.get("checked", False)   # a crack check really ran on at least one photo
    photo_hint = ("A photo was attached and checked for cracks." if checked else f"The attached photo shows {seen}." + (" The fan doesn't seem to be working." if {"ceiling_fan", "fan"} & set(obj["found"]) else "") if seen else "A photo was attached but could not be checked for cracks." if photos and relevant
                  else "A photo was attached for the reviewer to see." if photos else "No photo was attached.")
    s3 = (f"Adding {missing[0][0].lower() + missing[0][1:]} could speed up review." if missing else "The report looks complete.")
    summary = " ".join([s1, s2, photo_hint + " " + s3]).strip()

    object_point = ", ".join(f"{k.replace('_', ' ')} is visible ({v:.0%} match)" for k, v in obj["found"].items())
    if {"ceiling_fan", "fan"} & set(obj["found"]): object_point += "; the fan doesn't seem to be working"
    elif object_point and problem: object_point += f"; the photo cannot confirm it is {problem}"
    photo_point = ("no photograph attached." if not photos else object_point + ("; not checked for cracks." if not relevant else ".") if object_point and not (relevant and checked)
                   else "attached, not checked for cracks (the report is not about a wall or surface)." if not relevant
                   else "attached, but it does not look like a concrete or plaster surface, so no crack check was made." if not checked
                   else "cracking detected." if crack_found else "possible fine cracks, low confidence." if possible_crack else "no cracks detected.")
    key_points = [f"Issue: {title.rstrip('.') or 'untitled complaint'}" + (f", reported {problem} by the complainant" if problem else "") + f" (suggested category: {category}{', low confidence' if low_confidence else ''}).",
                  "Photo: " + photo_point,
                  f"Location: {zone}." if zone else "Location: not clearly stated.",
                  f"Severity {severity}: {reasons[0]}." if severity != "Minor" or haz else "Severity Minor: looks like a low-impact issue."]
    if haz: key_points[3] = f"Safety: report mentions {', '.join(haz[:3])}."

    return {
        "suggested_category": category, "suggested_severity": severity,
        "safety_concern": {"show": bool(haz), "title": "Possible safety concern" if haz else "", "message": SAFETY_MESSAGE if haz else ""},
        "summary": summary, "key_points": key_points[:4], "what_photos_show": photos_text, "missing_details": missing,
        "duplicate_check": {"is_duplicate": dup["is_duplicate"], "matching_complaint_id": dup["matching_complaint_id"], "similarity": dup["similarity"]},
        "details": {"category_confidence": round(t["category_confidence"], 3), "severity_confidence": round(t["severity_confidence"], 3),
                    "severity_probs": t["severity_probs"], "category_alternatives": t["category_probs"], "severity_reasons": reasons, "hazards": haz,
                    "crack_probability": round(vis["crack_prob"], 3) if relevant else 0.0, "crack_check_relevant": relevant, "objects_found": {k: round(v, 3) for k, v in obj["found"].items()}, "low_confidence": low_confidence, "photos_analysed": len(vis["photos"]), "duplicate_title": dup.get("matching_title", ""),
                    "models": {"vision": vision_engine.loaded, "text": text_engine.loaded, "objects": object_engine.loaded}},
    }
