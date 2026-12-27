import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID, randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, mkdirSync, cpSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

const root = resolve(process.argv[2] ?? '')
const meta = JSON.parse(readFileSync(join(root, 'release-meta.json'), 'utf8'))
assert.deepEqual(meta, JSON.parse(readFileSync(join(root, 'apps/admin/dist/build-meta.json'), 'utf8')))
assert.match(meta.sourceSha, /^[a-f0-9]{40}$/)
assert.equal(meta.nodeVersion, process.version)
assert.equal(meta.platform, process.platform)
assert.equal(meta.architecture, process.arch)
const fixture = join(root, 'verification/apk')
const tools = {
  APP_OPS_BUILD_TOOLS_DIR: process.env.APP_OPS_BUILD_TOOLS_DIR,
  APP_OPS_JAVA_PATH: process.env.APP_OPS_JAVA_PATH,
}
assert(tools.APP_OPS_BUILD_TOOLS_DIR && tools.APP_OPS_JAVA_PATH, 'APK tool paths required for release verification')
const { inspectApk, ApkValidationError } = await import(pathToFileURL(join(root, 'apps/api/dist/app-ops/apk.js')).href)
const { loadConfig } = await import(pathToFileURL(join(root, 'apps/api/dist/config.js')).href)
const validationConfig = loadConfig({ NODE_ENV: 'test', ...tools })
const sample = await inspectApk(join(fixture, 'valid-third-party.apk'), validationConfig)
assert.deepEqual(sample, {
  packageName: 'com.example.appops', versionCode: 101, versionName: '1.0.1', minSdk: 30, sizeBytes: 8536,
  sha256: '3a55c943bd7d0a33efd2c724392ac0774c30450d01659cbb40f48ed2150b2557',
  signerSha256: '8cf874a66d261d97c8ce64dbc1afc82ce06aea29ecec2248a43340e2412bbe99', abis: [],
})
await assert.rejects(inspectApk(join(fixture, 'broken.apk'), validationConfig), ApkValidationError)
console.log('BCM_APP_OPS_APK_TOOLS=PASS')
if (process.argv[3] === '--apk-only') process.exit(0)
if (!process.argv[3]) {
  const result = spawnSync(process.execPath, [join(root, 'verification/verify-compute.mjs')], {
    cwd: root, timeout: 30_000, stdio: 'inherit',
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP },
  })
  assert.equal(result.status, 0, 'Packaged compute checks failed')
}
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
  ...tools,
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
  const csrf = (await login.json()).csrfToken
  assert(typeof csrf === 'string' && csrf.length > 0)
  const auth = { cookie, origin, 'x-csrf-token': csrf }
  assert.equal((await fetch(base + '/compute')).status, 401)
  const compute = await fetch(base + '/compute', { headers: { cookie } })
  assert.equal(compute.status, 200)
  assert.deepEqual(await compute.json(), { enabled: false, nodes: [], jobs: [] })
  console.log('BCM_COMPUTE_DEFAULT_DISABLED=PASS')
  const created = await fetch(base + '/app-ops/apps', {
    method: 'POST', headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({
      packageName: sample.packageName, kind: 'THIRD_PARTY', displayName: 'Isolated release fixture',
      iconUrl: null, description: '', category: 'LIFE_BENEFITS', sortOrder: 0,
      source: 'Internal test fixture', distributionAuthorization: 'Isolated release verification only',
    }),
  })
  assert.equal(created.status, 201)
  const app = await created.json()
  const upload = async name => {
    const form = new FormData()
    form.append('file', new Blob([readFileSync(join(fixture, name))], { type: 'application/vnd.android.package-archive' }), name)
    return fetch(base + '/app-ops/apps/' + app.appId + '/versions', { method: 'POST', headers: auth, body: form })
  }
  const invalid = await upload('broken.apk')
  assert.equal(invalid.status, 400)
  assert.equal((await invalid.json()).error.code, 'apk_invalid')
  const uploaded = await upload('valid-third-party.apk')
  assert.equal(uploaded.status, 201)
  const version = await uploaded.json()
  for (const key of Object.keys(sample)) assert.deepEqual(version[key], sample[key])
  assert.equal(version.status, 'STAGED')
  console.log('BCM_APP_OPS_ISOLATED_HTTP_UPLOAD=PASS')
  // Stop the isolated writer before pairing SQLite backup with immutable APK assets.
  await new Promise(ok => { child.once('close', ok); child.kill() })
  const run = (args, overrides = {}, expected = 0) => {
    const result = spawnSync(process.execPath, args, {
      cwd: join(root, 'apps/api'), env: { ...env, ...overrides },
      encoding: 'utf8', timeout: 60000,
    })
    assert.equal(result.status, expected, 'Isolated maintenance check failed: ' + args[0] + ': ' + result.stderr)
    return result.stdout
  }
  const backup = JSON.parse(run(['dist/db-maintenance.js', 'backup', '--output', join(dir, 'backups')])).directory
  const assets = join(root, 'verification/app-ops-assets.mjs')
  const check = command => run([assets, command, root, backup])
  assert.match(check('backup'), /COUNT=1/)
  assert.match(check('verify'), /COUNT=1/)
  const restored = join(dir, 'restored')
  mkdirSync(restored)
  const restoredStorage = join(restored, 'app-ops')
  cpSync(join(backup, 'app-ops'), restoredStorage, { recursive: true })
  const restoreEnv = { DATABASE_PATH: join(restored, 'app.sqlite'), APP_OPS_STORAGE_DIR: restoredStorage }
  assert.match(run([assets, 'verify-live', root, backup], restoreEnv), /COUNT=1/)
  run(['dist/db-maintenance.js', 'restore', '--from', backup, '--offline', '--confirm', restoreEnv.DATABASE_PATH], restoreEnv)
  // Corrupted asset data must fail even when the database manifest is valid.
  const restoredApk = join(restoredStorage, 'TEST', app.appId, version.versionId + '.apk')
  writeFileSync(restoredApk, 'tampered')
  run([assets, 'verify-live', root, backup], restoreEnv, 1)
  console.log('BCM_APP_OPS_PAIRED_BACKUP_RESTORE=PASS')
} finally {
  if (child && child.exitCode === null && child.signalCode === null) {
    await new Promise(ok => {
      child.once('close', ok)
      child.kill()
    })
  }
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}
