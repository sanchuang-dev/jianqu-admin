import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { expect } from '@playwright/test'

// Uses only the smoke runner's isolated TEST database and ephemeral accounts.
export async function checkMiniBrowser(browser, origin, password) {
  const miniProof = randomBytes(32).toString('hex')
  const challenge = createHash('sha256').update(miniProof).digest('hex')
  const expires = Math.floor(Date.now() / 1000) + 120
  const fragment = '#' + challenge + '.' + expires
  const mobile = await browser.newPage({ viewport: { width: 360, height: 780 } })
  const operator = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  const errors = []
  let approvals = 0
  let registrations = 0
  let leaked = false
  for (const page of [mobile, operator]) {
    page.on('pageerror', e => errors.push(e.message))
    page.on('request', req => {
      if (req.url().includes(challenge) || req.postData()?.includes(miniProof)) leaked = true
      if (req.method() === 'POST' && req.url().endsWith('/mini-pairing')) approvals++
      if (req.method() === 'POST' && req.url().endsWith('/api/devices')) registrations++
    })
  }
  async function login(page, user) {
    await page.goto(origin + '/mini' + fragment)
    await expect(page.getByRole('heading', { name: '登录后绑定' })).toBeVisible({ timeout: 15000 })
    await expect(page).toHaveURL(origin + '/mini')
    await page.getByLabel('用户名').fill(user)
    await page.getByLabel('密码', { exact: true }).fill(password)
    await page.getByRole('button', { name: '登录', exact: true }).click()
  }
  try {
    await login(operator, 'smoke-operator')
    await expect(operator.getByRole('heading', { name: '需要管理员权限' })).toBeVisible()
    await login(mobile, 'smoke-admin')
    await expect(mobile.getByText(challenge.slice(-4).toUpperCase(), { exact: true })).toBeVisible()
    await mobile.getByRole('button', { name: '取消绑定' }).click()
    await expect(mobile.getByRole('heading', { name: '已取消绑定' })).toBeVisible()
    await mobile.goto(origin + '/mini' + fragment)
    const register = mobile.getByRole('button', { name: '登记这台小暖' })
    await expect(register).toBeVisible()
    expect(registrations).toBe(0)
    await register.click()
    const dialog = mobile.getByRole('dialog', { name: '登记实体小暖' })
    await expect(dialog.getByLabel('设备名称')).toHaveValue('小暖')
    const code = await dialog.getByLabel('运营编号').inputValue()
    await dialog.getByRole('button', { name: '确认登记' }).click()
    const device = mobile.getByRole('radio', { name: new RegExp(code) })
    await expect(device).not.toBeChecked()
    const approve = mobile.getByRole('button', { name: '确认绑定' })
    await expect(approve).toBeDisabled()
    await device.check()
    await expect(approve).toBeDisabled()
    await mobile.getByRole('checkbox', { name: /已核对四位标记/ }).check()
    expect(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    expect(approvals).toBe(0)
    await approve.click()
    await expect(mobile.getByRole('heading', { name: '等待设备领取' })).toBeVisible()
    const enroll = data => mobile.request.post(origin + '/api/device/v1/enroll', {
      headers: { 'X-Jianqu-Environment': 'TEST' }, data,
    })
    const readiness = await enroll({ miniCheck: challenge, expires })
    expect(readiness.status()).toBe(200)
    expect((await readiness.json()).ready).toBe(true)
    const enrolled = await enroll({ miniProof, expires, installationId: randomUUID() })
    expect(enrolled.status()).toBe(201)
    await expect(mobile.getByRole('heading', { name: '绑定成功' })).toBeVisible({ timeout: 12000 })
    expect(approvals).toBe(1)
    expect(registrations).toBe(1)
    expect(leaked).toBe(false)
    expect(errors).toEqual([])
    console.log('PASS Mini login, operator denial, cancel, explicit registration, QR approval and real isolated device enrollment')
  } finally {
    await mobile.close()
    await operator.close()
  }
}
