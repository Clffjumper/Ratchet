# Smart Campus Complaint Management System — Ratchet

A React/TypeScript + Express/TypeScript application with exactly three login portals: Complainant, HoD, and Maintenance Head. They share private evidence, a persistent SQLite database, and server-sent live updates. HoD manages portal access and department audit inspection. Technicians are assignable staff records, not portal users.

## This workspace is ready to run

Dependencies are installed and the local development accounts below are already seeded. Their password is `CampusCare@2026!`. Run `npm.cmd run dev` and open http://localhost:5173. For a fresh checkout, follow the setup steps below.

## Quick start (Windows PowerShell)

Requires Node.js 22.13 or newer (Node 24 LTS recommended).

```powershell
npm.cmd install
Copy-Item .env.example .env
```

Set `SEED_PASSWORD` in `.env` to a development password of at least 12 characters, then run:

```powershell
npm.cmd run seed
npm.cmd run dev
```

Open **http://localhost:5173**. Vite proxies `/api` to port 4000. On macOS/Linux, use `npm` in place of `npm.cmd`.

### Development accounts

All accounts use the password you selected in `SEED_PASSWORD`. Seeding does not overwrite existing passwords or insert sample complaints.

| Portal | Email |
| --- | --- |
| Complainant | student@campus.test |
| HoD | hod@campus.test |
| Maintenance Head | maintenance@campus.test |

Accounts are scoped to Computer Science & Engineering. To provision another department, create its department, users, and relevant technician records in the database using the seed script as a provisioning example. Public self-registration is not enabled. HoDs manage Complainant, HoD and Maintenance Head accounts through Manage users, including Excel imports. Do not use development accounts for a public deployment.

## Run a production build locally

```powershell
npm.cmd run build
npm.cmd start
```

Open **http://127.0.0.1:4000**. Express serves the built frontend and API together. `start` executes TypeScript through the installed tsx runtime, so install development dependencies on this host. For an HTTPS deployment, set `NODE_ENV=production` (secure cookies) and bind `HOST` as appropriate behind a trusted TLS reverse proxy. Do not set production mode for a plain HTTP local preview because browsers will not send the secure session cookie. `APP_ORIGIN` documents the expected frontend origin; the server does not enable cross-origin API access.

## AI configuration

Set these **server-only** variables in `.env` and restart the backend:

```dotenv
AI_BASE_URL=https://api.openai.com/v1
AI_MODEL=gpt-4.1-mini
AI_API_KEY=your-provider-key
```

The provider must support the OpenAI-compatible `/chat/completions` interface, image inputs, and `response_format: { type: "json_object" }`. Choose a vision-capable model available to your account. AI requests send the title, description, clarification conversation, original photographs resized for analysis, separately rendered annotated versions, and structured normalized annotation notes. Up to the first 12 photographs are included per analysis. Provider output is validated with Zod before persistence. API credentials never reach the frontend.

No credential means **unavailable**, not a fabricated diagnosis. Failed, timed-out, or malformed responses leave the complaint pending human review. No real provider call has been verified without your credentials. The automated provider test uses a clearly isolated HTTP fixture to test the request and response contract; it does not establish model accuracy.

