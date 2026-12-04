# Foundation 03 — administration foundation

2026-11-27, Windows PC-20260104NIFC. Parent: foundation 02 (21df020).

## Implemented

- Ant Design 6.6.8 is the UI base. ConfigProvider tokens, locale, standard button spacing and responsive gutters. See design.md.
- React Router 8.5.3 owns navigation and URL pagination. Protected deep links are preserved through login; no parallel route state.
- TanStack Query 5.108.4 owns session, API data, fetch cancellation and mutation invalidation. Account-keyed queries are cleared on logout/account change. Session token remains in HttpOnly cookie; CSRF stays in memory. No Zustand or localStorage token store.
- AppShell uses Layout, Menu, Drawer, Header and account Dropdown. Workbench displays real identity and actual service health. No fabricated KPI cards.
- DataPanel is a thin controlled Table composition, with toolbar, loading, empty, error and retry. Page owns remote pagination, columns and domain-specific actions. No generic form/config DSL, no custom table/pager.
- Native Form, Modal and Popconfirm implement records create/edit/delete. The viewer can read and inspect, not write; backend still enforces permissions. Mutations refresh actual API results, not optimistic fake state.
- Shared runtime contract parsing, consistent API error messages and request identifiers; login error, session expiry and service failures handled.
- Playwright uses isolated real Hono/libSQL and actual frontend dev servers, not mocked responses. Local Edge channel can be used without downloading another browser.

## Verification

- pnpm check: lint/typecheck, service regression (10/10), all workspace builds passed.
- pnpm test:browser using STARTER_BROWSER_CHANNEL=msedge: actual HTTP login and record persistence across API restart, browser wrong password, successful login, protected deep link, record creation, update, page reload, deletion, 390px drawer navigation, logout and viewer read-only controls. No page errors. Passed after configuring Ant Design's automatic two-character button spacing consistently.
- Browser test data is random-password isolated temporary DB, deleted after server shutdown. Does not use or change local development accounts or records.

## Scope and limitations

- This slice implements the usable minimum list and shell, not every historic administration feature. Work tabs, menu search, server filtering/sorting, advanced filters, column preferences, card view, system settings and account administration are not yet implemented. Extend only on real requirements and API support.
- No employee project source or assets were copied. No new backend routes or auth policy changes.
- UI behavior tested on installed Edge, desktop 1440x900 and compact 390x844; no independent visual/design screenshot review or production browser verification. Browser CI is configured for Linux, not yet run.
- Bundle size remains a concern (admin initial JS was approximately 1.24 MB minified, 394 KB gzip before the last small config change). Route splitting/performance measurement needed before production; no warning suppression.
- Foundation 01/02/03 remain stacked until remote delivery. No production deployment.
