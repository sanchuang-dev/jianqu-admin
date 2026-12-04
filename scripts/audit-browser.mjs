import { expect } from '@playwright/test'
import { join } from 'node:path'

/** Real API/SQLite only. Called after authenticated admin lifecycle checks. */
export async function checkAuditBrowser(page, origin) {
  const session = await page.request.get(origin + '/api/auth/session')
  expect(session.status()).toBe(200)
  const { csrfToken, user } = await session.json()
  // Produce enough actual business events for two pages, plus one rejected
  // operation. No direct audit-table fixtures or mocked audit responses.
  for (let i = 0; i < 12; i++) {
    const result = await page.request.post(origin + '/api/records', {
      headers: { origin, 'x-csrf-token': csrfToken }, data: { title: 'audit-browser-' + i, description: 'isolated audit test' },
    })
    expect(result.status()).toBe(201)
  }
  const rejected = await page.request.post(origin + '/api/records', {
    headers: { origin }, data: { title: 'must not persist', description: '' },
  })
  expect(rejected.status()).toBe(403)
  const rejectedId = rejected.headers()['x-request-id']
  await page.getByRole('menuitem', { name: '操作日志', exact: true }).click()
  await expect(page.getByRole('heading', { name: '操作日志' })).toBeVisible()
  const panel = page.getByRole('region', { name: '操作日志列表' })
  await expect(panel.getByText('创建记录', { exact: true }).first()).toBeVisible()
  await page.goto(origin + '/system/audit?page=1&pageSize=10&action=record.create&outcome=success')
  await expect(panel.getByRole('row').filter({ hasText: '创建记录' })).toHaveCount(10)
  if (process.env.STARTER_AUDIT_SCREENSHOT_DIR) await page.screenshot({ path: join(process.env.STARTER_AUDIT_SCREENSHOT_DIR, 'desktop.png') })
  const first = await panel.getByRole('row').filter({ hasText: '创建记录' }).first().innerText()
  // Pagination must issue another server query, not slice an in-memory list.
  const nextResponse = page.waitForResponse(r => r.url().includes('/api/system/audit?') && new URL(r.url()).searchParams.get('page') === '2')
  await panel.getByTitle('下一页', { exact: true }).click()
  expect((await nextResponse).status()).toBe(200)
  await expect(page).toHaveURL(/page=2/)
  await expect(panel.getByRole('row').filter({ hasText: '创建记录' }).first()).toBeVisible()
  expect(await panel.getByRole('row').filter({ hasText: '创建记录' }).first().innerText()).not.toBe(first)

  await panel.getByLabel('操作人', { exact: true }).fill('no-such-auditor')
  await panel.getByRole('button', { name: /查询$/ }).click()
  await expect(panel.getByText('没有符合筛选条件的记录')).toBeVisible()
  await panel.getByRole('button', { name: /重置$/ }).click()
  await expect(panel.getByText('创建记录', { exact: true }).first()).toBeVisible()
  await panel.getByRole('button', { name: '高级检索' }).click()
  const search = page.getByRole('dialog', { name: '高级检索' })
  await search.getByLabel('请求编号', { exact: true }).fill(rejectedId)
  await search.getByRole('button', { name: /查询$/ }).click()
  await expect(search).toBeHidden()
  const row = panel.getByRole('row').filter({ hasText: '创建记录' })
  await expect(row).toHaveCount(1)
  await expect(row.getByText('拒绝', { exact: true })).toBeVisible()
  await row.getByRole('button', { name: '详情' }).click()
  const detail = page.getByRole('dialog', { name: '操作详情' })
  await expect(detail.getByText(rejectedId, { exact: true })).toBeVisible()
  await expect(detail.getByText(user.username, { exact: true })).toBeVisible()
  await expect(detail.getByText(/csrf_denied/)).toBeVisible()
  await expect(detail.getByText('must not persist', { exact: true })).toHaveCount(0)
  await detail.getByRole('button', { name: '关闭', exact: true }).filter({ hasText: '关闭' }).click()
  await expect(detail).toBeHidden()
  await page.reload()
  await expect(panel.getByRole('row').filter({ hasText: '创建记录' })).toHaveCount(1)

  await page.setViewportSize({ width: 390, height: 844 })
  await panel.getByText('卡片', { exact: true }).click()
  await expect(panel.getByRole('list', { name: '数据卡片' }).getByText('拒绝')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true)
  if (process.env.STARTER_AUDIT_SCREENSHOT_DIR) await page.screenshot({ path: join(process.env.STARTER_AUDIT_SCREENSHOT_DIR, 'mobile.png') })
  await panel.getByRole('button', { name: '详情' }).click()
  await expect(detail).toBeVisible()
  await detail.getByRole('button', { name: '关闭', exact: true }).filter({ hasText: '关闭' }).click()
  await expect(detail).toBeHidden()
  await panel.getByText('表格', { exact: true }).click()
  await page.setViewportSize({ width: 1440, height: 900 })
  await panel.getByRole('button', { name: /重置$/ }).click()
  await expect(panel.getByText('创建记录', { exact: true }).first()).toBeVisible()
  console.log('PASS browser audit real writes, permission failure, server paging/filters, detail, deep link reload and mobile cards')
}
