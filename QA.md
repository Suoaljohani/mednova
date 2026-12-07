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

