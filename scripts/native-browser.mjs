import { chromium, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'

export async function checkNativeBrowser(origin, password) {
  const browser = await chromium.launch({ channel: process.env.STARTER_BROWSER_CHANNEL || undefined, headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(origin + '/rental/orders')
    await page.getByLabel('用户名').fill('smoke-admin')
    await page.getByLabel('密码', { exact: true }).fill(password)
    await page.getByRole('button', { name: '登录', exact: true }).click()
    await expect(page.getByRole('heading', { name: '租赁订单' })).toBeVisible()
    const session = await (await page.request.get(origin + '/api/auth/session')).json()
    const headers = { origin, 'x-csrf-token': session.csrfToken }
    async function post(path, data, expected = 201, method = 'POST') {
      const result = await page.request.fetch(origin + '/api' + path, { method, headers, ...(data === undefined ? {} : { data }) })
      expect(result.status()).toBe(expected)
      return result.json()
    }
    const device = await post('/devices', { assetCode: 'NATIVE-BROWSER', displayName: '隔离支付浏览器测试' })
    const pairing = await post('/devices/' + device.deviceId + '/pairing-code', undefined, 200)
    const enrollment = await page.request.post(origin + '/api/device/v1/enroll', { headers: { 'X-Jianqu-Environment': 'TEST' },
      data: { pairingCode: pairing.pairingCode, installationId: randomUUID() } })
    expect(enrollment.status()).toBe(201)
    const bearer = { 'X-Jianqu-Environment': 'TEST', Authorization: 'Bearer ' + (await enrollment.json()).deviceToken }
    const plan = await post('/rental/plans', { code: 'NATIVE-BROWSER', name: '隔离月租测试', termMonths: 1, amountCents: 18000 })
    await post('/rental/plans/' + plan.planId + '/status', { status: 'published' }, 200, 'PUT')
    async function create() {
      const result = await page.request.post(origin + '/api/device/v1/rental-orders', { headers: bearer, data: { planId: plan.planId, idempotencyKey: randomUUID() } })
      expect(result.status()).toBe(201)
      const order = await result.json()
      expect(order.payment).toMatchObject({ channel: 'wechat_native', simulated: false, providerState: 'payable' })
      return order
    }
    async function detail(order) {
      await page.goto(origin + '/rental/orders?search=' + order.orderId)
      const row = page.getByRole('region', { name: '租赁订单' }).getByRole('row').filter({ hasText: order.orderId.slice(0, 8) })
      await row.getByRole('button', { name: /^详\s*情$/ }).click()
      const dialog = page.getByRole('dialog', { name: '租赁订单详情' })
      await expect(dialog.getByText('二维码已生成', { exact: true })).toBeVisible()
      await expect(dialog.getByRole('button', { name: '关闭订单', exact: true })).toHaveCount(0)
      return dialog
    }
    const paid = await create()
    let dialog = await detail(paid)
    await dialog.getByRole('button', { name: '微信查单', exact: true }).click()
    await expect(dialog.getByText('渠道已确认收款', { exact: true })).toBeVisible()
    await expect(dialog.getByText('固定 30 天/月', { exact: true })).toBeVisible()
    await expect(dialog.getByText('已履约', { exact: true })).toBeVisible()
    await expect(dialog.getByRole('button', { name: '请求微信关单' })).toHaveCount(0)
    const paidFact = await (await page.request.get(origin + '/api/rental/orders/' + paid.orderId)).json()
    expect(paidFact.lease.endsAt - paidFact.lease.startsAt).toBe(30 * 86400000)
    const admission = await page.request.get(origin + '/api/device/v1/admission', { headers: bearer })
    expect(await admission.json()).toMatchObject({ accessState: 'ACTIVE', leaseExpiresAt: paidFact.lease.endsAt })
    await dialog.getByRole('button', { name: '查看操作日志' }).click()
    await expect(page.getByRole('region', { name: '操作日志列表' }).getByText('发起微信查单', { exact: true })).toBeVisible()

    const unpaid = await create()
    dialog = await detail(unpaid)
    await dialog.getByRole('button', { name: '请求微信关单' }).click()
    const confirm = page.getByRole('dialog', { name: '请求微信关单？' })
    await confirm.getByRole('button', { name: /^确\s*定$/ }).click()
    await expect(confirm).toBeHidden()
    await expect(dialog.getByText('渠道已关闭', { exact: true })).toBeVisible()
    const closed = await (await page.request.get(origin + '/api/rental/orders/' + unpaid.orderId)).json()
    expect(closed).toMatchObject({ orderState: 'closed', paymentState: 'pending', lease: null, payment: { providerState: 'closed', codeUrl: null } })
    await dialog.getByRole('button', { name: '查看操作日志' }).click()
    await expect(page.getByRole('region', { name: '操作日志列表' }).getByText('发起微信关单请求', { exact: true })).toBeVisible()
    expect(errors).toEqual([])
    console.log('PASS Native Admin real browser + Hono + SQLite + signed isolated provider: query, fulfillment, admission, close, audit')
  } finally { await browser.close() }
}
