import {chromium,expect} from '@playwright/test'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
export async function checkRuntimeBrowser(origin,password,directory){
  const [first,second]=JSON.parse(readFileSync(join(directory,'runtime-browser-input.json'),'utf8'))
  const browser=await chromium.launch({channel:process.env.STARTER_BROWSER_CHANNEL||undefined,headless:true})
  try{
    const page=await browser.newPage({viewport:{width:1440,height:900}})
    await page.goto(origin+'/rental/payment-channel')
    await page.getByLabel('用户名').fill('smoke-admin')
    await page.getByLabel('密码',{exact:true}).fill(password)
    await page.getByRole('button',{name:'登录',exact:true}).click()
    const tab=name=>page.getByRole('tab',{name,exact:true})
    await tab('渠道启停').click()
    await expect(page.getByRole('button',{name:'启用真实收款',exact:true})).toBeDisabled()
    await tab('商户配置').click()
    async function save(input,update=false){
      await page.getByRole('button',{name:update?'更新候选配置':'开始接入微信支付'}).click()
      const dialog=page.getByRole('dialog')
      await dialog.getByLabel('微信支付商户号',{exact:true}).fill(input.mchid)
      await dialog.getByLabel('已授权 AppID',{exact:true}).fill(input.appId)
      await dialog.getByRole('button',{name:'下一步'}).click()
      async function file(label,name,text){
        const chooser=page.waitForEvent('filechooser')
        await dialog.getByRole('button',{name:'选择'+label,exact:true}).click()
        await(await chooser).setFiles({name,mimeType:'application/x-pem-file',buffer:Buffer.from(text)})
      }
      await file('商户 API 证书','apiclient_cert.pem',input.merchantCertificate)
      await file('商户 API 私钥','apiclient_key.pem',input.merchantPrivateKey)
      await dialog.getByLabel('APIv3 密钥',{exact:true}).fill(input.apiV3Key)
      await dialog.getByLabel('微信支付公钥 ID',{exact:true}).fill(input.trustId)
      await file('微信支付公钥','pub_key.pem',input.trustPem)
      await expect(dialog.getByText('已选择新文件，保存后由服务器校验')).toHaveCount(3)
      await dialog.getByRole('button',{name:'下一步'}).click()
      await dialog.getByRole('button',{name:'校验并保存候选配置'}).click()
      await expect(tab('接入诊断')).toHaveAttribute('aria-selected','true')
    }
    async function status(){
      const response=await page.request.get(origin+'/api/rental/payment-channel/runtime')
      expect(response.status()).toBe(200)
      const raw=await response.text()
      expect(raw.includes(first.apiV3Key)||raw.includes(second.apiV3Key)||raw.includes('PRIVATE KEY')).toBe(false)
      return JSON.parse(raw)
    }
    async function diagnose(){
      const run=page.getByRole('button',{name:'运行连接诊断'})
      await expect(run).toBeEnabled({timeout:40000})
      await run.click()
      await expect(page.getByText('微信已返回可信且匹配的签名测试应答；不代表 Native 已开通。',{exact:true})).toBeVisible()
    }
    async function confirm(button,ok){
      await page.getByRole('button',{name:button,exact:true}).click()
      const dialog=page.getByRole('dialog')
      await expect(dialog).toBeVisible()
      await dialog.getByRole('button',{name:ok,exact:true}).click()
      await expect(dialog).toHaveCount(0)
    }
    await save(first)
    await diagnose()
    await tab('渠道启停').click()
    const before=await status()
    expect(before.activationBlock).toBeNull()
    await confirm('启用真实收款','确认启用')
    await expect.poll(async()=>(await status()).accepting).toBe(true)
    const a=await status()
    expect(a.activeVersion).toBe(a.candidateVersion)
    await confirm('暂停新交易','确认暂停')
    await expect.poll(async()=>(await status()).accepting).toBe(false)
    await page.reload();await tab('渠道启停').click()
    await expect(page.getByRole('button',{name:'恢复新交易',exact:true})).toBeEnabled()
    await confirm('恢复新交易','确认启用')
    await expect.poll(async()=>(await status()).accepting).toBe(true)
    await tab('商户配置').click()
    await save(second,true)
    await diagnose()
    await tab('渠道启停').click()
    await confirm('启用新版本','确认启用')
    const b=await status()
    expect(b.accepting).toBe(true)
    expect(b.activeVersion).toBe(b.candidateVersion)
    expect(b.activeVersion).not.toBe(a.activeVersion)
    await confirm('暂停新交易','确认暂停')
    await expect.poll(async()=>(await status()).accepting).toBe(false)
    await page.setViewportSize({width:390,height:844})
    await expect(page.getByRole('button',{name:'恢复新交易',exact:true})).toBeVisible()
    console.log('PASS managed runtime real browser: candidate diagnosis, explicit enable, pause/resume, refresh persistence, new version, narrow viewport, no external network or money')
  }finally{await browser.close()}
}
