import { expect, it } from 'vitest'
import { randomBytes, randomUUID, createPrivateKey, createPublicKey } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { serve } from '@hono/node-server'
import { paymentChannelStatusSchema, paymentDiagnosisSchema, sessionSchema } from '@starter/contracts'
import { loadConfig } from '../src/config.js'
import { openDatabase, databaseFor } from '../src/db/client.js'
import { bootstrapAdmin } from '../src/auth/bootstrap.js'
import { createApp } from '../src/app.js'
import { localDiagnosis } from '../src/wechat-pay/candidate-diagnosis.js'
import { validateCandidate } from '../src/wechat-pay/candidate-credentials.js'
import { NativeProtocol } from '../src/wechat-pay/native-protocol.js'
import { diagnosisFixture } from './fixtures/payment-diagnosis-fixture.mjs'

it('official echo verifies request, response and challenge; never trusts unsigned errors or performs a transaction', async () => {
  const f=diagnosisFixture(), input=f.input
  const now=Date.now(), candidate=validateCandidate(input,null,randomUUID(),now)
  expect(localDiagnosis(candidate,now)).toMatchObject({valid:true,merchantExpiring:true})
  expect(localDiagnosis(candidate,now+2*86400000)).toMatchObject({valid:false,field:'merchantCertificate'})
  const protocol=new NativeProtocol({appId:input.appId,mchid:input.mchid,merchantSerial:'012345',
    merchantPrivateKey:createPrivateKey(input.merchantPrivateKey),trust:new Map([[input.trustId,createPublicKey(input.trustPem)]]),
    apiV3Key:Buffer.from(input.apiV3Key),notifyUrl:'https://example.invalid/notify'},f.fetcher)
  const probe=()=>protocol.diagnoseSignature(input.trustId,new AbortController().signal)
  expect(await probe()).toMatchObject({outcome:'verified',httpStatus:200,code:null,requestId:'diagnosis-fixture-request'})
  f.setMode('permission')
  expect(await probe()).toMatchObject({outcome:'provider_error',httpStatus:403,code:'NO_AUTH'})
  f.setMode('unsigned')
  expect(await probe()).toMatchObject({outcome:'untrusted',httpStatus:403,code:null})
  f.setMode('bad_signature')
  expect(await probe()).toMatchObject({outcome:'untrusted',httpStatus:403,code:null})
  f.setMode('wrong_echo')
  expect(await probe()).toMatchObject({outcome:'unexpected_echo',code:null})
  f.setMode('network_error')
  expect(await probe()).toMatchObject({outcome:'network_error',httpStatus:null})
  f.setMode('timeout')
  expect(await probe()).toMatchObject({outcome:'timeout',httpStatus:null})
  expect(f.calls).toBe(7)
}, 20000)

