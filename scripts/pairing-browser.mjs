import { checkVoiceGrantBrowser } from './voice-grant-browser.mjs'
import { expect } from '@playwright/test'

// Ant Design may insert spacing between two Chinese characters in buttons.
// Match the same accessible label regardless of that presentation detail.

export async function checkPairingBrowser(page, origin) {
  await page.goto(origin + '/devices?search=PAIR-BROWSER-001')
  const panel=page.getByRole('region',{name:'设备列表'})
  await panel.getByRole('button',{name:'登记设备'}).click()
  const editor=page.getByRole('dialog',{name:'登记设备'})
  await editor.getByLabel('运营编号',{exact:true}).fill('PAIR-BROWSER-001')
  await editor.getByLabel('设备名称',{exact:true}).fill('真实配对验收')
  await editor.getByRole('button',{name: /^保\s*存$/}).click()
  await expect(editor).toBeHidden()
  const row=panel.getByRole('row').filter({hasText:'PAIR-BROWSER-001'})
  await expect(row.getByText('未配对',{exact:true})).toBeVisible()
  await row.getByRole('button',{name: /^详\s*情$/}).click()
  const detail=page.getByRole('dialog',{name:'设备详情'})
  await detail.getByRole('button',{name:'签发配对码'}).click()
  const confirmation=page.getByRole('dialog',{name:'签发配对码？'})
  await confirmation.getByRole('button',{name: /^签\s*发$/}).click()
  const codeDialog=page.getByRole('dialog',{name:'一次性配对码'})
  await expect(codeDialog).toBeVisible()
  const code=(await codeDialog.locator('h3').innerText()).match(/[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{4}(?:-[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{4}){2}/)?.[0]
  if(!code)throw new Error('Pairing code not rendered')
  await codeDialog.getByRole('button',{name: /^关\s*闭$/}).filter({hasText:/关\s*闭/}).click()
  await expect(codeDialog).toBeHidden()
  const device=(await (await page.request.get(origin+'/api/devices?search=PAIR-BROWSER-001')).json()).rows[0]
  const {randomUUID}=await import('node:crypto')
  const enrollment=await page.request.post(origin+'/api/device/v1/enroll',{headers:{'X-Jianqu-Environment':'TEST'},data:{pairingCode:code,installationId:randomUUID()}})
  expect(enrollment.status()).toBe(201)
  const registered=await enrollment.json()
  expect(registered.deviceId).toBe(device.deviceId)
  const bearer={'X-Jianqu-Environment':'TEST',Authorization:'Bearer '+registered.deviceToken}
  const admission=await page.request.get(origin+'/api/device/v1/admission',{headers:bearer})
  expect(admission.status()).toBe(200)
  expect((await admission.json()).accessState).toBe('NOT_RENTED')
  await page.reload()
  await expect(row.getByText('已配对',{exact:true})).toBeVisible()
  await row.getByRole('button',{name: /^详\s*情$/}).click()
  await expect(detail.getByRole('button',{name:'签发配对码'})).toHaveCount(0)
  await checkVoiceGrantBrowser(page, origin, detail, row, bearer)
  await detail.getByRole('button',{name:'撤销配对',exact:true}).click()
  const revoke=page.getByRole('dialog',{name:'撤销设备配对？'})
  await revoke.getByRole('button',{name: /^撤\s*销$/}).click()
  await expect(revoke).toBeHidden()
  await expect(detail.getByRole('button',{name:'签发配对码'})).toBeVisible()
  const denied=await page.request.get(origin+'/api/device/v1/admission',{headers:bearer})
  expect(denied.status()).toBe(403)
  expect((await denied.json()).error.code).toBe('device_credential_revoked')
  await detail.getByRole('button',{name:'查看操作日志'}).click()
  const audit=page.getByRole('region',{name:'操作日志列表'})
  await expect(audit.getByText('签发配对码',{exact:true})).toBeVisible()
  await expect(audit.getByText('设备注册',{exact:true})).toBeVisible()
  await expect(audit.getByText('撤销设备配对',{exact:true})).toBeVisible()
  await page.goto(origin+'/devices?search=PAIR-BROWSER-001')
  console.log('PASS browser one-time pairing code, real HTTP enroll/admission, admin reset and security audit')
}
