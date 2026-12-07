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

