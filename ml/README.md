# Ratchet report analyser (offline machine learning)

A small Python service that powers the **Analyse my report** button on the New complaint page. It reads the complaint's **title and
description**, looks at the **photos**, and returns a category, **Major / Minor**, a safety warning, a plain-English summary, what
the photos show, the details that are missing, and whether the complaint may already be reported. It runs entirely on this computer:
no internet and no API key are needed once it is set up.

```
Complainant portal  ->  Ratchet server (Node)  ->  ml/app.py (FastAPI, 127.0.0.1:8001)
                                                      |- nlp_engine.py     text model + safety words + missing details + duplicates
                                                      |- vision_engine.py  crack detector (MobileNetV3-Small) + photo description
                                                      `- analyzer.py       combines both into one answer
```

## Run it

```powershell
npm run ml                                    # starts the service on http://127.0.0.1:8001  (docs: /docs)
```
`ML_SERVICE_URL=http://127.0.0.1:8001` in `.env` makes the Ratchet server use it for the **ML analyser** card (button **Scan with ML**) on the New complaint page. That card never uses the API key, and the separate **AI report analyser** card never uses this service. If the service is not running, the ML card says so and complaints can still be submitted.

First-time setup on a new laptop (Python 3.14 was used; the models are already trained and stored in `ml/models/`):
```powershell
py -m venv ml\.venv
ml\.venv\Scripts\python.exe -m pip install torch torchvision --index-url https://download.pytorch.org/whl/cpu
ml\.venv\Scripts\python.exe -m pip install -r ml\requirements.txt
```
Everything is addressed relative to the `ml` folder, so the whole project folder can be copied to another computer.

## What it can and cannot do

