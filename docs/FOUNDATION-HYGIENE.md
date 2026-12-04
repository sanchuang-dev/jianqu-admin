# Foundation hygiene review

Baseline: e5ca3a3. Review of the current Windows reference application, focusing on navigation, shared request contracts, migrated admin assets, production seed protection and engineering configuration.

- Navigation recognizes registered routes only; retired routes cannot consume the bounded work-tab storage. Home remains fixed; the newest tab is retained when the limit is reached. Application-specific tab state lives with the shell.
- Removed unused planned-menu markers, icons, and styles; centralized admin display brand; kept the existing layout and component behavior.
- Request overloads distinguish JSON from no-content responses. Unexpected success bodies and non-204 no-content responses fail with traceable errors instead of false success.
- Regression tests cover navigation, persisted tab cleanup, response validation and production database startup with seed identities.
- Corrected Vite JSON import attributes, test runner dependency resolution and project implementation status.

Evidence:
- Workspace typecheck and Oxlint (0 warnings, 0 errors) passed.
- pnpm test passed: API 13/13, administration 49/49 (DataPanel 17/17). Existing jsdom CSS/pseudo-element diagnostics and a legacy Alert test warning remain.
- Edge: fixture-rendered admin shell correctly handles an unknown child route without creating or selecting a tab; valid navigation recovers. H5 real health request and neutral primary color verified against running development services.
- No changes to product colors, API authorization behavior, database schema, or H5 business scope.

Remaining: DataPanel.tsx is 761 lines and is a candidate for behavior-preserving extraction of filter controls, column preferences and row actions when there is a concrete maintenance need. No mechanical splitting this round. Full production builds, real authenticated browser CRUD, Linux CI and deployment were not rerun in this hygiene round. Remote push remains pending.
