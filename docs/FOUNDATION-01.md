# Foundation 01 — compatibility and skeleton

Windows PC-20260104NIFC, 2026-11-27. This slice is an engineering probe, not business functionality.

## Verified locally

- Official Node 26.13.1 Windows x64 archive SHA256 matched the release checksum; project-local extraction and pnpm 10.19.0. Global node remains 22.23.3.
- Native node:sqlite successfully queried SQLite 3.54.1. Drizzle stable 0.45.4 registry exports did not include a direct node:sqlite driver.
- better-sqlite3 13.0.3 failed to build under Node 26 because the Windows host has no usable Python/node-gyp prerequisites. No global tooling was installed.
- Selected local-file libSQL via @libsql/client 0.18.0 and drizzle-orm/libsql 0.45.4 for this slice. Both real in-memory queries and on-disk file opening work; no remote database service. Driver selection remains subject to migration/persistence and Linux evidence.
- Official DCloud vite-ts preset commit f747e3b11c51b3bff6c05e2b54f9a3173a590044 uses uni-app 3.0.0-5030420261029002 and Vite 5.2.8; admin Vite 8.3.4 is independent. Use classic CLI H5, not uni-app x. The uni plugin requires the CJS-compatible workspace config; matched @dcloudio/types 3.4.31.
- pnpm check: lint 0 warnings/errors, all workspace typechecks passed, Vitest 2/2 passed (actual Drizzle query and closed connection failure), API/admin/H5 build succeeded.
- pnpm smoke: launches built Hono and both dev servers; real file DB health returned 200; both pages served HTML and their /api/healthz proxies returned the validated health payload. No browser click or visual verification performed. Child processes are stopped after smoke.

## Known limitations

- H5 build reports no appid (no uni statistics), warnings about annotations in Zod dependencies; admin JS bundle warning about >500 kB. vue-i18n 9 reports deprecation. Investigate supported dependency upgrades and code splitting before production; no warning suppression.
- Linux and clean CI install/check/smoke are not yet established by local Windows evidence. CI matrix added for both platforms.
- No auth, permissions, migrations, business CRUD, deployment, mini-program or app release target verification yet. The dev health pages are intentionally labeled as probes.
- Vite 5 required by current uni-app CLI; security review and production toolchain review remain necessary.
