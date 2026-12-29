// Run after pnpm build. Entirely loopback, isolated database, synthetic badge and position.
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { chromium, expect } from '@playwright/test'
import { loadConfig } from '../apps/api/dist/config.js'
import { createApp } from '../apps/api/dist/app.js'
import { bootstrapAdmin } from '../apps/api/dist/auth/bootstrap.js'
import { databaseFor, openDatabase } from '../apps/api/dist/db/client.js'

const home = mkdtempSync(join(tmpdir(), 'drill-browser-'))
let app, browser, db
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, origin)
    if (url.pathname.startsWith('/api/')) {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const response = await app.request(url.pathname.slice(4) + url.search, {
        method: req.method, headers: req.headers, body: chunks.length ? Buffer.concat(chunks) : undefined,
      })
      res.writeHead(response.status, Object.fromEntries(response.headers))
      return res.end(Buffer.from(await response.arrayBuffer()))
    }
    const asset = /^\/assets\/[\w.-]+\.(js|css)$/.exec(url.pathname)
    res.setHeader('Content-Type', asset ? (asset[1] === 'js' ? 'text/javascript' : 'text/css') : 'text/html')
    res.end(readFileSync(join('apps/admin/dist', asset ? url.pathname : 'index.html')))
  } catch { res.writeHead(500).end() }
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const origin = 'http://127.0.0.1:' + server.address().port
try {
  const config = loadConfig({ NODE_ENV: 'test', DEVICE_API_ENV: 'TEST', DEVICE_DB_ID: randomUUID(),
    DEVICE_PAIRING_KEY: randomBytes(32).toString('hex'), TRUSTED_ORIGINS: origin, DATABASE_PATH: join(home, 'db.sqlite') })
  db = await openDatabase(config)
  app = createApp(db, { ...config, computeHome: home })
  const user = { username: 'drill-admin', password: 'lab-' + randomUUID() }
  await bootstrapAdmin(databaseFor(db), user)
  const key = randomBytes(32)
  browser = await chromium.launch({ channel: process.env.STARTER_BROWSER_CHANNEL || undefined })
  const page = await browser.newPage({ viewport: { width: 1366, height: 840 } })
  page.setDefaultTimeout(12000)
  const post = async (path, headers, data) => {
    const res = await page.request.post(origin + '/api' + path, { headers, data })
    if (!res.ok()) throw new Error(path + ' ' + res.status())
    return res.json()
  }
  const session = await post('/auth/login', { origin }, user)
  const staff = { origin, 'x-csrf-token': session.csrfToken }
  const { deviceId } = await post('/devices', staff, { assetCode: 'DRILL-01', displayName: '演练设备', terminalType: 'esp32' })
  const { pairingCode } = await post('/devices/' + deviceId + '/pairing-code', staff)
  const installationId = randomUUID()
  const env = { 'X-Jianqu-Environment': 'TEST' }
  await post('/device/v1/enroll', env, { pairingCode, installationId })
  const credentialIssuedAt = (await db.execute('SELECT issued_at FROM device_credentials')).rows[0].issued_at
  writeFileSync(join(home, 'mini-drill.json'), JSON.stringify({ deviceId, installationId, credentialIssuedAt,
    expiresAt: Date.now() + 3600000, key: key.toString('hex') }), { mode: 0o600 })
  await page.goto(origin + '/xiaonuan/sos')
  const click = name => page.getByRole('button', { name, exact: true }).click()
  await click('TEST 演练席')
  await click('绑定并授权手机')
  const code = await page.locator('.ant-modal code').innerText()
  await click('已保存')
  const relay = data => post('/device/v1/sos', { ...env, Authorization: 'MiniDrill ' + code }, data)
  const body = Buffer.concat([Buffer.from('XS'), randomBytes(8)])
  const frame = Buffer.concat([body, createHmac('sha256', key).update(body).digest().subarray(0, 10)]).toString('hex')
  const { receiptId } = await relay({ action: 'submit', frame, transport: 'cellular',
    position: { source: 'simulation', latitude: 23.13, longitude: 113.26, accuracyM: 50, sampledAt: Date.now() } })
  const stage = async () => (await relay({ action: 'status', receiptId })).stage
  await expect(page.getByText('模拟坐标')).toBeVisible({ timeout: 10000 })
  expect(await stage()).toBe('received')
  await click('确认接警')
  await page.locator('.ant-popconfirm .ant-btn-primary').click()
  await expect.poll(stage).toBe('accepted')
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByText('模拟坐标')).toBeInViewport()
  await click('演练完成')
  await page.locator('.ant-popconfirm .ant-btn-primary').click()
  await expect.poll(stage).toBe('closed')
  await expect(page.getByText('已办结，位置已清除')).toBeVisible()
  await page.reload()
  await click('TEST 演练席')
  await expect(page.getByText('已办结，位置已清除')).toBeVisible()
  await click('撤销绑定')
  await page.locator('.ant-popconfirm .ant-btn-primary').click()
  await expect(page.getByText('未授权', { exact: true })).toBeVisible()
  console.log('PASS desktop bind, synthetic relay, accept, mobile disposition, restart view, revoke')
} finally {
  await browser?.close()
  server.closeAllConnections()
  server.close()
  db?.close()
  rmSync(home, { recursive: true, force: true, maxRetries: 4 })
}
