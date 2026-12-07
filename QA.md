# QA evidence
- Node built-in tests: 9 passed, 0 failed (normal, mandatory checks, FEFO, blocked products, GS1 parsing, stale scan, final-unit concurrency, admin, cancellation and device binding).
- Local HTTP API demo: passed status, check sequence, dispense/retry idempotency, FEFO, unknown barcode, admin modification and refreshed quantity. SQLite transaction path exercised.
- Chromium standalone embedded preview, 1440x900 and 390x844: passed global keyboard scanner emulation, two red checks, confirmation, FEFO block, no horizontal overflow at mobile width, and admin edit. No JavaScript errors in tested scan sequence. Screenshots visually reviewed (desktop and mobile). Browser navigation to loopback was blocked by the environment, so front-end interaction was verified via embedded preview, not full browser-to-API end-to-end.
- Physical barcode scanner, actual medicines and inventory, institutional approval, production HTTPS / wake-lock behaviour, deployment, real-user access control, audit hardening and security penetration tests: NOT RUN. Not ready for clinical use until these are completed and validated.

## Engineering foundation (2026-12-07)
- `npm test`: 33 passed (safety, intake, assets incl. sanitize success path, analytics, HTTP layer with in-memory stores, schema consistency). `npm run test:db` against local PostgreSQL 16: passed.
- Real server (`server.mjs`) against local PostgreSQL 16 in demo mode: health, API scan, and Chromium end-to-end scan → two red checks → dispense (stock 8 → 7) passed with no console errors. About, kiosk, admin, analytics and asset views loaded without errors.
- Found and fixed: product image `onerror=` handler was blocked by the CSP; pg concurrent-query deprecation; sharp high-severity advisory (upgraded to 0.35.6).
- Standalone preview rebuilt from v2.2 sources; all views load in Chromium with no errors.
- Still NOT RUN: physical scanner, Vercel/Neon deployment of these changes, live-mode browser flow behind HTTPS, penetration test.

## V2.3 staff identity (2026-12-07)
- `npm test`: unit, HTTP and schema tests pass (see CI). `npm run test:db` on local PostgreSQL 16: both tests pass, including failed-PIN counts surviving refused requests and a full independent double check persisted.
- Upgrade path: a version 1 database (existing demo scope and audit rows) started on this release gained the two tables and the demo staff and departments, and kept its data.
- Chromium against the real server and database: sign-in via scanned badge, wrong-PIN message, LASA flow refusing the operator as their own verifier and refusing a non-authorised technician, pharmacist verification, department required, receipt shows department, operator and verifier; last department preselected; FEFO block; sign-out; admin adds staff and a department; audit shows who and where.
- Standalone preview: the same flow plus lockout after 5 wrong PINs, desktop and 390 px mobile, no page errors, no horizontal overflow.
- NOT RUN: physical badge scanner, Neon/Vercel deployment of this release, live mode behind HTTPS.

## V2.4 sound and station states (2026-12-07)
- `npm test`: 7 sound tests (event-to-cue mapping, distinct tones, Arabic voice with English fallback, modes remembered, a new event drops speech not yet started, no audio APIs) plus all earlier tests pass.
- Chromium, standalone preview at 1440 px and 390 px with speech and audio stubbed to record calls: sign-in greeting; normal scan speaks the medicine name after one note; LASA/high-alert scan plays the four-note caution and speaks the name, risk and double-check request; verify-needed, verified, missing department, dispensed and FEFO stop each produced exactly one tone and one phrase; the toggle cycles all → tones only (no speech) → silent (nothing) → all. Status strip and stage state matched each step (ok / attention / stop / success). No page errors, no horizontal overflow at 390 px; the mobile header no longer covers the hospital logo.
- NOT RUN: real speakers and the voices installed on the station devices (the browser test records calls, it does not listen), physical scanner.