| Input | Handled by | Notes |
|---|---|---|
| Title + description | text model (TF-IDF + logistic regression) | category from Ratchet's 10 categories, severity Minor/Major (two levels only) |
| Hazard words (sparks, exposed wires, burning smell, collapse, flooding near electrics, stuck lift...) | rule list in `nlp_engine.py` | always raises the severity to **Major** and shows the safety warning; "no sparks" is understood as a denial |
| Photos | crack detector trained on SDNET2018 + a 'looks like concrete' guard | **concrete cracks only.** Photos of fans, sockets, furniture and other objects are skipped (no crack claim) and the description says so |
| Missing details | rules | asks for a room number, since when, a photo, whether it sparks, how wide a crack is, and so on |
| Duplicates | TF-IDF similarity + same place | compares against **open** complaints only (Ratchet sends its department's open complaints) |

Severity rule: the text model proposes it; hazard words force **Major** (the hazard list is `ml/hazards.json`; the Node server reads the same file, so the AI button applies the same safety rules); a photo with a clear crack lifts **Minor to Major**. There is no middle level: the old
"Medium" was merged into **Major** (the text model was retrained on two levels). The reason is shown to the user ("Because it mentions sparking").

## Recognising equipment in photos (object detector)

A second photo model, a small **YOLOv8** detector (`object_engine.py`, weights `models/object_detector.pt`), finds known equipment in a photo. It was trained on two public Roboflow datasets, both CC BY 4.0: ceilFan200 (238 real photos of ceiling fans) and `appliances` (real photos of fans, tube lights and bulbs, capped at 300), shrunk to 416 px, plus fan-free negative images (room backgrounds and concrete tiles) so it also learns what is *not* a fan. Classes: `fan`, `tube_light`, `bulb` (the dataset's on/off states are merged).

**Only fans are reported.** Measured on photos it never saw (`eval_objects.py`, `models/object_metrics.json`):

| Class | Found in unseen photos | Verdict |
|---|---|---|
| fan | **86-94%** at 50% confidence; mAP50 0.91, precision 78% | reported |
| bulb | 0% reported / mAP50 0.16 | not reliable: detected internally, **never shown** |
| tube light | 0% reported / mAP50 0.04 | not reliable: detected internally, **never shown** |

False reports: 0 of 30 wallpaper photos, 0 of 80 concrete tiles, 0 of 17 screenshots, and 1 of 16 bulb photos with no fan. A class is only ever reported if its measured mAP50 on unseen test photos is 0.60 or more (`RELIABLE_MIN_MAP50`), so a wrong "tube light" claim never reaches the page. The light photos in the dataset have tiny, inconsistent boxes (product adverts, partial boxes), so lights need better data. When a fan is found the page says so ("The photo shows a fan (87% match)"), a fan in the photo counts as evidence for the **Electrical** category even if the text is vague, and the missing-details box asks what the fan actually does (a photo cannot show noise or whether it turns). If `object_detector.pt` is missing, the service works without it.

To teach it more (sockets, switches, damaged wires, better lights), download Roboflow datasets in **YOLOv8** format, check them first (`inspect_yolo.py <folder> --sheet sheet.png` shows classes, box counts and a picture sheet; *look at the pictures*: one electrical dataset turned out to be floor-plan drawings, not photos), then:
```powershell
ml\.venv\Scripts\python.exe ml\make_object_dataset.py "<folder 1>" "<folder 2>" --rename old=new ... --shrink 416 --quality 78 --max-per-folder 300   # merges, re-splits by source photo, adds negatives
ml\.venv\Scripts\python.exe ml\train_objects.py --epochs 40 --imgsz 416                                                                      # 40 epochs, about 1 hour on a laptop CPU
ml\.venv\Scripts\python.exe ml\eval_objects.py                                                                                               # found in unseen photos? false alarms?
```
Keep `ML_Dataset` under 50 MB (the script prints the size of what it wrote). New classes named in `object_engine.py` (`socket`, `switch`, `burned_socket`, `damaged_wire`...) map to Electrical, and a *burnt* or *damaged* fitting found in a photo raises the severity to **Major**. `check_photo.py <photo>` shows exactly what the detector sees in any photo, including detections the page hides.
## Short reports and photos that are not about a wall

- **Object words guide the category.** With only a word or two (`Fan` / `Broken`) the text model has little to go on, so the thing named counts heavily (fan, light, socket -> Electrical; tap, toilet -> Plumbing; door, window -> Carpentry; bench, desk -> Furniture; wifi, projector -> IT / Networking...). Such reports are marked **low confidence** in the key points, the summary says the category is a guess, and the missing-details box asks what exactly is broken. The word list is `OBJECT_HINTS` in `nlp_engine.py`; vague words like *leaking* are deliberately left out.
- **The crack check is used only when the report is about a surface.** If the title and description are about a fan, a tap or a bench (not a wall, ceiling, floor, beam, plaster...), the photo is *not* checked for cracks, the page says so, and the photo cannot change the severity. `ceiling fan` is not read as a ceiling. A photo of a wall that does not look like concrete or plaster is also not checked, and the page says that instead of claiming "no cracks".

## Accuracy (measured on data the model had not seen)

Photo model (`models/vision_metrics.json`): on **630 SDNET2018 test photos it never saw** (different source photos than training), accuracy **83.3%**,
crack precision 86.5%, crack recall 79.1% (it misses about 1 crack in 5), accuracy by surface: bridge deck 80%, pavement 85%, wall 85%. In the full
pipeline (`eval_photos.py`) a *confident* "visible cracking" needs 90% certainty: 53% of cracked tiles reach it and 0% of crack-free tiles do; 87% of
cracked tiles are at least flagged "may show fine cracks". A photo that does not look like concrete or plaster skips the crack check: the service measures what real concrete looks like (grain, edges, colour, contrast; `texture_profile.py`, fitted on the 2,940 training tiles by `fit_concrete_profile.py`) and judges only the tiles that match, and only if at least 60% of the photo does. It accepts 99% of unseen real concrete tiles and 10 of 10 large wall photos, and rejected all 47 non-concrete images I could test it on (30 Windows wallpaper photos, 17 UI screenshots, plus noise, flat colours and gradients) with no crack claim (`eval_guard.py`). I had no photos of fans or sockets to test with, so check your own with `check_photo.py`.

Text model (`models/text_metrics.json`): on **synthetic** complaints with unseen wordings, category 99.7% and severity 93.3%. That is an upper bound,
because the synthetic categories use clearly different vocabulary. On **48 hand-written complaints** (`eval_realistic.py`), the first, untouched run scored
category 94%, severity 81% exact (96% within one level) and safety flag 92%. After I fixed the rule gaps it exposed, the same set scores 94% / 90% / 100%,
but that set was then used for tuning, so treat the first run as the honest figure.

## Known limits

- The photo model only understands **cracks in concrete / plaster**. Electrical, plumbing, furniture and IT problems are judged from the text alone.
- It was trained on 3,000 photos of one campus, taken with one camera. Smooth painted indoor walls, wet surfaces and other cameras may do worse.
- The complaint text model learned from synthetic data. Real complaints will be messier, so expect lower accuracy until verified corrections are added.
- Severity from text is a suggestion; a person (HoD, Maintenance Head) always decides.

## Files

| File | Purpose |
|---|---|
| `app.py` | FastAPI service: `POST /analyze-report`, `POST /feedback`, `POST /retrain`, `GET /health` |
| `analyzer.py`, `nlp_engine.py`, `vision_engine.py` | the analysis |
| `train_vision.py` | fine-tunes the photo model on `ML_Dataset/sdnet_sample` (about 45 minutes on a laptop CPU) |
| `train_text.py` | trains the text model on `ML_Dataset/complaints.csv` (+ verified corrections), seconds |
| `make_sdnet_sample.py` | builds the small balanced SDNET2018 sample (36 MB) from the 504 MB download, split by source photo |
| `make_complaints_dataset.py` | writes the synthetic starter complaints |
| `feedback_trainer.py` | logs verified corrections and retrains, with backups in `models/backup/` |
| `texture_profile.py`, `fit_concrete_profile.py` | the 'looks like concrete' guard that keeps the crack model away from non-concrete photos |
| `check_photo.py <photo>` | shows exactly what the photo model says about any photo (concrete share, crack match, what the page will print) |
| `eval_realistic.py`, `eval_photos.py`, `eval_guard.py`, `test_service.py` | checks (hand-written complaints; photos; the guard; the whole service) |

## Getting better over time

1. When a HoD or Maintenance Head corrects the category or severity, send it:
   `POST /feedback` with `complaint_id, title, description, building_zone, category, severity` (and optionally `photo` + `photo_label=crack|no_crack`).
   It is appended to `ML_Dataset/feedback_log.csv` (photos go to `ML_Dataset/feedback_images/`).
2. `POST /retrain` retrains the text model on the synthetic rows plus all verified rows (verified rows count 3x). `?vision=true` also fine-tunes the photo
   model on verified photos, and keeps the result only if it is not worse on the validation images. Every retrain first copies the current models to
   `models/backup/<timestamp>/`, so you can roll back by copying them back.
3. Set `ML_ADMIN_TOKEN` to require an `X-Admin-Token` header on `/feedback` and `/retrain`. The service only listens on this computer unless you set `ML_HOST`.

## Data and credits

Photos: **SDNET2018**, Dorafshan, Thomas and Maguire, Utah State University, CC BY 4.0, https://doi.org/10.15142/T3TD19
(Data in Brief 21 (2018) 1664-1668). Complaint text: synthetic, written by `make_complaints_dataset.py`.
