# Ratchet security audit

Date: 2026-12-08. Scope: `server/`, `src/`, `ml/app.py`, `package.json`, `.env` settings (secret values were not read). Method: reading the source, `npm audit`, automated tests, and a live check of response headers and static-file paths against a throwaway copy of the app. No real data was touched.

## Findings

| # | Vulnerability | Severity | File | Explanation / exploit scenario | Fix | Status |
|---|---|---|---|---|---|---|
| 1 | An ordinary HoD can take over the main HoD account (OWASP A01, API5) | High | `server/access.ts` (`canManage`) | An HoD in the same department as the main HoD could reset its password or disable it through the Access page, then sign in as the main HoD, who can manage every account. | `canManage` refuses any target with `is_admin` unless the actor is the main HoD. | **Fixed** (test: `tests/security.test.ts`) |
| 2 | ML `/retrain` and `/feedback` open to cross-site requests (A01, A08) | Medium | `ml/app.py` (`_admin`) | With no `ML_ADMIN_TOKEN`, any web page open in the user's browser can POST to `127.0.0.1:8001`. This can retrain the model or add poisoned corrections. | Without a token, requests carrying an `Origin` header are refused. Scripts and curl still work. | **Fixed** (ML check added) |
| 3 | Account guessing from many IPs (A07, API4) | Medium | `server/app.ts` (login) | The only limit was per IP (30 failures / 15 min). Passwords can be 4 characters, so one account could be attacked from many IPs. | A second limiter per account name: 10 failures / 15 min, successes not counted. | **Fixed** (test) |
| 4 | Vulnerable dependencies: multer DoS, body-parser | High | `package.json` | Published denial-of-service advisories in the upload and body parsers. | `npm audit fix`: multer 2.5.0, body-parser 2.4.0. | **Fixed** (`npm audit` 9 -> 6 findings) |
| 5 | Username enumeration by timing (A07) | Low | `server/app.ts` (login) | A wrong username was rejected faster than a wrong password. | A dummy password check runs for unknown usernames. | **Fixed** (response bodies match, test; timing not benchmarked) |
| 6 | Parser error text returned to the client (A05) | Low | `server/app.ts` (error handler) | A malformed JSON body returned the parser's internal message. | Returns "The request contained invalid data." | **Fixed** (verified live before the change; the generic message was not re-checked live) |
| 7 | Weak password policy (A07) | Medium | `server/access.ts` (`passwordRule`, `save`) | Minimum 4 characters. Accounts made from the Access page get the person's phone number as their password. | Not changed: it would break the existing accounts sheets. Recommend a minimum of 8 and a one-time password the user must change. | **Vulnerable (needs a decision)**. Partly reduced by fix 3. |
| 8 | exceljs -> unzipper zip-slip advisory (A06) | Low here | `server/access.ts` | The advisory needs files extracted to disk. exceljs only reads the workbook from memory, upload is HoD-only and capped at 5 MB. | The suggested fix downgrades exceljs to 1.7.0, so it was not applied. | **Accepted risk** (4 moderate, 2 high remain in `npm audit`) |
| 9 | Cookies not `secure` outside production, no HTTPS in the app (A02, A05) | Medium for deployment | `server/auth.ts` | Over plain HTTP, a session cookie can be sniffed on the network. | Run behind HTTPS and set `NODE_ENV=production`. | **Needs verification when deployed** |
| 10 | Students in a department see each other's cube titles (A01) | Low | `server/twins.ts` (`complaint-spots`) | The code lets any student see the title/status of every complaint with a marked spot in their department. It looks intended. | Not changed. | **Needs your decision** |
| 11 | Login lock can be used to lock someone out (A04) | Low | `server/app.ts` | An attacker who knows a username can fail 10 times to block it for 15 minutes. | Accepted trade-off for fix 3. | **Accepted risk** |
| 12 | Old Gemini API key still stored in `.env` (commented out) (A02) | Low | `.env` | A key left on disk can leak if the file is shared. | Rotate the key. | **Needs your action** |

## Checked and found fine
- SQL injection: every query is parameterised; no string-built SQL from user input.
- Passwords: scrypt with a random salt and a constant-time compare. Session tokens: 256-bit random, stored hashed, new token on every login (no fixation), 8-hour expiry, deleted on logout, on password reset and when an account is disabled.
- CSRF: `sameSite=strict` cookie plus an `X-CSRF-Token` required on every state-changing request.
- Authorization: checked on the server for every route (complainant / HoD / Maintenance Head, own-department checks, `canAccess` on complaints, files and notifications). Complainants cannot read staff-only notes or instructions.
- Workflow: status changes are limited to allowed previous states, and only the owner can answer or give feedback on a complaint.
- Uploads: file contents checked (magic bytes), decoded with sharp and a 40-megapixel limit, 8 MB / 6 files, server-generated file names (no path traversal), PDFs served as attachments, `nosniff`. GLB models validated, 50 MB limit.
- Front end: no `dangerouslySetInnerHTML`, `eval` or source maps; `localStorage` holds only "last seen" timestamps; external links use `rel="noreferrer"`.
- Live headers (checked): CSP (`script-src 'self'`, `frame-ancestors 'self'`, `object-src 'none'`), HSTS, `nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store` on the API, no `X-Powered-By`, cookie `HttpOnly; SameSite=Strict`, no CORS headers, 413 on oversized JSON, `/.env`, `/data/campus.sqlite`, `/server/app.ts` and path-traversal variants return only the front-end page, never real files. (`style-src` allows `'unsafe-inline'`, which the React inline styles need.)
- Secrets: none hard-coded in the code; `.env` and `data/` are git-ignored.
- Database / Firebase: this project uses a local SQLite file, not Firebase. There are no client-side database rules to audit; all access goes through the server.
- SSRF: the AI and ML service addresses come only from environment variables, never from user input.

## Not covered
- No penetration test against a deployed server, no dependency review of the Python packages in `ml/.venv`, and no load or race-condition testing.
- Timing differences in login were not measured, only made equal by construction.

## Files modified
`server/app.ts`, `server/access.ts`, `ml/app.py`, `ml/test_service.py`, `tests/accounts-and-portals.test.ts` (one test now uses a different username each time), `package.json` / `package-lock.json` (multer, body-parser), new `tests/security.test.ts`, new `SECURITY_AUDIT.md`.

## Test results
- `npm test`: 78 of 78 pass (73 earlier + 5 new security tests).
- `tsc --noEmit`: no errors.
- ML service checks: all pass, including the new cross-site check.
- `npm audit`: 6 findings left (the exceljs chain, see #8).

## Final status
No known Critical issues. The High findings (#1, #4) are fixed and tested. Before a real deployment: serve over HTTPS with `NODE_ENV=production` (#9), decide on the password policy (#7), and rotate the old API key (#12).
