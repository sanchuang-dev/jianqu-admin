# Foundation research — draft 01

Date: 2026-11-27

This is an original synthesis of general software engineering patterns, not an import of any existing application. Recommendations remain hypotheses until the starter's own implementation is exercised. No employer source, proprietary business rules, internal operational configuration, or credentials belong in this repository.

## Research baseline (historical; PROJECT.md owns current decisions)

- pnpm workspace, strict TypeScript, one lockfile; prefer one modular service over microservices for small applications.
- Independent browser applications with a shared runtime-validated API contract and one data owner.
- React/Vite and Ant Design for an operations console. The business frontend selection is now confirmed in [PROJECT.md](PROJECT.md#technical-baseline); compatibility remains to be verified.
- Hono on Node, Drizzle with SQLite as the first persistence candidate. PostgreSQL is a future alternative, not a simultaneous mandatory implementation.
- Use a small composed application as the reference before building a generator. Generated projects must not require the generator at runtime.

## Design invariants to test

1. Route-derived navigation: the browser URL decides the active page; tabs are a convenience, not a second router. Restore preferences safely and clear identity-specific state on logout.
2. Controlled list primitives: pages own filter, sorting, pagination and remote data; the view emits intentions. Distinguish loading, empty, error and retry. Build table and card layouts from the same results. Avoid a universal CRUD DSL.
3. Server-state ownership: a single fetching/cache strategy; UI preferences and form drafts remain separate. Evaluate TanStack Query; add a global store only when needed.
4. Shared schema: validate at runtime and derive types. A public API contract must not expose database or provider internals. Evaluate an OpenAPI generation path and test that documents match actual routes.
5. Security boundary: server-enforced authentication and authorization, explicit error semantics, same-origin browser access where practical, CSRF protection for cookie sessions, no default admin password. Establish secure session lifecycle and negative tests before optional provider adapters.
6. Local development: one documented command, explicit ports and conflict detection, separate local data/configuration, cross-platform process launch and cleanup. No inheritance of production credentials into local child processes.
7. Persistence: migration checks, foreign keys, appropriate concurrency controls, backup/restore drills and durable storage outside release artifacts. Application rollback must not silently discard newer writes. Do not normalize historical data-integrity exceptions into a greenfield template.
8. Runtime: one build artifact with a recorded revision, real backend health/readiness, graceful shutdown, unprivileged process, separate persistent data. Compare a single-origin container serving compiled assets against a split static/proxy topology; do not implement every deployment target at once.
9. Quality: lint/typecheck/build, targeted component tests, real API/database integration tests, a small browser smoke test. Protect identity, isolation, migration and persistence with failure-path tests. No fake success in generated production paths.

## Milestone proposal

Start with a generic records application, not a real company's domain.

- A minimal operations console: sign-in, navigation, list, detail/edit, loading/error/empty states.
- Real API: create/read/update/delete with input validation, stable errors, permission checks, persistent records and migration.
- Initial administrator bootstrap without a shipped password.
- Local run on Windows; independent clean install; persistent data across restart; at least one genuine unauthorized request test.
- Portable build and container smoke test; document any unverified platform assumptions.

Follow the confirmed business frontend decision in PROJECT.md. Add external identities, storage providers, audit features and additional deployment profiles after the first slice is proven. Defer payments, CRM, business workflows, mandatory tenancy, workflow engines, dynamic plugins and low-code builders.

## Research questions (see PROJECT.md for current decisions)

- Node 26 is confirmed in PROJECT.md; SQLite driver compatibility and native build requirements on Windows and Linux remain to be verified.
- Exact session and permission design; default authentication is part of the current foundation scope in PROJECT.md.
- API schema tooling, query caching and test runner convergence.
- One-origin versus two-origin initial deployment.
- Template/generator design, licensing and branding.

Research is not a release or acceptance result. No dependencies, generated application, runtime, browser or deployment tests have been executed as part of this note.