it('real HTTP + SQLite diagnostics enforce version, authorization, cooldown and immutable order state', async () => {
  if(!process.env.STARTER_TEST_DIR) throw Error('Use isolated runner')
  const dir=mkdtempSync(join(process.env.STARTER_TEST_DIR,'pay-diagnosis-'))
  const keyFile=join(dir,'candidate.key')
  writeFileSync(keyFile,randomBytes(32),{mode:0o600})
  const config=loadConfig({NODE_ENV:'test',DEVICE_API_ENV:'TEST',DEVICE_DB_ID:randomUUID(),
    DEVICE_PAIRING_KEY:randomBytes(32).toString('hex'),DATABASE_PATH:join(dir,'test.sqlite'),
    RENTAL_WECHAT_CANDIDATE_KEY_FILE:keyFile,RENTAL_TEST_SIMULATED:'1',RENTAL_WECHAT_DIAGNOSTICS_ENABLED:'1'})
  const f=diagnosisFixture(), db=await openDatabase(config)
  const app=createApp(db,config,f.fetcher)
  const server=serve({fetch:app.fetch,hostname:'127.0.0.1',port:0})
  let release:()=>void=()=>{}
  try {
    if(!server.listening) await new Promise<void>(resolve=>server.once('listening',resolve))
    const address=server.address()
    if(!address||typeof address==='string') throw Error('No listener')
    const origin='http://127.0.0.1:'+address.port
    const request=(path:string,method='GET',body?:unknown,headers:Record<string,string>={})=>fetch(origin+path,{
      method,headers:{origin:config.trustedOrigins[0]!,...headers,...(body===undefined?{}:{'content-type':'application/json'})},
      ...(body===undefined?{}:{body:JSON.stringify(body)})})
    const candidateRoute='/rental/payment-channel', route=candidateRoute+'/diagnosis'
    const password='test-only-'+randomUUID()
    await bootstrapAdmin(databaseFor(db),{username:'diag-admin',password})
    const login=async(username:string)=>{
      const response=await request('/auth/login','POST',{username,password})
      expect(response.status).toBe(200)
      return {cookie:response.headers.get('set-cookie')!.split(';')[0]!, 'x-csrf-token':sessionSchema.parse(await response.json()).csrfToken}
    }
    const auth=await login('diag-admin')
    expect((await request(route)).status).toBe(401)
    expect((await request(route,'GET',undefined,auth)).status).toBe(404)
    const head=await request('/payments/wechat/notify','HEAD')
    expect(head.status).toBe(204)
    expect(head.headers.get('X-Jianqu-Notify-Probe')).toBe('v1-TEST')
    expect((await request('/payments/wechat/notify')).status).toBe(404)
    expect((await request('/accounts','POST',{username:'diag-operator',password,role:'operator',nickname:null,avatarUrl:null},auth)).status).toBe(201)
    const operator=await login('diag-operator')
    expect((await request(route,'GET',undefined,operator)).status).toBe(403)
    const save=await request(candidateRoute,'POST',f.input,auth)
    expect(save.status).toBe(201)
    const v=paymentChannelStatusSchema.parse(await save.json()).candidate!.version
    expect((await request(route,'POST',{version:v},operator)).status).toBe(403)
    expect((await request(route,'POST',{version:v},{cookie:auth.cookie})).status).toBe(403)
    expect((await request(route,'POST',{version:v,url:'https://example.invalid'},auth)).status).toBe(400)
    expect((await request(route,'POST',{version:randomUUID()},auth)).status).toBe(409)
    const disabled=createApp(db,{...config,diagnosticsEnabled:false},f.fetcher)
    const denied=await disabled.request(route,{method:'POST',headers:{...auth,origin:config.trustedOrigins[0]!,'content-type':'application/json'},body:JSON.stringify({version:v})})
    expect(denied.status).toBe(403)
    const local=paymentDiagnosisSchema.parse(await (await request(route,'GET',undefined,auth)).json())
    expect(local).toMatchObject({version:v,local:{valid:true},remoteAllowed:true,remote:null})
    expect(f.calls).toBe(0)
    const results=await Promise.all([request(route,'POST',{version:v},auth),request(route,'POST',{version:v},auth)])
    expect(results.map(r=>r.status).sort()).toEqual([200,429])
    const success=results.find(r=>r.status===200)!
    const raw=await success.text()
    expect(raw.includes(f.input.apiV3Key)).toBe(false)
    expect(raw.includes('PRIVATE KEY')).toBe(false)
    const diagnosis=paymentDiagnosisSchema.parse(JSON.parse(raw))
    expect(diagnosis.remote).toMatchObject({version:v,echo:{outcome:'verified'},callback:{outcome:'route_reachable'}})
    expect(f.calls).toBe(2)
    expect((await request(route,'POST',{version:v},auth)).status).toBe(429)
    // Candidate updates invalidate remote evidence immediately, even during the cooldown.
    const edit={baseVersion:v,mchid:f.input.mchid,appId:f.input.appId,trustMode:f.input.trustMode}
    const changed=await request(candidateRoute,'POST',edit,auth)
    expect(changed.status).toBe(201)
    const v2=paymentChannelStatusSchema.parse(await changed.json()).candidate!.version
    expect(paymentDiagnosisSchema.parse(await(await request(route,'GET',undefined,auth)).json())).toMatchObject({version:v2,remote:null})
    expect((await request(route,'POST',{version:v2},auth)).status).toBe(429)
    // Release the time window only in this isolated fixture. While provider I/O is pending,
    // another candidate save must complete without waiting, and the stale result is discarded.
    await db.execute('UPDATE payment_diagnosis SET started_at=0')
    f.hold(new Promise<void>(resolve=>{release=resolve}))
    const pending=request(route,'POST',{version:v2},auth)
    for(let i=0;i<80&&f.calls<4;i++) await new Promise(r=>setTimeout(r,25))
    expect(f.calls).toBe(4)
    const v3Response=await request(candidateRoute,'POST',{...edit,baseVersion:v2},auth)
    expect(v3Response.status).toBe(201)
    const v3=paymentChannelStatusSchema.parse(await v3Response.json()).candidate!.version
    release()
    expect((await pending).status).toBe(409)
    expect(paymentDiagnosisSchema.parse(await(await request(route,'GET',undefined,auth)).json())).toMatchObject({version:v3,remote:null})
    await db.execute('UPDATE payment_diagnosis SET started_at=0')
    f.setMode('permission')
    f.setCallback('https_only')
    const failure=await request(route,'POST',{version:v3},auth)
    expect(failure.status).toBe(200)
    const failureText=await failure.text()
    expect(failureText.includes('DO_NOT_COPY_PROVIDER_BODY')).toBe(false)
    expect(paymentDiagnosisSchema.parse(JSON.parse(failureText)).remote).toMatchObject({echo:{outcome:'provider_error',code:'NO_AUTH'},callback:{outcome:'https_only'}})
    const rows=JSON.stringify((await db.execute('SELECT * FROM payment_diagnosis')).rows)
    expect(rows.includes(f.input.apiV3Key)).toBe(false)
    expect(rows.includes('PRIVATE KEY')).toBe(false)
    expect(rows.includes('DO_NOT_COPY_PROVIDER_BODY')).toBe(false)
    const audits=await db.execute("SELECT * FROM audit_events WHERE action='payment_channel.diagnose' AND outcome='success'")
    expect(audits.rows).toHaveLength(3)
    expect(JSON.stringify(audits.rows).includes(f.input.apiV3Key)).toBe(false)
    expect((await db.execute('SELECT count(*) AS count FROM rental_orders')).rows[0]?.count).toBe(0)
    const status=paymentChannelStatusSchema.parse(await(await request(candidateRoute,'GET',undefined,auth)).json())
    expect(status).toMatchObject({simulated:true,nativeEnabled:false,nativeConfigured:false})
  } finally {
    release()
    await new Promise<void>(resolve=>server.close(()=>resolve()))
    db.close()
  }
},30000)
