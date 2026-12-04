import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
// Node 26 native web storage collides with Vitest/jsdom's browser globals.
// NODE_OPTIONS is inherited by the runner's forked test workers.
const result = spawnSync(process.execPath, [fileURLToPath(new URL('../apps/admin/node_modules/vitest/vitest.mjs', import.meta.url)), 'run', ...process.argv.slice(2)], {
  stdio: 'inherit', env: { ...process.env, NODE_OPTIONS: ((process.env.NODE_OPTIONS ?? '') + ' --no-experimental-webstorage').trim() },
})
if (result.error) throw result.error
process.exitCode = result.status ?? 1
