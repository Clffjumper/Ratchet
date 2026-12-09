# Verification record

Validated on 16 October 2026 with Node.js 26.8.1 on Windows.

- `npm.cmd run build`: passed TypeScript checks and Vite production build.
- `npm.cmd test`: 6 integration tests passed, 0 failed.
- `npm.cmd install`: dependency audit reported 0 vulnerabilities at installation time.
- Built application `/`: HTTP 200 with the Ratchet document.
- `/api/health`: HTTP 200, status `ok`.

## Covered by automated tests

1. Fan complaint with uploaded image and normalized pointer; missing-AI fallback; HoD clarification and student response with another image; approval; manual severity; jurisdiction-restricted technician assignment; acceptance and work; progress updates; replacement requirement; completion; human verification; resolution and closure.
2. Required rejection reason, preserved rejection, and exclusion from the maintenance queue.
3. Unauthenticated requests, cross-student and cross-department privacy, pre-approval and pre-assignment access, private attachments, CSRF, invalid uploaded content, and annotation bounds.
4. Vision integration contract: original and rendered evidence, annotation notes, validated structured recommendation, and no automatic final severity confirmation. Provider responses are isolated test fixtures, not real AI diagnoses.
5. Authenticated server-sent event delivery and reading persisted complaint data through a fresh database connection.
6. Malformed model output and provider HTTP failures leave the complaint available for human review without a fabricated result.

## Not verified here

- Browser rendering, mobile layout, and annotation pointer interaction: the browser tool reported no available browsers. These still need interactive browser acceptance testing.
- Real vision model quality and provider account access: no real API key was supplied.
- Production deployment, load testing, malware scanning, institutional SSO, backup recovery, and an independent security audit.

Development accounts have been seeded in the local data directory. The local development password is `CampusCare@2026!`; change or replace development accounts before deployment. No complaint records were seeded into the application database. Tests use a separate disposable database.

## Access-management update — 17 October 2026

- Production build passed; all 7 integration tests passed.
- Excel import test covers the three portal roles, phone-number login (including a leading zero), hashed storage, update by email, manual edits, disabled login and session revocation, atomic rejection of invalid rows, duplicate email rejection, and department/role restrictions.
- HoD access-management endpoint verified through the running frontend proxy against existing development accounts.
- Dependency audit after the Excel reader's patched UUID override: 0 vulnerabilities reported.
- Existing development accounts and complaint records were preserved through the additive schema migration. No password-change requirement was added.

## Separate portal uploads — 17 October 2026

- Replaced the mixed-role upload with separate Student, HoD and Maintenance Head access pages under HoD/Admin management.
- Each page has an independent file selection, fixed portal role and filtered user list.
- Import role is selected by the endpoint; Role is optional in the workbook, but mismatched roles and existing accounts from other portals are rejected atomically.
- Build passed and all 7 integration tests passed, including separate role imports, role-free sheets, mixed-role rejection and cross-portal email protection.

## Digital Twin update — 18 October 2026

- TypeScript checks and production build passed. The 3D viewer is loaded separately; Vite reports a size warning for its 642 KB minified chunk (about 163 KB gzipped).
- All 8 integration tests passed. Added coverage for authorized upload, Student/HoD/Maintenance shared viewing, department restrictions, private model URLs, replacement persistence, multiple room entries, malformed GLB and external-resource rejection, and loading embedded geometry using the same GLTFLoader as the UI.
- No real room model was provided. Tests use an isolated triangle GLB fixture, not a generated or claimed campus room.
- Browser inventory returned no available browsers; actual WebGL rendering and mouse/touch controls remain unverified visually.
- Dependency installation audit reported 0 vulnerabilities.


## Three-portal consolidation (2026-10-23)

- Exactly three authenticated portals: Complainant (internal STUDENT), HoD, Maintenance Head. Legacy ADMIN/TECHNICIAN logins and sessions denied without deleting users or assignment/history relationships.
- Unified maintenance filters cover all categories, legacy category grouping, combined search/priority/status/technician filtering, and inclusive date boundaries.
- End-to-end workflow uses Maintenance Head to record assigned technician acceptance, start, completion, replacement, verification and closure. Invalid/unassigned technicians and unauthorized roles are rejected.
- Live maintenance severity updates verified through SSE to both Complainant and HoD; both retrieve the updated record.
- Build passed; 13 automated tests passed. AI provider contract and unavailable/error fallbacks remain covered.
- Interactive browser verification could not run: browser automation inventory has no available browsers. Navigation changes were reviewed in source and type-checked; a visual browser check remains unverified.
