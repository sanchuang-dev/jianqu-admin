import { expect } from '@playwright/test'

// The caller just enrolled a fresh, unrented device in the disposable TEST database.
export async function checkVoiceGrantBrowser(page, origin, detail, row, bearer) {
  await detail.getByRole('button', { name: '语音授权' }).click()
  const dialog = page.getByRole('dialog', { name: '语音授权', exact: true })
  await expect(dialog.getByText('未授权', { exact: true })).toBeVisible()
  const run = async label => {
    await dialog.getByRole('button', { name: label === '续期' ? /^续\s*期$/ : label }).click()
    const confirm = page.getByRole('dialog', { name: label + '？' })
    const saved = page.waitForResponse(r => r.request().method() === 'PUT' && r.url().endsWith('/voice-grant'))
    await confirm.getByRole('button', { name: '确认' + label }).click()
    const response = await saved
    expect(response.status()).toBe(200)
    const state = await response.json()
    await expect(confirm).toBeHidden()
    return state
  }
  const timed = await run('开通语音')
  expect(timed.expiresAt - timed.serverTime).toBe(30 * 86400000)
  await expect(dialog.getByText('已授权', { exact: true })).toBeVisible()
  await dialog.getByLabel('续期天数').fill('7')
  expect((await run('续期')).expiresAt).toBe(timed.expiresAt + 7 * 86400000)
  await page.setViewportSize({ width: 390, height: 844 })
  expect((await run('暂停语音')).authorized).toBe(false)
  await expect(dialog.getByText('已暂停', { exact: true })).toBeVisible()
  expect((await run('恢复语音')).authorized).toBe(true)
  expect((await run('永久授权')).expiresAt).toBeNull()
  await expect(dialog.getByText('永久有效')).toBeVisible()
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.reload()
  await row.getByRole('button', { name: '更多操作' }).click()
  await page.getByRole('menuitem', { name: '语音授权' }).click()
  await expect(dialog.getByText('永久有效')).toBeVisible()
  expect((await run('仅随租约')).authorized).toBe(false)
  const admission = await page.request.get(origin + '/api/device/v1/admission', { headers: bearer })
  expect((await admission.json()).accessState).toBe('NOT_RENTED')
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await row.getByRole('button', { name: /^详\s*情$/ }).click()
  console.log('PASS device voice grant, renewal, pause/resume, permanent, reload and lease-only reset')
}
