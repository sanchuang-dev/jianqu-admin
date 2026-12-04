# Administration design contract

The administration UI inherits the authorized reusable foundation from the validated Local Life admin implementation (source revision 28de14873505af1a4019e9cab498667d6af578c2). Preserve the mature interaction contract rather than redesigning it from scratch. The source is not a runtime dependency.

## Visual and interaction baseline
- Admin uses Ant Design with one primary-color override from root brand.json (default #3E63DD). All other colors, including selected states and semantic status colors, are derived by Ant Design. Do not introduce a second palette or override individual component colors. The existing workspace geometry stays; custom shell CSS consumes aliases of the derived design tokens in app/theme.ts.
- AppShell, AppSidebar, shell.css and sidebar.css define the workspace: white 248px sidebar (68px collapsed), menu search, grouped navigation, 52px utility header, work tabs, compact drawer. URL owns navigation; persisted tabs are a projection, cleared at logout. Work tabs use a VS Code-style right-click menu on the clicked tab: close, close others, close tabs to the right, close all. The workbench stays pinned. Closing an inactive tab does not switch the page; closing the active tab selects the next surviving neighbor or the kept target. No separate right-end action menu; retain only native tab overflow when needed. No editor save commands or browser-conflicting shortcuts. The sidebar brand area contains only the brand mark and name (plus the sidebar collapse control); no role or console-type badge. The top-right user avatar (letter fallback when missing or broken) and account name open a native Ant Design Dropdown with the current role, personal profile and logout action; no separate logout button. Preserve pending protection and existing session/error handling.
- PageHeader provides sticky title, description, state, actions and optional subnav. Explanatory help is consolidated via PageInfoProvider; errors and warnings remain visible.
- Cards within a dashboard row align their top and bottom edges; metric titles, values and supporting text share a consistent layout. Missing or inapplicable metrics must not produce fake progress indicators.
- DataPanel is the inherited controlled UI: filter drafts, regular/advanced filters, sort intent, server pagination, persistent column preferences/density, table/card switch, compact row actions, distinct loading/error/empty states and internal scrolling with a fixed footer. Page owns queries, permissions and writes. No fake API filtering.
- Business pages should use PageHeader and DataPanel, not independently assemble another table/toolbar/pager. For list-level operations use toolbarExtra, onRefresh and rowActions.
- Record management uses real server pagination and CRUD. The separate DataPanel, chart and feedback preview routes demonstrate their respective capabilities on explicitly labeled local samples; no business records are invented.


- Account management uses the existing DataPanel and native edit dialogs. The account menu exposes personal profile and password change. Super administrators manage accounts, system diagnostics and read-only operation audit; operators manage business records. Audit uses PageHeader/DataPanel and a native details dialog, server filters and pagination, derived semantic status colors, and the shared error vocabulary. No physical account deletion or configurable role matrix.

## Sign-in
- Sign-in follows the same visual language as the workspace: a flat light brand-tinted panel and white form area on desktop, a single column on narrow screens. No dark promotional block, floating oversized card, oversized rounded corners, gradients or decorative geometry.
- Use the shared Ant Design palette and native large control tokens for form controls. No page-specific radius or control-height overrides. Keep branding replaceable, layout flat and typography restrained.
- Preserve real session handling, form validation, server error feedback, autocomplete, password visibility and pending-state protection. No fake registration or recovery links.

## Boundaries
- Brand, navigation, auth/session adapter and API contracts are application-owned. No source business modules, data, secrets, or deployment settings are inherited.
- Preserve the existing Node 26, uni-app H5, Hono/libSQL, development seed and 26400-series port contracts.
- Test on the actual browser as well as component tests. Visual sign-off belongs to the maintainer.

## H5 styling baseline

- Use uni-app native components with Tailwind CSS 4 utilities. The CSS-first entry is apps/web/src/styles.css; explicit source scanning is restricted to src Vue/TypeScript files.
- Generate semantic color tokens in @theme from root brand.json; use brand, brand-soft, canvas, surface, ink, muted and line instead of scattering color literals through pages. H5 defaults to achromatic black, white and gray. Brand is a semantic override point, not a preselected hue. Customize brand colors only for a specific application. Admin independently uses Ant Design with a single primary-color override. Brand names, mark/logo, favicon, login copy and per-platform color configuration have one source in root brand.json. Run brand:sync after changes and brand:check to detect drift.
- weapp-tailwindcss is the only Tailwind compiler. Avoid dynamically concatenated class names; use complete statically discoverable variants.
- H5 is the verified target. Mini-program and App builds and browser compatibility beyond the tested modern browser are not yet accepted.
