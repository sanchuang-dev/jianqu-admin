import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, expect } from '@playwright/test'

const nodeName = 'Windows 工作机'
const desktop = { width: 1440, height: 900 }
const button = (root, name) => root.getByRole('button', { name, exact: true })

export async function computeBrowser(origin, password, artifacts) {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.COMPUTE_CHROME })
  const close = () => browser.close()
  const errors = []
  async function login(username) {
    const page = await browser.newPage({ viewport: desktop })
    page.setDefaultTimeout(30000)
    page.on('pageerror', () => errors.push('browser error'))
    await page.goto(origin + '/compute')
    await page.getByLabel('用户名').fill(username)
    await page.getByLabel('密码', { exact: true }).fill(password)
    await button(page, '登录').click()
    return page
  }

  try {
    const operator = await login('smoke-operator')
    await operator.getByText('没有访问权限', { exact: true }).waitFor()
    expect((await operator.request.get(origin + '/api/compute')).status()).toBe(403)
    await operator.close()

    const page = await login('smoke-admin')
    await page.getByRole('heading', { name: '计算资源' }).waitFor()
    await button(page, '接入节点').click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('节点名称').fill(nodeName)
    await button(dialog, '生成接入码').click()
    let code
    try {
      code = await dialog.getByLabel('一次性接入码').inputValue()
      if (!code) throw new Error()
      await button(dialog, '我已保存').click()
      await dialog.waitFor({ state: 'hidden' })
      if (await page.locator('textarea, input').evaluateAll((items, secret) => items.some(item => item.value === secret), code)) throw Error('Code retained')
    } catch {
      throw new Error('Enrollment dialog did not issue and dismiss its one-time code')
    }

    const row = page.getByRole('row').filter({ hasText: nodeName })
    await row.waitFor()
    const tab = name => page.getByRole('tab', { name, exact: true }).click()
    const capture = async name => {
      await expect(page.getByLabel('一次性接入码')).toHaveCount(0)
      await page.screenshot({ path: join(artifacts, 'compute-' + name + '.png') })
    }
    async function approve(expected) {
      await button(row, '审批').click()
      await dialog.getByText('证书指纹', { exact: true }).waitFor()
      const info = await (await page.request.get(origin + '/api/compute')).json()
      const fingerprint = info.nodes.find(node => node.name === nodeName)?.fingerprint
      if (!fingerprint || fingerprint !== expected) throw new Error('Missing approval fingerprint')
      await dialog.getByText(fingerprint, { exact: true }).waitFor()
      await button(dialog, '确认批准').click()
      await button(row, '暂停').waitFor()
      return fingerprint
    }
    async function pause() {
      await button(row, '暂停').click()
      await row.getByText('已暂停', { exact: true }).waitFor()
    }
    async function resume() {
      await button(row, '恢复').click()
      await button(row, '暂停').waitFor()
    }
    async function revoke(beforeConfirm) {
      await button(row, '更多操作').click()
      await page.getByRole('menuitem', { name: '撤销', exact: true }).click()
      const confirm = button(dialog, '确认撤销')
      await confirm.waitFor()
      await beforeConfirm()
      await confirm.click()
      await row.getByText('已撤销', { exact: true }).waitFor()
      expect(errors).toHaveLength(0)
    }
    async function screenshots() {
      await mkdir(artifacts, { recursive: true })
      await tab('计算节点')
      await button(page, '刷新').click()
      await row.getByText('已就绪', { exact: true }).waitFor()
      await capture('desktop')
      await page.setViewportSize({ width: 390, height: 844 })
      await row.getByText('已就绪', { exact: true }).waitFor()
      await expect(page.getByRole('columnheader', { name: '节点名称' })).toHaveCount(0)
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      await capture('mobile')
      await page.setViewportSize(desktop)
      await tab('服务绑定')
      await page.getByRole('row').filter({ hasText: nodeName }).first().waitFor()
      await capture('services')
      await tab('近期任务')
      await page.getByText('已完成', { exact: true }).first().waitFor()
      await capture('jobs')
      await tab('计算节点')
      expect(errors).toHaveLength(0)
    }
    return { code, approve, pause, resume, revoke, screenshots, close }
  } catch (error) {
    await close()
    throw error
  }
}
