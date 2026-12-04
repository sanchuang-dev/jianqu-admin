# Foundation 02 — service baseline

2026-11-27, Windows PC-20260104NIFC. Parent: foundation 01 (8a1c2fd).

## Implemented

- Local single-connection libSQL and Drizzle schema with versioned SQL migration; foreign key checks, WAL, busy timeout. Migrations run on startup or explicitly with pnpm db:migrate. Migration SQL and Drizzle journal are maintained together; automatic schema snapshot generation is not implemented yet. Run only one migration/bootstrapping process against a DB at a time.
- Validated server config. Production requires an absolute DATABASE_PATH and explicit HTTPS TRUSTED_ORIGINS; local listener is loopback only. Default local DB is .data/starter.sqlite.
- First administrator bootstrap: pnpm admin:bootstrap in an interactive terminal; masked password entry and confirmation, minimum 12 characters. Atomic insert only if there are no accounts. No default credential or public bootstrap endpoint.
- Versioned scrypt password hash (N=32768, r=8, p=3), random salt, dummy hash for unknown accounts, constant-time key comparison. Persistent fixed-window throttling: 8 attempts per username and 100 globally per 15 minutes, including successful attempts. This is a conservative initial single-instance policy; distributed/IP-aware limits and lockout recovery need separate design.
- Random opaque session token; only SHA-256 digest stored. HttpOnly, host-only, SameSite=Lax cookie, Secure in production; 24-hour default TTL. New login rotates the presented old session. Logout invalidates DB session. CSRF token derived separately from session token, exact trusted Origin and header required for writes; no CORS relaxation. Browser cookie sessions are not a universal app/mini-program mechanism.
- Two roles: admin can read/write records; viewer reads only. Viewer provisioning and account administration UI/API are not yet delivered. Server enforces roles.
- Zod contracts for health, errors, login/session, records and pagination; request ID response header/body, sanitized error log, 16 KiB body limit. No secret/request body logging.
- Generic records with real CRUD and pagination. No employer business data or code.

## API routes

All paths are relative to Hono. Frontends access them via /api in development.

| Method | Path | Access |
| --- | --- | --- |
| GET | /healthz | Public |
| POST | /auth/login | Trusted Origin, credentials |
| GET | /auth/session | Valid session |
| POST | /auth/logout | Session, trusted Origin, CSRF |
| GET | /records | Session; page/pageSize query |
| GET | /records/:id | Session |
| POST | /records | Admin, Origin, CSRF |
| PUT | /records/:id | Admin, Origin, CSRF |
| DELETE | /records/:id | Admin, Origin, CSRF |

Login accepts username/password and returns user and csrfToken alongside the session cookie. Writes send x-csrf-token; JSON bodies require application/json. Errors have error.code, error.message, error.requestId. See packages/contracts for schemas.

## Verified on Windows

- Frozen offline install, lint (0 errors/warnings), all workspace typechecks, 10 Vitest tests in 2 files, all three builds.
- Real file DB: migration reapply, foreign key rejection, concurrent first-admin creation, no cleartext password/session token, authentication and authorization failures, CSRF/Origin, input validation, CRUD, session rotation/expiry/revocation, persistent throttling, concurrent login/write, reopen persistence.
- HTTP smoke via both dev proxies, actual Hono service, generated test-only administrator, login, CSRF failure, record creation, API process termination/restart, persisted record/session retrieval and logout revocation. Temporary database and generated password, no development or production data. Smoke process exited 0.
- Native libSQL client.close() left DB files locked in Windows tests even with retry. Do not assume live-process file replacement works. Test wrapper now launches Vitest as a separate process and removes only its isolated temp DB directory after exit; cleanup succeeded. Single connection avoids uninitialized connection-local PRAGMAs; session replacement uses atomic batch rather than a long-held transaction.
- No change to system-wide Node or other projects.

## Remaining verification and scope

- OpenAPI generation/integration, admin account provisioning/recovery, richer role/permission model, audit event history, backup/restore and deployment are not implemented. Admin/H5 pages still engineering probes. Interactive masked CLI entry not independently exercised in a real TTY; bootstrap function and actual isolated DB provisioning were tested.
- Linux CI and production Secure cookie/browser behavior remain unverified. Local libSQL file-handle lifecycle and backup/restore require further verification before deployment. Previous frontend dependency/deprecation and bundle warnings remain.
- Windows local runtime was tested, not production readiness. Foundation 01/02 are stacked branches until remote review succeeds.
