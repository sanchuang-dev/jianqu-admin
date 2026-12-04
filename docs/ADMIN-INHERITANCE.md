# Admin foundation inheritance

Source: Local Life dev, 28de14873505af1a4019e9cab498667d6af578c2. Source checkout left untouched; only an allowlisted git archive of reusable admin assets was extracted. Authorized private/local reuse only; public redistribution/licensing is not determined.

Inherited: app/shell (AppShell, AppSidebar, navigation helpers, CSS), app/theme.ts, auth context, PageHeader, PageInfoHelp, DataPanel and styles, work-tab and panel preference stores, LoginPage, ComponentPreviewPage, index.css and relevant component/logic tests. No domain pages, company contracts, payment, credentials, deployment, or database files copied.

Adaptation: generic navigation model and branding, own Session type and real TanStack Query auth lifecycle, storage key namespace, records DataPanel with real server pagination and CRUD. No new filtering/sorting API in this slice; the component preview covers advanced filter and sort behavior with labeled sample data. Previous slim AppShell and DataPanel removed. Node 26 strict indexed-access adaptation and jsdom native Web Storage conflict resolved via isolated test runner.

Verified: workspace typechecks; all three builds; actual browser login failure/success, deep link, create/edit/reload/delete via compact action menu, mobile navigation, logout, viewer read-only; HTTP/SQLite restart persistence. Existing upstream component tests retained where independent of Local Life's domain routes; domain-specific shell integration assertions replaced by real application browser verification. Component suite: 46/47 passed initially; the remaining assertion still used the original storage namespace. Updated the assertion to the new namespace and the targeted rerun passed (1/1). The entire suite was not rerun after that correction. Visual review and Linux CI remain pending.

## Historical theme and sign-in verification (before the light-panel revision)
- Default-theme follow-up: typecheck, two theme tests and lint passed. Edge verified native primary blue and selected colors in login and fixture-rendered workspace; full authentication regression and production build were not rerun for this styling-only change.
- Verified on Windows Edge: 1440x900 and 390/320px mobile widths, empty-form validation, no horizontal overflow at mobile sizes, no page errors. Screenshots in the ignored .data/login-review directory. Existing session API unchanged; authenticated browser regression from the preceding migration was not rerun for this visual slice.
