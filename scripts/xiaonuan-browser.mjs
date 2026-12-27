import { randomUUID } from 'node:crypto'
import { chromium, expect } from '@playwright/test'
import { devices, sosEvents } from '../apps/api/dist/db/schema.js'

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
    expect(errors).toEqual([])
    console.log('PASS SOS desktop and mobile, pending filter, admin handling, operator readback')
  } finally {
    await browser.close()
  }
}
