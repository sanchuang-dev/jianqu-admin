# H5 Tailwind baseline

Pinned Tailwind CSS 4.3.5 and weapp-tailwindcss 5.7.8; existing uni-app CLI, Vue, Vite and Node versions unchanged. Plugin registered after uni() with explicit CSS entry. CSS-first theme and source scanning; no duplicate PostCSS/Vite Tailwind compiler. Engineering probe uses native uni components and actual utilities.

Windows verification: H5 vue-tsc passed; uni build -p h5 passed; output contains utility selectors. Restarted dev services to load the new Vite plugin. Edge 390x844 verified computed brand/background colors, flex layout, padding 24.96px = 1.5rem at root 16.64px, real API / SQLite health request, no horizontal overflow or page errors. Initial assertion assumed a 16px root font; corrected to test the actual rem scale. Existing H5 compiler CSS target chrome53 is below adapter legacy-web compatibility baseline; modern Edge works, old browser support is not claimed. Mini-program/App and Linux CI not tested. No H5 login or business foundation added in this slice.

Palette follow-up: the default H5 theme is neutral black/white/gray. Brand tokens remain configurable for individual projects; the administration theme uses Ant Design with a single primary-color override (#3E63DD).
