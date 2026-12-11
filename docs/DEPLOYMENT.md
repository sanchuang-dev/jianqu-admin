# Deployment guide — Docker-first

For this application, [BCM release contract](JIANQU-RELEASE.md) is the authoritative environment and publishing policy. This inherited guide remains technical reference.

Status: guidance, not an implemented deployment subsystem. Applies to applications generated from this Starter. The owning application must implement and verify its actual deployment before going online. No Dockerfiles, Compose stack or release automation are shipped by this guide. The implemented SQLite maintenance CLI is documented in [database maintenance](DATABASE-MAINTENANCE.md).

## 1. Recommended topology

- Keep local development native: pnpm dev, HMR and the isolated development database.
- Prefer Docker Compose for the deployed application. Build in CI on the target Linux architecture, not on a small production host.
- Package Admin and optional H5 as static assets served by an application gateway (Caddy or Nginx); package Hono API as a separate Node container. A dedicated host may terminate TLS in its application gateway. A shared host should normally reuse its existing ingress, forwarding to a loopback-bound gateway port.
- Use distinct Admin and H5 HTTPS origins when H5 is enabled. Each origin serves its own frontend and proxies /api/* to the same private Hono API, stripping /api exactly once. Preserve deep-link refresh behavior and return real API failures rather than the SPA index for API paths.
- An Admin-only project needs only the Admin site, its proxy and API. Do not build H5, configure an unused site or allocate an unnecessary public origin.
- Only ingress should be publicly reachable. The API listens on the container network; no public API port or cross-origin API access is required. Run the API as a non-root user with access to its own data directory. Use one API writer for each SQLite database.

The gateway and API artifacts belong to one release identity. An existing host gateway may also serve the versioned static artifacts directly when this is simpler and already supported by operations. Do not install a second competing public ingress or modify unrelated sites.

## 2. Build and package

Use the versions pinned by .nvmrc, package.json and pnpm-lock.yaml. Install with pnpm install --frozen-lockfile, run pnpm check in CI and run the appropriate smoke and browser acceptance checks before release. Build for the actual deployment CPU architecture and Linux runtime; do not copy Windows/macOS node_modules into a Linux image.

Include the built API, its production dependency graph (including built workspace contracts), API package metadata, SQL migrations and dev-ports.json at the locations required by the compiled code. In the current layout, apps/api/dist/config.js reads ../../../dev-ports.json and ../package.json; apps/api/dist/db/client.js reads ../../db/migrations/. Verify these paths in the packaged image rather than assuming a standalone dist directory is sufficient.

Use versioned images identified by source SHA and preferably resolved image digests. Record the same release identity for both frontend artifacts and API. Exclude .git, .tools, .data, node_modules, real environment files and local build artifacts from the Docker build context unless a narrowly scoped build step explicitly requires an artifact. Build from the reviewed source; do not embed secrets. No host-specific build or credential is inherited from Starter.

## 3. Runtime configuration

The actual API config is in apps/api/src/config.ts. For both a public test environment and production, use NODE_ENV=production. Illustrative environment values (not an actual .env file):

| Variable | Example / rule |
| --- | --- |
| NODE_ENV | production |
| HOST | 0.0.0.0 inside the private API container |
| PORT | 8080, chosen internal container port |
| DATABASE_PATH | /data/app.sqlite, absolute and persistent |
| TRUSTED_ORIGINS | https://admin.example.com,https://app.example.com; omit H5 if absent |
| BUILD_ID | Exact release source SHA |
| SESSION_TTL_HOURS | Optional, 1–168; defaults to 24 |
| APP_OPS_BUILD_TOOLS_DIR / APP_OPS_JAVA_PATH | Absolute paths to official Android SDK Build Tools 35.0.0 (aapt2, lib/apksigner.jar) and Java 17+ executable. Install from official SDK before enabling APK uploads; missing tools return 503, never fall back to self-written verification. Configure separately for each environment. |
| APP_OPS_STORAGE_DIR | Optional absolute persistent directory for controlled APK assets; defaults to app-ops beside DATABASE_PATH. Keep outside webroots and on the database volume. |
| APP_OPS_LAUNCHER_SIGNER_SHA256 | Optional lowercase signing-certificate SHA-256 for the environment Launcher APK. When absent, Launcher upload/approval is refused; TEST and PROD must not share a value or package. |

Production refuses development seed account IDs and requires HTTPS trusted origins and an absolute database path. Do not run db:seed or ship a developer database to public environments. Provision the first administrator interactively using the existing bootstrap CLI, with the same production config and volume as the API. If the image contains compiled CLI output, its existing entry is node dist/cli.js bootstrap-admin (run from the API directory). Test the packaged entry and terminal behavior before use.

Keep environment files and credentials outside the image, repository and public static roots. Do not disable Secure cookies or relax Origin/CSRF checks for deployment convenience. Do not assume a single sign-on session across independent origins.

## 4. Environment isolation and delivery

Recommended project-level flow: feat/* -> dev -> test -> prod. Document any project-specific exception. Integration branches run checks; reviewed promotion triggers release to the corresponding environment once the project has explicitly configured its delivery permissions. Do not configure an automatic production deployment solely because a project has been initialized.

Example host layout, adjusted to the target environment:

```text
/srv/apps/<app-id>/
  test/
    compose.yaml
    .env
    data/
    backups/
    release.json
  prod/
    compose.yaml
    .env
    data/
    backups/
    release.json
```

Use different Compose project names, host ports, directories, databases and credentials. Keep data and configuration independent of image replacement and release cleanup. Do not run multiple API replicas against one SQLite volume or copy test data into production. Never delete volumes as a routine upgrade step.

CI should publish immutable artifacts to an authorized registry or transfer verified archives. The server pulls or imports and activates those artifacts, rather than installing application build dependencies. Serialize releases per environment; reject stale release jobs. Restrict deployment credentials and verify the SSH host identity where SSH is used. Record actual active artifact digests and source SHA, not merely the SHA requested by a workflow.

## 5. SQLite upgrade and recovery

SQLite is the default database; its WAL files belong with the database in the same persistent directory.

- Controlled APK assets in APP_OPS_STORAGE_DIR are not SQLite rows. Keep them on the same persistent volume and include the directory in environment backups. The API re-verifies each stored APK's size, SHA-256, package, version and signer before approval, but no automatic asset backup/restore CLI is implemented yet; restoring only the database leaves approved versions without their files.
- Before a schema-changing release, inspect migration history, ensure adequate disk space, make an online consistent backup (SQLite Online Backup API or a verified equivalent), and check its integrity. Do not copy only the main database file while writes are active.
- Rehearse the candidate migrations against an isolated backup copy, with production-equivalent configuration and no external business side effects. Verify integrity, foreign keys and representative application queries. A failure must leave the running release unchanged.
- Prevent concurrent deployments. Stop the old writer before applying real migrations; make a final consistent recovery point after quiescing writes. The current API applies migrations at startup, so starting a new container against the production volume is a write operation, not a read-only preflight.
- Activate the new artifacts and validate service readiness. Preserve the previous compatible application artifacts.
- If no incompatible schema change has occurred, a verified compatible application rollback is possible. If migration or subsequent writes make rollback safety uncertain, stop automated activation and retain the database, logs and backups for operator review. Never silently restore an old snapshot over newly committed business data.
- Establish backup frequency, retention, off-host protection and a tested restore procedure according to the actual application's data sensitivity, recovery point and recovery time objectives. Keep backups private; verify restore into an isolated directory before any authorized replacement of live data.

Starter ships migrations, health checks, bootstrap and a verified local SQLite backup/restore CLI. Use [database maintenance](DATABASE-MAINTENANCE.md) for its command contract and offline recovery safeguards. Scheduling, off-host storage, deployment execution and recovery acceptance on the actual host remain the owning project responsibility.

## 6. Release acceptance

Before calling an environment deployed, record:

- Actual running source SHA / image digests and build metadata. Current API diagnostics expose BUILD_ID and API package version; frontend build identity and build timestamp are not yet a common Starter capability.
- HTTPS on each enabled frontend origin, correct static assets and route refresh, and real /api/healthz responses. Internal GET /healthz must probe the actual database.
- Real administrator login/session/logout and a protected endpoint's unauthorized response; verify rejected untrusted Origin and invalid CSRF. Use isolated test data and authorized non-destructive production probes.
- Persistence across container recreation, migration and backup integrity, verified recovery procedure, and no development seed accounts.
- Evidence of successful activation or a documented failure and rollback outcome; uploading a release or passing CI alone is not deployment success.

## 7. Scope

Implement deployment assets in the generated application's own deploy/ directory or existing approved infrastructure repository when there is a real hosting target. Keep host-specific configuration and release authority with its owner. Do not generate speculative deploy commands, placeholder workflows or a universal deployment platform in Starter.

The general principles above are informed by prior experience with CI-built artifacts, isolated ingress, persistent SQLite, migration rehearsal and safe rollback. This guide is independently authored; it contains no employer-specific deployment code, endpoints, credentials or server paths.
