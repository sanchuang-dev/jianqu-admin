import { randomUUID } from 'node:crypto'
import { chromium, expect } from '@playwright/test'
import { devices, sosEvents, voiceUsage } from '../apps/api/dist/db/schema.js'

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
    await operator.goto(origin + '/xiaonuan/usage?end=2000-01-01')
    await expect(operator.getByText('没有符合筛选条件的记录', { exact: true })).toBeVisible()
    console.log('PASS usage counts, failure denominator, duration, search and date on mobile')
    expect(errors).toEqual([])
    console.log('PASS SOS desktop and mobile, pending filter, admin handling, operator readback')
  } finally {
    await browser.close()
  }
}
