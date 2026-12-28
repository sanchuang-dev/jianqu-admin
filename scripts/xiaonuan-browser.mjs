import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createServer } from 'node:tls'
import { randomUUID } from 'node:crypto'
import { chromium, expect } from '@playwright/test'
import { devices, sosEvents, voiceUsage } from '../apps/api/dist/db/schema.js'

// Private TEST endpoints. The probe checks TLS only, with a per-run trust anchor.
export async function startVoiceFixture(directory, env) {
  const cert = join(directory, 'voice-cert.pem')
  const key = join(directory, 'voice-key.pem')
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=voice-test', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', key, '-out', cert],
  { stdio: 'pipe' })
  const server = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, socket => socket.end())
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const endpoint = path => ({ url: 'https://127.0.0.1:' + server.address().port + path, key: randomUUID() })
    env.VOICE_CONFIG_FILE = join(directory, 'voice.json')
    env.NODE_EXTRA_CA_CERTS = cert
    writeFileSync(env.VOICE_CONFIG_FILE, JSON.stringify({
      provider: 'local', model: 'test-only', chat: endpoint('/chat/completions'), speech: endpoint('/speak'),
      transcriptionOptions: [{ id: 'rec', label: '回环识别', transcription: endpoint('/transcribe') }],
      speechOptions: [{ id: 'lab', label: '备用合成', speech: endpoint('/other') }],
    }), { mode: 0o600 })
    return server
  } catch (error) {
    server.close()
    throw error
  }
}

// Only the disposable smoke database is passed here. No device notification.
export async function seedXiaonuan(db) {
  const deviceId = randomUUID()
  const now = Date.now()
  await db.insert(devices).values({
    id: deviceId, assetCode: 'XN-TEST-01', displayName: '小暖隔离样机', createdAt: now, updatedAt: now,
  })
  await db.insert(sosEvents).values({
    receiptId: randomUUID(), deviceId, eventId: randomUUID(), source: 'screen', receivedAt: now,
  })
  const second = randomUUID()
  await db.insert(devices).values({
    id: second, assetCode: 'XN-STT-02', displayName: '仅识别样机', createdAt: now, updatedAt: now,
  })
  await db.insert(voiceUsage).values({
    requestId: randomUUID(), deviceId: second, startedAt: now, outcome: 'failed', sttBytes: 32000,
    ttsCalls: 0, ttsCompleted: 0, ttsChars: 0, pcmBytes: 0,
  })
  await db.insert(voiceUsage).values([
    { requestId: randomUUID(), deviceId, startedAt: now, outcome: 'completed', ttsCalls: 2, ttsCompleted: 2, ttsChars: 18, pcmBytes: 176400 },
    { requestId: randomUUID(), deviceId, startedAt: now, outcome: 'failed', ttsCalls: 1, ttsCompleted: 0, ttsChars: 5, pcmBytes: 0 },
    { requestId: randomUUID(), deviceId, startedAt: now, outcome: 'cancelled', ttsCalls: 0, ttsCompleted: 0, ttsChars: 0, pcmBytes: 0 },
  ])
}