**AI report analyser (New complaint form):** before submitting, a complainant can click **Analyse my report** to get a summary of their title, description and photos (including annotation notes), a suggested category and severity (the same safety-word rules as the ML button apply: if the complainant's own words describe a real hazard such as sparks, exposed wires or a burning smell, severity is Major with a safety warning, whatever the model said; the rules live in `ml/hazards.json`, shared by both buttons), key points, what the photos show, and any missing details. It uses the same provider settings, is stateless (`POST /api/complaints/analyse-draft`: nothing is stored, no complaint or workflow event is created), is student-only and rate-limited to 10 requests a minute. If no key is configured it says so and submission continues normally; invalid or failed provider output is reported as an error, never as an invented summary. Implementation: `server/draft-analysis.ts`, `DraftAnalyser` in `src/main.tsx`.

**Room picker (New complaint form):** the free-text room field is replaced by a searchable dropdown of the department's Digital Twin rooms (type to filter, arrow keys + Enter, Esc to close). Choosing a room fills and locks Building and Floor, opens the room's 3D model, and offers **Place Energon cube** to mark the exact spot (optional). On submit the server takes the building/floor/room text from the chosen twin, so it can never disagree with it. The spot is stored on the complaint (`twin_id`, `marker_x/y/z`) and shown in a **Marked location** card on the complaint page. It is deliberately *not* published as a shared Digital Twin marker, because complaints are private until the HoD approves them. If a department has no room models (or they can't be loaded), the original free-text room field is shown instead so complaints can still be submitted. Implementation: `src/RoomPicker.tsx`, `POST /api/complaints` in `server/app.ts`.

**Several cubes per complaint:** the complaint form can mark up to 10 Energon cubes in the chosen room (**Add another cube**). Each cube has its own description, **Confirm cube N**, **Move** and **Remove**, and every cube must be confirmed before submitting. Spots are stored in `complaint_spots` (existing single spots were copied in once; `complaints.marker_*` still mirrors the first). The Maintenance Head removes spots one at a time from the **Marked locations** card; the complainant answers each one, "No" brings that cube back, and "Yes" closes the complaint only when no other cube is still showing or awaiting an answer.

**Spot descriptions:** placing the cube on the complaint form opens a **Describe the problem at this spot** box (optional) with the cursor already in it. The note is saved with the complaint (`marker_note`), shown as **At this spot** on the Marked location card, used as the cube's label, and shown to the student if Maintenance removes the cube. In the Digital Twin section (all portals), the description form scrolls into view and is focused as soon as a cube is placed.

**Removing Energon cubes (Maintenance Head):** select a cube in **Digital Twin** (or open a complaint's **Marked location**) and press **Remove**, with an optional reason. The cube disappears for everyone immediately. It is hidden, not erased, and every removal is recorded in `cube_removals` and the audit log. The student who placed it then gets an **Action needed** card at the top of Notifications: *Is the issue fixed?* **Yes** keeps it removed. **No** brings the cube back and lets them raise it again: a resolved or closed complaint can be reopened, which sends it to HoD review as usual, and a shared Digital Twin cube opens **New complaint** pre-filled with the same room, spot and note. Cubes placed by staff are removed without asking anyone. HoDs and Maintenance Heads see each room's removals and the students' answers under the room's cube list. Implementation: `server/cube-removals.ts`, `src/CubeRemovals.tsx`.

**Closing on confirmation:** when the complainant answers **"Yes, it's fixed"**, either on a removed cube linked to their complaint or in the tracking page's feedback after resolution, the complaint is **Closed**. Closed complaints leave the main **Complaints / My complaints** and **Overview** lists and appear under **Closed complaints** in all three portals. Overview totals still count them. If a complaint closes before every step happened (for example, no technician was ever assigned), tracking marks those steps as **skipped**, not completed, and the history records that the complainant closed it.

AI distinguishes reported issues, visual evidence, and unconfirmed inferences. The maintenance head confirms the final severity; an AI result never changes workflow approval status. Major recommendations issue urgent notifications while preserving the approval trail. Maintenance receives urgent alerts before approval but cannot open private complaint details until HoD approval.

## Workflow

1. Complainant creates a complaint, supplies location and photos, and annotates affected objects. Pointers can be dragged; arrows and circles are drawn by dragging. Notes, undo/redo and individual deletion are available. Originals are retained.
2. The complaint appears for its department HoD immediately, even if AI is unavailable.
3. HoD approves, rejects with a required reason, or requests information. Complainant replies and new photos attach to the same complaint. A reply returns it to review and requests another AI analysis.
4. After approval, maintenance confirms final severity (**Minor** or **Major**; there is no middle level, and any older "Medium" value is converted to Major when the server starts) and category, and assigns one or more technicians in its jurisdiction. Workload and specialization are displayed.
5. Maintenance Head selects an assigned technician and records acceptance, start/resume and completion, with a work report. The same portal publishes progress, problems and material requests with images or PDFs. Technician identity and the Maintenance Head actor are retained in the audit trail.
6. Maintenance records repair or replacement requirements. A replacement record is **not** purchase authorization. Authorization/procurement is external to this version; document it in updates before work resumes.
7. Technician completion enters Pending Verification. Maintenance verifies and resolves, then separately closes. Verification may return work to Work in Progress.

Notifications and complaint views refresh through authenticated server-sent events. The browser reconnects automatically and reloads data on reconnect. Uploaded files are accessed only through authorization-checked endpoints.

## Progress tracking & intelligence

- **Complainant → Complaint tracking**: a card per complaint with progress ring, stage, priority, technician, estimate and delay state. **View tracking details** opens the 11-stage timeline, analytics, technician, schedule, work evidence (before/during/after), resolution feedback and the Complete Activity History.
- **HoD → Progress Intelligence**: status tiles, Needs-attention list, five charts (each with a table view), filters and a progress monitor. **SLA rules** edits per-department SLA hours.
- **Maintenance Head**: *Schedule work* records a confirmed visit and committed completion date. Updates can carry a photo phase and be marked *Internal* (hidden from complainants). Every complaint page has **Live tracking**.

How it works: every workflow action appends a row to `progress_events` (previous/new status, action, actor and role, remarks, visibility, attachments, metadata) inside the same transaction. SQLite triggers reject UPDATE and DELETE, so the history is permanent. Stages, percentages, delays and estimates are derived from those events (`server/progress.ts`); nothing is assigned manually. Delay is judged by time in the **current** stage against its SLA, not by total age. A server sweep (`SLA_SWEEP_MINUTES`, default 10) flags each delay once and notifies the responsible role plus the HoD. Estimates are labelled *Estimated from SLA rules* unless Maintenance committed a date. A complainant who reports the issue persists sends the complaint back to **HoD review**, not directly to maintenance. Complaints created before this feature were backfilled once from their existing history (marked `backfilled`). This app has no separate Campus Manager or Technician login, so those duties map to the Maintenance Head, who records technician work on their behalf; the activity log names the technician.

## Project structure

- `src/main.tsx`: responsive portals, dashboards, forms, timeline, notifications and audit view.
- `src/AnnotationEditor.tsx`: normalized annotation editor and shared evidence viewer.
- `src/api.ts`: API client and upload helpers.
- `server/app.ts`: API routes, role checks and guarded workflow transitions.
- `server/db.ts`: relational schema, transactions, status history and audit helpers.
- `server/auth.ts`: scrypt password hashing, sessions, CSRF and record authorization.
- `server/files.ts`: MIME/signature checks, image decoding limits and private storage.
- `server/ai.ts`, `server/vision-images.ts`: validated multimodal integration and rendered annotations.
- `server/notifications.ts`: persistent notifications and authenticated live events.
- `server/seed.ts`: idempotent development account provisioning.
- `tests/workflow.test.ts`: API integration and authorization tests.

## Storage and security

`DATA_DIR` (default `./data`) contains `campus.sqlite` and private `uploads/`. SQLite enables foreign keys, WAL and transactions. This is a single-server deployment: live subscriptions are held in process memory; durable business records and notifications live in the database. Back up both the database and upload directory together using SQLite-aware backup tooling. Do not expose DATA_DIR via a static web server.

The normalized schema contains roles, departments, users, sessions, technicians, complaints, complaint images/files, image annotations, AI analyses, HoD decisions, clarification messages, assignments, maintenance updates, severity assessments, replacement requests, notifications, status history and audit logs. Clarification questions and answers share one normalized conversation table with a kind discriminator; all operational records have foreign keys.

Attachments are limited to 6 per submission and 8 MB each. Images are limited to 40 megapixels and decoded before acceptance. PDF documents are allowed for maintenance updates only and downloaded as attachments. Production deployments should add malware scanning, private object storage, operational monitoring, backup recovery tests, account lifecycle controls, institutional SSO and any required data-retention policy before public rollout. This project is production-oriented but has not undergone an independent security audit.

SQLite was selected for a runnable development project with no separate database credentials. For multiple server instances, migrate the database access layer and schema to PostgreSQL, move attachments to private object storage, and replace process-local SSE fan-out with shared pub/sub. A PostgreSQL adapter is not included.

## Verification

```powershell
npm.cmd test
npm.cmd run build
```

Integration tests create an isolated temporary database and cover the fan complaint workflow through clarification, approval, assignment, replacement, technician completion, verification and closure; rejection; cross-student, cross-department and pre-assignment access restrictions; attachment protection; CSRF; invalid uploads and normalized annotation limits; live event delivery; persistence via a fresh database connection; provider failures; and an isolated vision provider contract fixture. Test data is removed afterward. Actual visual diagnosis requires a configured provider and real-world evaluation.


## Excel access management

Sign in as a HoD, open **Manage users**, then choose **Complainant portal**, **HoD portal**, or **Maintenance Head portal**. Each has its own upload form and user list. Upload one separate workbook for each portal; mixed-role uploads are rejected.

The first worksheet needs these headers:

| Name | Email | Phone | Department | Active |
| --- | --- | --- | --- | --- |
| User Name | user@example.edu | 9876543210 | cse | Yes |

The selected upload page assigns the role, so a Role column is not needed. If an older workbook includes Role, every row must match the selected portal. An existing email from another portal cannot be reassigned by importing it here.

`Phone Number` is also accepted as the phone header. Format phone cells as **Text**, especially for a leading zero or `+`. Email is the login ID and the phone number is the password exactly as entered. **No password change is required.** Passwords are hashed internally.

- Name, Email, Phone and Department are required. Active is optional (Yes by default).
- Use a department ID or name shown in the upload panel. A HoD manages only its own department.
- Existing emails in the selected portal update their account and phone password. New emails create accounts. Missing users are not removed.
- Every row is validated before saving; a bad row rejects the entire import with a row-specific error.
- Upload up to 1,000 users in a 5 MB `.xlsx` workbook. Formula cells are rejected.
- Use **Edit**, **Disable**, or **Enable** to modify access. Disabling or editing an account revokes its existing sessions. Updating your own account returns you to sign-in with the updated credentials.
- Existing development credentials remain unchanged until that account is edited or imported. Complaint history is preserved.

## Local ML report analyser (offline)

The New complaint page has two separate analysers. The **ML analyser** card (button **Scan with ML**, also under the Description box) uses a machine-learning service that runs on this computer, with no internet or API key. The **AI report analyser** card (button **Analyse with AI**) is the original one and needs an `AI_API_KEY`; the two never stand in for each other. The ML analyser is: a text model (category, **Major / Minor**, safety words, missing details, duplicate check) and a photo model that checks concrete surfaces for cracks. Start it with `npm run ml` (it listens on `127.0.0.1:8001`) and keep `ML_SERVICE_URL=http://127.0.0.1:8001` in `.env`. If it is not running, the ML card says so and tells you to start it; complaints can always still be submitted. The page shows the suggestion, the reason for the severity, a safety warning and a *may already be reported* notice (compared with the department's open complaints). Everything about it, including the training data, the measured accuracy, its limits and how HoD corrections retrain it, is in `ml/README.md`. The photo model only recognises concrete cracks, and the text model was trained on synthetic starter complaints, so treat its output as a suggestion. Training data lives in `ML_Dataset` (49 MB: a 36 MB balanced sample of SDNET2018, 12 MB of fan, tube-light and bulb photos, and `complaints.csv`; the research papers are in `docs/ml-papers`).

## Ratchet on a phone (live)

Run `npm run phone` (it reuses an API that is already running). It prints a Wi-Fi address such as `http://10.230.111.137:5180`. Open it in the phone browser while the phone is on the same Wi-Fi as the PC, then choose **Add to Home screen** to get a Ratchet icon. Saving a file on the PC updates the phone within a second or two. The API stays private on the PC; only the dev server is shared. If the phone cannot connect, allow Node.js on **Private networks** in Windows Firewall (port 5180).

## Several rooms, one model

Identical rooms (for example every lecture hall) can share one 3D model. Upload the model once (or list it in `Models/rooms.json`, see below), open **Digital Twin -> Room tools** (HoD and Maintenance Head), rename it to `LH01`, then use **Create more rooms with this model** (name starts with `LH`, from 2 to 30, 2 digits) to make LH02..LH30. Each room has its own cubes and complaints and the same model file; **Replace the model** updates every room that shares it, and **Rename room** keeps the room's cubes and complaints. A model already installed under another name is not added again from the Models folder. API: `POST /api/twins/:id/rename`, `POST /api/twins/:id/rooms` and `POST /api/twins/:id/model`.

## Complaints a HoD raises

A HoD (or Maintenance Head) can raise a complaint from their Complainant portal. It is tagged **Raised by HoD** (or **Raised by Maintenance Head**) in the lists, on the complaint page and in tracking. The students (CRs) of the HoD's department can **read** a HoD's complaint (description, photos, marked spots, progress), but not act on it: replying to a clarification, giving feedback and reopening stay with the person who raised it (`403` for anyone else). A Maintenance Head's own complaints are not opened to CRs. Ordinary CR complaints stay private to their owner, the department HoD and, once approved, Maintenance. Implementation: `canAccess` in `server/auth.ts` and `ownComplaint` in `server/app.ts`.

## Complaint cubes in the Digital Twin

Cubes marked on a complaint also appear in that room's **Digital Twin** view, listed as `CMP-0012 · spot 1` under the cube counter. They stay private to the complaint: only the right people see them: the complainant, the HoD and the students (CRs) of the complaint's department (including complaints the HoD raised from the Complainant portal), and any Maintenance Head once the HoD has approved it. Other departments never see them. Removed cubes and closed or rejected complaints are not shown. They are separate from the *shared* cubes anyone can place in the Digital Twin; removal of a complaint cube still happens from the complaint page. API: `GET /api/twins/:id/complaint-spots`.

## Built-in rooms (Models/rooms.json)

Every start installs rooms from the `Models` folder, and never overwrites anything. A `.glb` with no entry in `Models/rooms.json` becomes one room named after its file. An entry lists the rooms that use that model, for identical rooms. The project ships with `{ "LH.glb": { "prefix": "LH", "from": 1, "to": 8, "digits": 3 } }`, which gives **LH001 to LH008**: one model file, eight rooms, each with its own cubes and complaints. A list also works (`{ "CL.glb": ["CL1", "CL2"] }`). To add more rooms, put the model in `Models`, add an entry and restart. Names that already exist are skipped, an identical model that is already installed is reused instead of copied, and a bad entry is reported in the server log without stopping the others. In the app, **Digital Twin -> Room tools** can still rename a room, create more rooms from its model, or replace the model for every room that shares it.

## Room Digital Twins

Open **Digital Twin** in the Complainant, HoD or Maintenance Head sidebar. Select a room from the dropdown to view its uploaded model. Drag to orbit, scroll/pinch to zoom, right-drag/two-finger drag to pan, and use **Reset view** to frame the room again. All three portals can place a glowing Energon cube at a point in the room and enter an error description. Saved cube positions and descriptions are shared across the department portals and refresh through the live-event connection. Select a cube or its list entry to read the error.

HoDs and maintenance heads can choose **Upload room model** and upload a self-contained **glTF Binary v2 (`.glb`)** file up to **50 MB**. Geometry and PNG/JPEG textures must be embedded; external resources and Draco/Meshopt/KTX2 compression are not supported. Export an uncompressed GLB from your modeling tool. No model-generation or sensor feed is included.

Rooms are **campus-wide and uncategorised**: every account in every department sees every room. A room is **named after its file** (`Classroom_Twin.glb` becomes "Classroom_Twin"); uploading a file with the same name replaces that room's model. Only `.glb` is accepted, so convert `.fbx` files to GLB first. Every `.glb` in the `Models` folder is installed as a built-in room at server start if no room has that name (so `Models\Classroom_Twin.glb` is there by default). Existing rooms were renamed from their file names once. Cubes placed in a shared room are visible to everyone; a complaint's own marked spot stays private to that complaint. On the complaint form the complainant types Building and Floor and picks the room; Maintenance Heads also pick the department. Upload events refresh authorized open room lists through the existing live-event connection. Issue cube records are stored with the room's model-space position, error text and author in `digital_twin_markers`.

Model metadata persists in `digital_twins`; private files are stored in `DATA_DIR/digital-twins/`. Include this directory in backups. Models are only served through authenticated, department-scoped routes. GLB structure and embedded resources are checked on upload; models that fail rendering display a viewer error. Actual browser rendering needs a WebGL-capable browser with hardware acceleration.

Implementation: `server/twins.ts`, `src/DigitalTwin.tsx`, and the lazily loaded `src/RoomViewer.tsx`. Viewer API references: [GLTFLoader](https://threejs.org/docs/pages/GLTFLoader), [OrbitControls](https://threejs.org/docs/pages/OrbitControls.html).

## Unified Maintenance Head Portal

The dashboard lists HoD-approved complaints within the signed-in Maintenance Head?s department. Category filters are All categories, Electrical, Plumbing, Carpentry, Civil Maintenance and Other. Search, priority (Minor/Major), status, building, technician and inclusive submission-date range filters combine; Clear filters restores the combined view. Priority uses the confirmed severity, falling back to the AI suggestion.

Historical Civil / Structural records appear in Civil Maintenance. Furniture, IT / Networking, Cleaning / Sanitation and Mechanical appear in Other. Stored categories and AI results are preserved. Existing users, complaints, assignments, evidence and audit relationships are not deleted or reassigned. The internal STUDENT role continues to represent Complainant for database compatibility.

Legacy TECHNICIAN and ADMIN identities remain only to preserve relationships and historical attribution. Their logins and existing sessions are denied. Seeded electrical/plumbing staff remain available for assignment within Maintenance Head. HoD retains department-scoped access management and audit viewing. There are no category-specific portals.

## One sign-in, portal switching

Run `npm.cmd run dev` and open **http://127.0.0.1:5173**, **5174** or **5175** (the API runs on port 4000 behind them). All three ports show the same login page and any account can sign in on any of them, but **each port keeps its own session**, so a complainant, an HoD and a Maintenance Head can stay signed in side by side in one browser (browsers share cookies between ports, so the server uses a separate session cookie per port). Use one port per person. If two tabs on the *same* port sign in as different users, the browser can only hold one sign-in: the older tab detects this the next time you use it, never acts as the wrong person, and switches to the account that is really signed in (or, if it is still the same person, simply refreshes its security token and carries on).

| Account | Lands in | Can switch to |
| --- | --- | --- |
| Username (complainant) | Complainant portal | — |
| HoD username | HoD portal | Complainant portal |
| MH username | Maintenance Head portal | Complainant portal |

Sign in with a **username** (or, for older accounts, the email address). HoD and Maintenance Head accounts get a **Switch portal** control in the sidebar. The chosen portal is stored on the server for that session, and every permission check uses it: an HoD working in the Complainant portal sees only their own complaints and cannot open HoD pages until they switch back. The colour theme follows the portal in use. The app ships a web app manifest, so supporting browsers offer **Install app**; the installed app opens on the login page.

### Accounts sheet

In the HoD portal, **Manage users → Upload accounts sheet** (with a **Download template** button) accepts an `.xlsx` whose first worksheet has the columns **Username · Password · HoDUsername · HoDPassword · MHUsername · MHPassword** (there is no Department column). **The department comes from the username**: its leading letters before `CR`, `HoD` or the first digit (2–6 letters), so `AICR01` and `AIHoD` belong to **AI**, `CSBSCR02` to **CSBS**, `CSE12` to **CSE**. A department is created automatically the first time its code appears. **Maintenance Heads belong to no department**: they see every department's approved complaints, rooms and technicians, and choose a department when they raise a complaint as a complainant or upload a room model. The **main HoD** (the seeded `hod@campus.test`) can upload for every department and create HoD and Maintenance Head accounts; any other HoD can only add Complainant accounts for their own department and manage their own department's accounts. Each department's HoD sees only that department's complaints. **Uploading replaces the previous sheet by default**: you first get a review (accounts to add, update, move to the department their username names, and disable), then confirm. Accounts from earlier sheets that are missing from the new file are *disabled*, never deleted, so complaint history stays; the uploader, the main HoD and email-based accounts are never touched, and a non-main HoD only replaces their own department's Complainant accounts. Choose *Add and update only* to keep everything else. A disabled account comes back, with its new password, when a later sheet includes it. Sign-in attempts are rate-limited by failures only (30 per 15 minutes per address), so a classroom sharing one network is not locked out. Each username/password pair is a separate account; blank pairs are skipped. Usernames are 3–60 letters, numbers, dots, dashes or underscores (stored lowercase, case-insensitive at login); passwords need at least 4 characters and are stored hashed. Sign-in accepts any length, so older accounts with shorter passwords keep working until their password is changed. Uploading an existing username updates its password and ends its old sessions. The whole sheet is validated first, and any bad row cancels the upload with its row number. Username accounts have a **Reset password** action in the user list. The older per-portal Name/Email/Phone import still works.
