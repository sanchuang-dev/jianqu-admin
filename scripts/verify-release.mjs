import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID, randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const root = resolve(process.argv[2] ?? '')
const meta = JSON.parse(readFileSync(join(root, 'release-meta.json'), 'utf8'))
assert.deepEqual(meta, JSON.parse(readFileSync(join(root, 'apps/admin/dist/build-meta.json'), 'utf8')))
assert.match(meta.sourceSha, /^[a-f0-9]{40}$/)
assert.equal(meta.nodeVersion, process.version)
assert.equal(meta.platform, process.platform)
assert.equal(meta.architecture, process.arch)
const dir = mkdtempSync(join(tmpdir(), 'jianqu-package-'))
const listener = createServer()
await new Promise((ok, fail) => { listener.once('error', fail); listener.listen(0, '127.0.0.1', ok) })
const port = listener.address().port
await new Promise(ok => listener.close(ok))
const origin = 'https://package-check.example.invalid'
const password = 'test-only-' + randomUUID()
const env = {
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP,
  NODE_ENV: 'production', HOST: '127.0.0.1', PORT: String(port),
  DATABASE_PATH: join(dir, 'isolated.sqlite'), TRUSTED_ORIGINS: origin,
  BUILD_ID: meta.sourceSha, DEVICE_API_ENV: 'TEST', DEVICE_DB_ID: randomUUID(),
  DEVICE_PAIRING_KEY: randomBytes(32).toString('hex'),
}
let child
try {
  // The exact compiled package, not workspace source, must support bootstrap and start.
  const bootstrap = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { readFileSync } from 'node:fs'
    import { loadConfig } from './apps/api/dist/config.js'
    import { databaseFor, openDatabase } from './apps/api/dist/db/client.js'
    import { bootstrapAdmin } from './apps/api/dist/auth/bootstrap.js'
    const client = await openDatabase(loadConfig())
    try { await bootstrapAdmin(databaseFor(client), { username: 'package-admin', password: readFileSync(0, 'utf8') }) }
    finally { client.close() }
  `], { cwd: root, env, input: password, encoding: 'utf8', timeout: 30000 })
  assert.equal(bootstrap.status, 0, 'Packaged bootstrap failed')
  child = spawn(process.execPath, ['dist/index.js'], { cwd: join(root, 'apps/api'), env, stdio: 'ignore' })
  const base = 'http://127.0.0.1:' + port
  let healthy = false
  for (let i = 0; i < 80; i++) {
    if (child.exitCode !== null) throw new Error('Packaged API exited')
    try {
      const response = await fetch(base + '/healthz', { signal: AbortSignal.timeout(1000) })
      if (response.ok) { assert.deepEqual(await response.json(), { status: 'ok', database: 'ready' }); healthy = true; break }
    } catch { /* wait for the isolated packaged process */ }
    await delay(250)
  }
  assert(healthy, 'Packaged API did not become ready')
  assert.equal((await fetch(base + '/system/runtime')).status, 401)
  const login = await fetch(base + '/auth/login', {
    method: 'POST', headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'package-admin', password }),
  })
  assert.equal(login.status, 200)
  const cookie = login.headers.get('set-cookie').split(';')[0]
  const response = await fetch(base + '/system/runtime', { headers: { cookie } })
  assert.equal(response.status, 200)
  const runtime = await response.json()
  assert.equal(runtime.runtime.appVersion, meta.version)
  assert.equal(runtime.runtime.buildId, meta.sourceSha)
  assert.equal(runtime.deploymentEnvironment, 'TEST')
  assert.equal(runtime.environment, 'production')
  console.log('PASS packaged API / database / auth / project version / build SHA / deployment identity')
} finally {
  if (child && child.exitCode === null && child.signalCode === null) {
    await new Promise(ok => {
      child.once('close', ok)
      child.kill()
    })
  }
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}