export async function checkXiaonuan(origin, password) {
  const browser = await chromium.launch({ channel: process.env.STARTER_BROWSER_CHANNEL || undefined, headless: true })
  const wide = { width: 1440, height: 900 }
  const narrow = { width: 390, height: 844 }
  const errors = []
  async function login(username) {
    const page = await browser.newPage({ viewport: wide })
    page.on('pageerror', e => errors.push(e.message))
    await page.goto(origin + '/xiaonuan/sos')
    await page.getByLabel('用户名').fill(username)
    await page.getByLabel('密码', { exact: true }).fill(password)
    await page.getByRole('button', { name: '登录', exact: true }).click()
    await expect(page.getByText('XN-TEST-01', { exact: true })).toBeVisible()
    return page
  }
  try {
    const operator = await login('smoke-operator')
    await expect(operator.getByRole('button', { name: '标记已处理' })).toHaveCount(0)
    const admin = await login('smoke-admin')
    await admin.goto(origin + '/xiaonuan/sos?status=pending&search=XN-TEST')
    await admin.getByRole('button', { name: '标记已处理' }).click()
    await admin.getByRole('dialog').getByRole('button', { name: '确认标记' }).click()
    await expect(admin.getByText('没有符合筛选条件的记录', { exact: true })).toBeVisible()
    await operator.setViewportSize(narrow)
    await operator.reload()
    await expect(operator.getByText('后台已处理', { exact: true })).toBeVisible()
    await operator.getByRole('button', { name: '详情' }).click()
    await expect(operator.getByRole('dialog').getByText('smoke-admin')).toBeVisible()
    await expect(operator.getByRole('dialog')).toBeInViewport()
    await admin.goto(origin + '/xiaonuan/usage')
    const sttRow = admin.getByRole('row').filter({ hasText: 'XN-STT-02' })
    await expect(sttRow.getByText('1.00 秒', { exact: true })).toBeVisible()
    await expect(sttRow.getByText(/调用 1，失败 1，取消 0/)).toBeVisible()
    await expect(admin.getByText('50.0%', { exact: true })).toBeVisible()
    await expect(admin.getByText('2.00 秒', { exact: true })).toBeVisible()
    await expect(admin.getByText('2 / 3', { exact: true })).toBeVisible()
    await expect(admin.getByText('23', { exact: true })).toBeVisible()
    await admin.getByPlaceholder('设备编号或名称').filter({ visible: true }).fill('nonexistent')
    await admin.getByRole('button', { name: /查\s*询/ }).filter({ visible: true }).click()
    await expect(admin.getByText('没有符合筛选条件的记录', { exact: true })).toBeVisible()
    await operator.goto(origin + '/xiaonuan/usage?search=XN-TEST')
    await expect(operator.getByRole('row', { name: /小暖隔离样机 XN-TEST-01/ })).toBeVisible()
    await operator.getByText('卡片', { exact: true }).click()
    await expect(operator.getByText(/请求 23 字符，生成 2.00 秒/)).toBeVisible()
    await expect(operator.getByText(/识别时长未采集/)).toBeVisible()
    await operator.goto(origin + '/xiaonuan/usage?search=XN-STT')
    await expect(operator.getByText(/识别输入 1.00 秒/)).toBeVisible()
    await operator.goto(origin + '/xiaonuan/usage?end=2000-01-01')
    await expect(operator.getByText('没有符合筛选条件的记录', { exact: true })).toBeVisible()
    console.log('PASS usage counts, failure denominator, duration, search and date on mobile')
    await operator.goto(origin + '/xiaonuan/settings')
    await expect(operator.getByText('没有访问权限', { exact: true })).toBeVisible()
    expect((await operator.request.get(origin + '/api/voice/settings')).status()).toBe(403)
    await operator.goto(origin + '/xiaonuan/models')
    expect((await operator.request.get(origin + '/api/llms')).status()).toBe(403)
    await admin.goto(origin + '/xiaonuan/models')
    await admin.getByRole('button', { name: '新增模型' }).click()
    const create = admin.getByRole('dialog')
    await create.getByLabel('显示名称').fill('测试云模型')
    await create.getByLabel('模型 ID').fill('test/llm')
    await create.getByLabel('Base URL').fill('https://127.0.0.1')
    const canary = randomUUID()
    await create.getByLabel('API Key').fill(canary)
    await create.getByRole('button', { name: '保存模型' }).click()
    await expect(create.getByText(/请填写 HTTPS/)).toBeVisible()
    await create.getByLabel('Base URL').fill('https://gateway.example.com/v1')
    await create.getByRole('button', { name: '保存模型' }).click()
    await expect(admin.getByText('待试聊', { exact: true })).toBeVisible()
    expect(await (await admin.request.get(origin + '/api/llms')).text()).not.toContain(canary)
    await admin.setViewportSize(narrow)
    await admin.reload()
    await expect(admin.getByText('测试云模型', { exact: true }).first()).toBeInViewport()
    await admin.setViewportSize(wide)
    await admin.getByText(/^试\s*聊$/).filter({ visible: true }).first().click()
    const trial = admin.getByRole('dialog')
    await expect(trial.getByText(/可能产生费用/)).toBeVisible()
    await trial.locator('button[aria-label="关闭"]').click()
    await expect(trial).toHaveCount(0)
    await admin.getByRole('button', { name: '更多操作' }).filter({ visible: true }).first().click()
    await admin.getByRole('menuitem', { name: /删\s*除/ }).click()
    await admin.getByRole('dialog').getByRole('button', { name: /删\s*除/ }).click()
    await expect(admin.getByText('模型已删除')).toBeVisible()
    console.log('PASS LLM admin scope, create, key redaction, narrow view, trial warning and delete')
    await admin.goto(origin + '/xiaonuan/settings')
    await admin.getByRole('button', { name: '检测合成连接' }).click()
    await expect(admin.getByText(/HTTPS 连接成功/)).toBeVisible()
    await admin.getByText('回环识别', { exact: true }).click()
    await admin.getByRole('button', { name: '检测识别连接' }).click()
    await expect(admin.getByText(/HTTPS 连接成功/)).toHaveCount(2)
    await admin.getByText('备用合成', { exact: true }).click()
    await admin.getByRole('button', { name: '保存配置' }).click()
    await expect(admin.getByText('语音服务配置已保存')).toBeVisible()
    admin.setDefaultTimeout(8000)
    await admin.setViewportSize(narrow)
    await admin.reload()
    await expect(admin.getByRole('radio', { name: /备用合成/ })).toBeChecked()
    await expect(admin.getByRole('radio', { name: /回环识别/ })).toBeChecked()
    await admin.getByText('关闭合成', { exact: true }).click()
    await admin.getByRole('button', { name: '保存配置' }).click()
    await expect(admin.getByText('语音服务配置已保存')).toBeVisible()
    const settings = await (await admin.request.get(origin + '/api/voice/settings')).json()
    expect(settings).toMatchObject({ chatId: 'default', speechId: null, transcriptionId: 'rec', revision: 2 })
    expect(JSON.stringify(settings)).not.toMatch(/https:|127\.0\.0\.1|"key"/)
    console.log('PASS settings TLS, switch, mobile reload and disable, operator denied')
    await admin.getByText('实体小暖', { exact: true }).click({ timeout: 6000 })
    await admin.getByText('备用合成', { exact: true }).click()
    await admin.getByText('闺蜜机', { exact: true }).click({ timeout: 6000 })
    await expect(admin.getByRole('radio', { name: /继承默认合成/ })).toBeChecked()
    const save = async revision => {
      const saved = admin.waitForResponse(r => r.url().endsWith('/api/voice/settings') && r.request().method() === 'PUT')
      await admin.getByRole('button', { name: '保存配置' }).click()
      const result = await (await saved).json()
      expect(result.revision).toBe(revision)
      return result.overrides
    }
    expect(await save(3)).toEqual({ esp32: { speechId: 'lab' } })
    await admin.reload()
    await admin.getByText('实体小暖', { exact: true }).click({ timeout: 6000 })
    await expect(admin.getByRole('radio', { name: /备用合成/ })).toBeChecked()
    await admin.getByText(/继承默认合成/).click({ timeout: 6000 })
    expect(await save(4) ?? {}).toEqual({})
    await admin.setViewportSize({ width: 1440, height: 900 })
    await admin.goto(origin + '/devices?search=XN-TEST-01')
    const row = admin.getByRole('row').filter({ hasText: 'XN-TEST-01' })
    await row.getByText('编辑', { exact: true }).click()
    const editor = admin.getByRole('dialog')
    await editor.getByText('实体小暖', { exact: true }).click({ timeout: 6000 })
    await editor.getByRole('button', { name: '保存' }).click()
    await expect(row.getByText('实体小暖')).toBeVisible()
    console.log('PASS device classification, two scopes, inherit and reset')
    expect(errors).toEqual([])
    console.log('PASS SOS desktop and mobile, pending filter, admin handling, operator readback')
  } finally {
    await browser.close()
  }
}
