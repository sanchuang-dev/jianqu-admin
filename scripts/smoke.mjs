import assert from 'node:assert/strict'
import ports from '../dev-ports.json' with { type: 'json' }
import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:net'
import { resolve, join } from 'node:path'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { randomUUID, randomBytes } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const directory = mkdtempSync(join(tmpdir(), 'starter-smoke-'))
const origin = 'http://127.0.0.1:' + ports.admin
const password = 'smoke-only-' + randomUUID()
const env = { ...process.env, NODE_ENV: 'development', HOST: '127.0.0.1', PORT: String(ports.api), DATABASE_PATH: join(directory, 'smoke.sqlite'), TRUSTED_ORIGINS: [origin, ...(ports.web === undefined ? [] : ['http://127.0.0.1:' + ports.web])].join(','), SESSION_TTL_HOURS: '24' }
// Browser acceptance exercises the dedicated isolated TEST environment, never the real dev database.
const nativeBrowser = process.argv.includes('--native-browser')
const diagnosisBrowser = process.argv.includes('--diagnosis-browser')
const runtimeBrowser = process.argv.includes('--runtime-browser')
const xiaonuanBrowser = process.argv.includes('--xiaonuan-browser')
const appOpsBrowser = process.argv.includes('--app-ops-browser')
// Never inherit permission or actual merchant configuration into a smoke test.
env.RENTAL_WECHAT_MANAGED = '0'
env.RENTAL_WECHAT_NATIVE_ENABLED = '0'
delete env.RENTAL_WECHAT_NATIVE_CONFIG_FILE
delete env.RENTAL_WECHAT_CANDIDATE_KEY_FILE
// Smoke uses no commercial lease-signing key; never inherit it from the caller.
delete env.DEVICE_LICENSE_PRIVATE_KEY_FILE
// Smoke must not inherit a real model provider, even for a TEST-bound device.
delete env.VOICE_CONFIG_FILE
delete env.LLM_KEY_FILE
if (xiaonuanBrowser) {
  env.LLM_KEY_FILE = join(directory, 'isolated-llm.key')
  writeFileSync(env.LLM_KEY_FILE, randomBytes(32).toString('hex'), { mode: 0o600 })
}
// Only the explicit isolated diagnosis/runtime fixtures exercise the provider; smoke never inherits merchant credentials.
if (xiaonuanBrowser || nativeBrowser || diagnosisBrowser || runtimeBrowser || appOpsBrowser || process.argv.includes('--browser') || process.argv.includes('--pairing-only')) Object.assign(env,{NODE_ENV:'test',DEVICE_API_ENV:'TEST',DEVICE_DB_ID:randomUUID(),DEVICE_PAIRING_KEY:randomBytes(32).toString('hex')})
if (diagnosisBrowser || runtimeBrowser || process.argv.includes('--browser')) {
  const candidateKeyFile = join(directory, 'payment-candidate.key')
  writeFileSync(candidateKeyFile, randomBytes(32), { mode: 0o600 })
  env.RENTAL_WECHAT_CANDIDATE_KEY_FILE = candidateKeyFile
}
if (diagnosisBrowser) {
  env.RENTAL_TEST_SIMULATED = '1'
  env.RENTAL_WECHAT_NATIVE_ENABLED = '0'
  delete env.RENTAL_WECHAT_NATIVE_CONFIG_FILE
}
if(runtimeBrowser)env.RENTAL_TEST_SIMULATED='0'
const processes = []
async function assertFree(port) {
  const server = createServer()
  await new Promise((ok, fail) => {
    server.once('error', fail)
    server.listen(port, '127.0.0.1', () => server.close(ok))
  })
}
function start(name, cwd, entry, args = []) {
  const child = spawn(process.execPath, [resolve(root, cwd, entry), ...args], {
    cwd: resolve(root, cwd), stdio: ['ignore', 'pipe', 'pipe'], env: name.startsWith('api') ? env : { ...env, NODE_ENV: 'development' },
  })
  const record = { name, child, output: '', failure: undefined }
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', data => { record.output = (record.output + data).slice(-12000) })
  }
  child.on('error', error => { record.failure = error })
  processes.push(record)
  return record
}
async function stop(record) {
  const { child } = record
  if (child.exitCode !== null || child.signalCode !== null) return
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Process did not stop: ' + record.name)) }, 5000)
    child.once('close', () => { clearTimeout(timer); resolve() })
    child.kill()
  })
}
async function fetchReady(url, record) {
  for (let i = 0; i < 80; i++) {
    if (record.failure || record.child.exitCode !== null) throw new Error(record.name + ' exited: ' + record.output)
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1500) })
      if (response.ok) return response
    } catch { /* startup may still be in progress */ }
    await sleep(500)
  }
  throw new Error('Timeout: ' + url + '\n' + record.output)
}
function request(path, method = 'GET', body, headers = {}) {
  return fetch(origin + '/api' + path, {
    method, headers: { origin, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(5000),
  })
}
let voiceServer
try {
  if (xiaonuanBrowser) {
    const { startVoiceFixture } = await import('./xiaonuan-browser.mjs')
    voiceServer = await startVoiceFixture(directory, env)
  }
  for (const port of Object.values(ports)) await assertFree(port)
  const bootstrap = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { readFileSync } from 'node:fs'
    import { loadConfig } from './apps/api/dist/config.js'
    import { databaseFor, openDatabase } from './apps/api/dist/db/client.js'
    import { bootstrapAdmin } from './apps/api/dist/auth/bootstrap.js'
    import { users } from './apps/api/dist/db/schema.js'
    import { hashPassword } from './apps/api/dist/auth/security.js'
    import { randomUUID, randomBytes } from 'node:crypto'
    const client = await openDatabase(loadConfig())
    try {
      const password = readFileSync(0, 'utf8')
      const db = databaseFor(client)
      if (${xiaonuanBrowser}) {
        const { seedXiaonuan } = await import('./scripts/xiaonuan-browser.mjs')
        await seedXiaonuan(db)
      }
      await bootstrapAdmin(db, { username: 'smoke-admin', password })
      await db.insert(users).values({ id: randomUUID(), username: 'smoke-operator', role: 'operator', passwordHash: await hashPassword(password) })
    }
    finally { client.close() }
  `], { cwd: root, env, input: password, stdio: ['pipe', 'pipe', 'pipe'], timeout: 15000 })
  assert.equal(bootstrap.status, 0, 'Isolated admin bootstrap failed: ' + bootstrap.stderr?.toString())
  const apiEntry = nativeBrowser ? 'test/fixtures/native-browser-server.mjs' : diagnosisBrowser ? 'test/fixtures/diagnosis-browser-server.mjs' : runtimeBrowser ? 'test/fixtures/runtime-browser-server.mjs' : 'dist/index.js'
  let api = start('api', 'apps/api', apiEntry)
  const expected = { status: 'ok', database: 'ready' }
  assert.deepEqual(await (await fetchReady('http://127.0.0.1:' + ports.api + '/healthz', api)).json(), expected)
  console.log('PASS API HTTP + real file SQLite')
  const admin = start('admin', 'apps/admin', 'node_modules/vite/bin/vite.js')
  const frontends = [[admin, ports.admin]]
  if (ports.web !== undefined) frontends.push([start('web', 'apps/web', 'node_modules/@dcloudio/vite-plugin-uni/bin/uni.js', ['-p', 'h5']), ports.web])
  for (const [record, port] of frontends) {
    const base = 'http://127.0.0.1:' + port
    assert.match(await (await fetchReady(base + '/', record)).text(), /<html/i)
    assert.deepEqual(await (await fetchReady(base + '/api/healthz', record)).json(), expected)
    console.log('PASS ' + record.name + ' HTML and same-origin API proxy')
  }
  if (xiaonuanBrowser) {
    const { checkXiaonuan } = await import('./xiaonuan-browser.mjs')
    await checkXiaonuan(origin, password)
  } else if(appOpsBrowser){
    const {chromium,expect}=await import('@playwright/test')
    const {checkAppOpsBrowser,checkAppOpsOperator}=await import('./app-ops-browser.mjs')
    const browser=await chromium.launch({channel:process.env.STARTER_BROWSER_CHANNEL||undefined,headless:true})
    try{
      const page=await browser.newPage({viewport:{width:1440,height:900}})
      await page.goto(origin+'/apps')
      await page.getByLabel('用户名').fill('smoke-admin')
      await page.getByLabel('密码',{exact:true}).fill(password)
      await page.getByRole('button',{name:'登录',exact:true}).click()
      await expect(page.getByRole('heading',{name:'应用管理'})).toBeVisible()
      const id=await checkAppOpsBrowser(page,origin)
      const operator=await browser.newPage({viewport:{width:1440,height:900}})
      await operator.goto(origin+'/apps')
      await operator.getByLabel('用户名').fill('smoke-operator')
      await operator.getByLabel('密码',{exact:true}).fill(password)
      await operator.getByRole('button',{name:'登录',exact:true}).click()
      await expect(operator.getByRole('heading',{name:'应用管理'})).toBeVisible()
      await checkAppOpsOperator(operator,origin,id)
    }finally{await browser.close()}
  }else{
  assert.equal((await request('/records')).status, 401)
  const login = await request('/auth/login', 'POST', { username: 'smoke-admin', password })
  assert.equal(login.status, 200)
  const cookie = login.headers.get('set-cookie').split(';')[0]
  const { csrfToken } = await login.json()
  const headers = { cookie, 'x-csrf-token': csrfToken }
  const input = { title: 'smoke record', description: 'persisted' }
  assert.equal((await request('/records', 'POST', input, { cookie })).status, 403)
  const created = await request('/records', 'POST', input, headers)
  assert.equal(created.status, 201)
  const row = await created.json()
  console.log('PASS HTTP authentication, CSRF rejection and create')
  await stop(api)
  await assertFree(ports.api)
  api = start('api-restart', 'apps/api', apiEntry)
  await fetchReady('http://127.0.0.1:' + ports.api + '/healthz', api)
  assert.equal((await request('/auth/session', 'GET', undefined, headers)).status, 200)
  assert.deepEqual(await (await request('/records/' + row.id, 'GET', undefined, headers)).json(), row)
  assert.equal((await request('/auth/logout', 'POST', undefined, headers)).status, 204)
  assert.equal((await request('/records', 'GET', undefined, headers)).status, 401)
  console.log('PASS process restart preserves session and record; logout revokes session')
  if (nativeBrowser) {
    const { checkNativeBrowser } = await import('./native-browser.mjs')
    await checkNativeBrowser(origin, password)
  } else if (diagnosisBrowser) {
    const { checkDiagnosisBrowser } = await import('./diagnosis-browser.mjs')
    await checkDiagnosisBrowser(origin, password, directory)
  } else if (runtimeBrowser) {
    const { checkRuntimeBrowser } = await import('./runtime-browser.mjs')
    await checkRuntimeBrowser(origin, password, directory)
  } else if (process.argv.includes('--pairing-only')) {
    const { chromium, expect } = await import('@playwright/test')
    const { checkPairingBrowser } = await import('./pairing-browser.mjs')
    const browser = await chromium.launch({channel:process.env.STARTER_BROWSER_CHANNEL||undefined,headless:true})
    try {
      const page=await browser.newPage({viewport:{width:1440,height:900}})
      await page.goto(origin+'/devices')
      await page.getByLabel('用户名').fill('smoke-admin')
      await page.getByLabel('密码',{exact:true}).fill(password)
      await page.getByRole('button',{name:'登录',exact:true}).click()
      await expect(page.getByRole('heading',{name:'设备管理'})).toBeVisible()
      await checkPairingBrowser(page,origin)
      const { checkMiniBrowser } = await import('./mini-browser.mjs')
      await checkMiniBrowser(browser, origin, password)
    } finally {await browser.close()}
  } else if (process.argv.includes('--browser')) {
    const { checkAdminBrowser } = await import('./admin-browser.mjs')
    await checkAdminBrowser(origin, password)
  }
  }
} catch (error) {
  for (const record of processes) console.error(record.name + ':\n' + record.output)
  throw error
} finally {
  voiceServer?.close()
  try { await Promise.all(processes.map(stop)) }
  finally { rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) }
}