## V2.5 inventory operations (2026-12-07)
- `npm test`: 6 new inventory tests (admin-only actions; recall across the lot, refusal of a dispense already in progress, logged refused scan, batch form cannot start or undo a recall, lift returns to held; stocktake reason, counter name, duplicate and negative lines, refusal when stock moved during the count with nothing applied; reorder levels and receipt note; period report by department, staff and medicine, Riyadh day boundaries) plus all earlier tests pass.
- `npm run test:db` on local PostgreSQL 16: 3 passed, including recall, stocktake and reorder levels persisting, and a report that still sees events older than the latest 100.
- Upgrade path: the development database at schema version 2 (7 batches, 33 audit rows) started on this release gained the reorder-level table and demo levels and kept its data.
- Chromium against the real server and database, and the standalone preview (1440 px; operations page also at 390 px): admin low-stock line; stocktake with scan-to-row, reason required, saved adjustment; reorder level change; recall with reference; kiosk refuses the recalled batch and speaks the reason; dispense below the level shows and speaks the low-stock note; report totals update; CSV downloads with BOM and Arabic headers. No page errors (one expected 409 for the refused scan); no horizontal page overflow at 390 px.
- NOT RUN: physical scanner during a count, printing on paper, very large periods near the 20,000-event limit.

## V2.6 personal admin sign-in (2026-12-07)
- `npm test`: 62 passed. New engine tests: sign-in by badge (non-administrator and wrong PIN refused, kiosk cannot call it), session bound to its client, idle and absolute expiry, sign-out, records stamped with the administrator; losing admin rights ends the session; last administrator protected; shared key sets up the first administrator, then requires a reason, is limited to an hour and stamps records as emergency.
- HTTP tests: live mode badge sign-in, a session ID without its signature is refused, sign-out ends the session on the server, emergency key sign-in; demo mode admin needs the demo badge, the shared key is refused, a session works only with its visitor identity, devices cannot call the engine sign-in actions. Found and fixed: setting the admin cookie dropped the demo identity cookie on the same response.
- `npm run test:db`: 3 passed with real sign-in sessions stored in PostgreSQL. The development database's demo pharmacist was upgraded to administrator on start; its data kept.
- Chromium, real server and standalone preview: sign-in form, non-administrator and wrong-PIN messages, demo administrator button, name bar on the inventory and operations pages, department change recorded as `admin:DEMO-PHARM` / "صيدلي تجريبي", sign-out back to the form, scan station unaffected, no horizontal overflow at 390 px.
- NOT RUN: live mode in a browser behind HTTPS, institutional identity (SSO/MFA).


## V3.0 — production only (demo removed), Vercel + Neon

- `npm test`: 63 passed. Config refuses to run without `DATABASE_URL`, both secrets (strong, different), an exact https origin (http://localhost only off Vercel) and a valid location, and names settings, never values. Setup page answers 503 for pages and API. Stations: an unregistered device is refused; an administrator registers it; dispense from it works; another station cannot finish its dispense; revoking stops it at once and ends its sign-ins; a forged station cookie is refused. Empty system: the shared key sets up the first administrator, then is for emergencies only. HSTS on every response. A limiter shared between two server instances counts attempts together.
- `npm run test:db`: 4 passed, including a new scope starting empty, stations seen and revoked across two store instances, and the database attempt counter (shared, per action, window reset).
- Found and fixed: on a brand-new database the first sign-in attempt failed (503) because the attempt counter ran before the tables were created. Found by the browser run; the counter now creates the schema first, with a test.
- Chromium, real server, empty PostgreSQL database, live settings (origin http://localhost): unregistered screen → shared-key setup → staff, department, batch added → this browser registered as "الطوارئ ١" (cookie Secure, HttpOnly, SameSite=Strict) → nurse signed in and dispensed → pharmacist signed in with own badge and revoked the station → device refused at once. No console errors; no horizontal overflow at 390 px.
- NOT RUN: a real Vercel production deployment with the new settings (the user sets the secrets), physical scanner acceptance testing, institutional approval.

## V3.1 — open stations (no staff sign-in)

- `npm test`: 65 passed. A registered station is open by default: it scans, checks and dispenses with no staff sign-in; the receipt and every audit record carry the station name; the operator is empty. Another station still cannot finish its dispense (SESSION). High Alert / LASA step 2 still refuses without a second person's badge and PIN, and records the verifier. A station enrolled with "require sign-in" refuses a scan with no operator (OPERATOR) and records both the member of staff and the station. Reports and CSV name "محطة <name>" where no staff member dispensed.
- `npm run test:db`: 4 passed; the sign-in setting persists and is seen by another store instance.
- Chromium, real server, empty PostgreSQL database: register the station (sign-in box unchecked by default) → scan and dispense at once with no sign-in → receipt shows the station → reload: still ready → list shows "جاهزة دائماً" → revoke stops it. No console errors.
- NOT RUN: the production deployment of this version, physical scanners.
