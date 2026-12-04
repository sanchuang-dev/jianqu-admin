import { expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'

// Called only by the isolated browser smoke suite with its temporary account.
export async function checkAccountsBrowser(page, origin, password, isolatedRoute) {
  const username = 'test-operator'
  const next = 'smoke-only-' + randomUUID()
  await page.getByRole('menuitem', { name: '账户管理', exact: true }).click()
  await expect(page.getByRole('heading', { name: '账户管理' })).toBeVisible()
  const dialog = page.getByRole('dialog')
  await page.getByRole('button', { name: '新建账户', exact: true }).click()
  await dialog.getByLabel('账号', { exact: true }).fill(username)
  await dialog.getByLabel('昵称', { exact: true }).fill('运营测试')
  await dialog.getByLabel('初始密码', { exact: true }).fill(password)
  await dialog.getByRole('button', { name: '保存', exact: true }).click()
  await expect(dialog).toBeHidden()
  const row = page.getByRole('row').filter({ hasText: username })
  await expect(row.getByText('运营员', { exact: true })).toBeVisible()
  await row.getByRole('button', { name: '编辑', exact: true }).click()
  await expect(dialog.getByText('编辑账户', { exact: true })).toBeVisible()
  await dialog.getByLabel('昵称', { exact: true }).fill('已编辑')
  await dialog.getByRole('button', { name: '保存', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(row.getByText('已编辑', { exact: true })).toBeVisible()
  for (const action of ['停用', '启用']) {
    await row.getByRole('button', { name: '更多操作' }).click()
    await page.getByRole('menuitem', { name: action, exact: true }).click()
    await page.getByRole('dialog').getByRole('button', { name: action, exact: true }).click()
    await expect(dialog).toBeHidden()
    await expect(row.getByText(action, { exact: true })).toBeVisible()
  }
  await row.getByRole('button', { name: '重置密码', exact: true }).click()
  await dialog.getByLabel('新密码', { exact: true }).fill(next)
  await dialog.getByRole('button', { name: '保存', exact: true }).click()
  await expect(dialog).toBeHidden()

  // A separate browser context preserves the administrator session for the rest
  // of the smoke test; every login uses credentials created inside the test DB.
  const operator = await page.context().browser().newPage({ viewport: { width: 1440, height: 900 } })
  try {
    // Preserve the isolated API routing if the test uses a temporary HTTP server.
    if (isolatedRoute) await operator.route('**/api/**', isolatedRoute)
    await operator.goto(origin)
    await operator.getByLabel('用户名').fill(username)
    await operator.getByLabel('密码', { exact: true }).fill(next)
    await operator.getByRole('button', { name: '登录', exact: true }).click()
    await expect(operator.getByRole('heading', { name: '工作台' })).toBeVisible()
    await expect(operator.getByRole('menuitem', { name: '账户管理', exact: true })).toHaveCount(0)
    await expect(operator.getByRole('menuitem', { name: '操作日志', exact: true })).toHaveCount(0)
    await operator.getByRole('button', { name: '账户菜单：' + username }).click()
    await operator.getByRole('menuitem', { name: '个人资料', exact: true }).click()
    await expect(operator.getByRole('heading', { name: '个人资料' })).toBeVisible()
    await operator.getByLabel('昵称', { exact: true }).fill('自己的昵称')
    await operator.getByRole('button', { name: '保存资料', exact: true }).click()
    await expect(operator.getByText('资料已保存', { exact: true })).toBeVisible()
    await operator.getByLabel('当前密码', { exact: true }).fill(next)
    await operator.getByLabel('新密码', { exact: true }).fill(password)
    await operator.getByLabel('确认新密码', { exact: true }).fill(password)
    await operator.getByRole('button', { name: '修改密码', exact: true }).click()
    await expect(operator.getByRole('heading', { name: '管理后台' })).toBeVisible()
    await operator.getByLabel('用户名').fill(username)
    await operator.getByLabel('密码', { exact: true }).fill(password)
    await operator.getByRole('button', { name: '登录', exact: true }).click()
    await expect(operator.getByRole('heading', { name: '个人资料' })).toBeVisible()
    await operator.goto(origin + '/system/accounts')
    await expect(operator.getByText('没有访问权限', { exact: true })).toBeVisible()
  } finally { await operator.close() }
  console.log('PASS browser account create/edit/status/reset, operator profile/password and access boundaries')
}
