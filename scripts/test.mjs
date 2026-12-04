import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const directory = mkdtempSync(join(tmpdir(), 'starter-vitest-'))
try {
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('../node_modules/vitest/vitest.mjs', import.meta.url)), 'run', ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: { ...process.env, STARTER_TEST_DIR: directory },
  })
  if (result.error) throw result.error
  process.exitCode = result.status ?? 1
} finally {
  // libSQL native handles on Windows can survive client.close() until process exit.
  // The test runner has exited; delete isolated test data and fail if cleanup fails.
  rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}
