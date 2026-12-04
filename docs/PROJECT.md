# Inherited Starter foundation contract

This is inherited engineering background, not BCM product or release policy. [BCM architecture](JIANQU-ARCHITECTURE.md) and [BCM release contract](JIANQU-RELEASE.md) own current application-specific decisions; code and verified runtime own implementation facts.

Decision date: 2026-11-27
Status: V1 private foundation candidate. Windows reference skeleton, persistent API, admin UI, H5 styling baseline, SQLite backup/restore and operation audit (API and Admin) implemented and locally verified; H5 business integration, OpenAPI and Linux CI verification remain pending. Deployment is documented guidance; actual deployment implementation belongs to each application. The private initialization CLI is implemented and verified on Windows; macOS/Linux and release/container acceptance remain open.

## Product purpose

An Agent-native rapid application production system for independently owned, runnable, maintainable full-stack business applications.

Agent-native means discoverable capabilities, explicit module boundaries, a concise engineering contract, executable commands, and reproducible acceptance evidence. It does not mean embedding an AI agent, model gateway, orchestration engine or mandatory proprietary runtime in generated applications.

Build and verify a reference application first. Extract its generator only after the foundation works. Generated applications must remain independently maintainable and deployable.

## Technical baseline

Confirmed direction:
- Node.js 26 for development, CI and production. Pin a verified patch release.
- Business frontend: classic uni-app + Vue 3 + TypeScript + Tailwind CSS 4 with CLI/Vite; H5 first. weapp-tailwindcss owns CSS generation; do not register a second Tailwind compiler. WeChat mini-program and native app are later release profiles, not promised compatibility.
- Administration console remains React + Vite + Ant Design; no parallel default React H5 template.

Working foundation selections (subject to compatibility tests, not proof of implementation):
- pnpm workspace, single lockfile, strict TypeScript; React Router for admin, uni-app navigation for business frontend.
- Hono, Drizzle ORM, SQLite first; PostgreSQL later if justified.
- Zod-derived shared contracts and OpenAPI; select integration tooling after a spike.
- TanStack Query for React server state; do not duplicate it in global UI state.
- Oxlint, Vitest, targeted Playwright browser acceptance.
- Docker Compose preferred for application delivery; reuse the existing host ingress when appropriate. See [deployment guide](DEPLOYMENT.md). Starter ships guidance, not a deployment subsystem.

No HBuilderX or uniCloud requirement for H5 CLI builds. Keep platform-specific authentication, networking, storage, navigation and host APIs behind appropriate boundaries. H5 cookies and web OAuth are not universal cross-platform identity mechanisms.

## Repository shape

- apps/admin: operations console.
- apps/web: optional uni-app business frontend (omitted in this application).
- apps/api: modular monolith and sole database owner.
- packages/contracts: shared runtime-validated API contracts and types, not UI or database internals.
- packages/api-client: shared business API client, response validation and transport boundary; see [communication contract](COMMUNICATION-CONTRACT.md).
- scripts: local setup, development and maintenance.
- deploy: application-specific deployment assets, created only when required.
- docs: project contracts and engineering documentation.
- .github: CI/CD when needed.
- AGENTS.md, README.md and design.md: agent entry, human entry and visual contract respectively.

Create directories only when they have a real purpose. No Nx/Turborepo or empty domain scaffolding.

## Foundation scope

The default application should ultimately contain:
- Identity: accounts, sign-in/session lifecycle, server-enforced roles and permissions, secure first-admin bootstrap without a shipped password.
- Admin: theme tokens, AppShell, controlled DataPanel, form conventions, system settings, component acceptance examples. URL owns navigation; pages own query state.
- API: validated configuration, database migrations, structured errors/logs, health/readiness, API documentation and graceful shutdown.
- Business frontend: mobile layout, design tokens, request and identity handling, platform adapters.
- Delivery: isolated local configuration/data, port conflict checks, predictable process cleanup, quality checks, deployment guidance and a local SQLite maintenance CLI; application-specific container builds and tested backup/restore procedures before public release.

Optional modules: external identity, WeChat login/payment, SMS, object storage, organization management, tenancy, scheduled jobs, messaging and other business integrations. Add only when justified; do not implement domain-specific CRM, payment flows or universal business DSL in the core.

## Local development ports

Use the dedicated 26400 series: API 26400, admin 26401. dev-ports.json is the implementation source for defaults, proxies, trusted local origins and smoke tests. Do not use generic Vite or Cloudflare default ports; fail fast on conflicts. Bind to loopback by default.

## Standard command contract

Implement these commands as the corresponding capability lands, rather than shipping empty or falsely successful stubs:
- pnpm run setup: safe local setup.
- pnpm dev: start the complete local application.
- pnpm db:migrate: apply database migrations.
- pnpm db:seed: explicitly seed development data only. Provide predictable super-administrator and operator fixture accounts, enough sample data to exercise pagination, and documented human login/verification steps. Never overwrite existing credentials or data; refuse production and arbitrary database paths.
- pnpm db:backup / pnpm db:restore: consistent SQLite backup and explicitly confirmed offline restore; see [database maintenance](DATABASE-MAINTENANCE.md).
- pnpm test: automated tests.
- pnpm check: lint, types, tests and build checks.
- pnpm build: build deployable applications.

## Construction sequence and acceptance

1. Compatibility and engineering skeleton: prove Node 26 with pnpm, uni-app CLI/Vite, Hono, Drizzle and candidate SQLite drivers on Windows and Linux. Test shared Zod import/validation, H5 CLI build and real API request; pin compatible dependencies.
2. Service foundation: real API, schema/migrations, persisted generic records, authentication and authorization, stable errors, health and audit-safe logs.
3. Admin foundation: secure sign-in, navigation, data panel and real CRUD with loading/error/empty states.
4. Business frontend: integrate uni-app H5 with the same API and contract; prove the real user-facing slice. Verify additional target builds separately before promising support.
5. Delivery and generation: build and smoke-test the reference application, prove clean install and persistent records across restarts, then extract a generator that creates independently runnable projects.

Reference application acceptance includes a reproducible Windows path, tested unauthorized and invalid requests, a real API/database test, a browser smoke test and documented deployment guidance. Container smoke tests and backup/restore acceptance are required for actual application deployment, not for generating a development project. No CI, mock or build result may be substituted for actual product behavior. Generated application acceptance additionally requires a documented generation command and clean install/run of its output.

## Open implementation decisions

- The current pinned Node/pnpm versions, libSQL/Drizzle storage, cookie sessions, two roles, brand generation and optional H5 CLI are implemented; the actual files remain the technical source of truth.
- Still open: broader platform compatibility and clean-machine verification; OpenAPI integration and H5 business identity/feedback when justified. Operation audit is implemented for the reference business writes and administration UI. See [API documentation](API-DOCUMENTATION.md), [audit](AUDIT.md) and [H5 foundation](H5-FOUNDATION.md).
- Project-specific deployment and recovery, CI coverage of development integration and both generator profiles, controlled foundation upgrades and licensing before public distribution. See [deployment](DEPLOYMENT.md) and [maintenance](MAINTENANCE.md).

No global workstation runtime switch without separate need and consideration of other projects. Do not commit private business data or secrets to this application. This contract defines the intended foundation; implementation status is documented in README.md and verification notes. Production readiness has not been established.
