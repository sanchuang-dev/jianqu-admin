import { expect,it } from 'vitest'
import { randomBytes,randomUUID } from 'node:crypto'
import { mkdtempSync,writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { serve } from '@hono/node-server'
import { devicePairingSchema,deviceEnrollSchema,paymentChannelStatusSchema,paymentRuntimeSchema,paymentDiagnosisSchema,rentalOrderSchema,sessionSchema } from '@starter/contracts'
import { loadConfig } from '../src/config.js'
import { openDatabase,databaseFor } from '../src/db/client.js'
import { bootstrapAdmin } from '../src/auth/bootstrap.js'
import { createApp } from '../src/app.js'
import { prepareOrder, latestIntent } from '../src/rental/service.js'
import { managedFixture } from './fixtures/payment-runtime-fixture.mjs'

it('managed runtime gates, pauses and rotates exact credential versions through actual HTTP and persistent SQLite',async()=>{
  if(!process.env.STARTER_TEST_DIR)throw Error('Use isolated runner')
  const dir=mkdtempSync(join(process.env.STARTER_TEST_DIR,'payment-runtime-')),keyFile=join(dir,'candidate.key')
  const key=randomBytes(32);writeFileSync(keyFile,key,{mode:0o600})
  const env={NODE_ENV:'production',TRUSTED_ORIGINS:'https://admin.example.invalid',
    DEVICE_API_ENV:'TEST',DEVICE_DB_ID:randomUUID(),DEVICE_PAIRING_KEY:randomBytes(32).toString('hex'),
    DATABASE_PATH:join(dir,'runtime.sqlite'),RENTAL_WECHAT_CANDIDATE_KEY_FILE:keyFile,
    RENTAL_WECHAT_MANAGED:'1',RENTAL_WECHAT_NATIVE_ENABLED:'1',RENTAL_WECHAT_DIAGNOSTICS_ENABLED:'1'}
  expect(()=>loadConfig({...env,RENTAL_TEST_SIMULATED:'1'})).toThrow(/non-simulated/)
  expect(()=>loadConfig({...env,RENTAL_WECHAT_MANAGED:'0'})).toThrow(/requires merchant credentials/)
  const config=loadConfig(env),fixture=managedFixture(),first=fixture.candidate(),second=fixture.candidate()
  let client=await openDatabase(config),server:ReturnType<typeof serve>|undefined,origin=''
  async function start(){
    const app=createApp(client,config,fixture.fetcher)
    server=serve({fetch:app.fetch,hostname:'127.0.0.1',port:0})
    if(!server.listening)await new Promise<void>(resolve=>server!.once('listening',resolve))
    const address=server.address();if(!address||typeof address==='string')throw Error('No listener')
    origin='http://127.0.0.1:'+address.port
  }
  async function stop(){
    if(server)await new Promise<void>(resolve=>server!.close(()=>resolve()))
    server=undefined;client.close()
  }
  try{
    const password='fixture-'+randomUUID()
    await bootstrapAdmin(databaseFor(client),{username:'runtime-admin',password});await start()
    const req=(path:string,method='GET',body?:unknown,headers:Record<string,string>={})=>fetch(origin+path,{method,
      headers:{origin:config.trustedOrigins[0]!,...headers,...(body===undefined?{}:{'content-type':'application/json'})},
      ...(body===undefined?{}:{body:JSON.stringify(body)})})
    async function login(username:string){
      const r=await req('/auth/login','POST',{username,password});expect(r.status).toBe(200)
      return {cookie:r.headers.get('set-cookie')!.split(';')[0]!, 'x-csrf-token':sessionSchema.parse(await r.json()).csrfToken}
    }
    const auth=await login('runtime-admin')
    const route='/rental/payment-channel',runtime=route+'/runtime',diagnosis=route+'/diagnosis'
    const status=async()=>paymentRuntimeSchema.parse(await(await req(runtime,'GET',undefined,auth)).json())
    const act=(body:unknown,headers=auth)=>req(runtime,'POST',body,headers)
    const activate=(version:string,revision:number)=>({action:'activate',version,revision,confirmed:true})
    const pause=(revision:number)=>({action:'pause',revision,confirmed:true})
    const save=async(input:unknown)=>{const r=await req(route,'POST',input,auth);expect(r.status).toBe(201);return paymentChannelStatusSchema.parse(await r.json()).candidate!.version}
    const diagnose=async(version:string)=>{const r=await req(diagnosis,'POST',{version},auth);expect(r.status).toBe(200);expect(paymentDiagnosisSchema.parse(await r.json()).remote?.echo.outcome).toBe('verified')}
    expect((await req(runtime)).status).toBe(401)
    expect(await status()).toMatchObject({mode:'managed',accepting:false,revision:0,activationBlock:'no_candidate'})
    expect((await req('/accounts','POST',{username:'runtime-operator',password,role:'operator',nickname:null,avatarUrl:null},auth)).status).toBe(201)
    const operator=await login('runtime-operator')
    const a=await save(first.input)
    expect((await act(activate(a,0),operator)).status).toBe(403)
    expect((await act(activate(a,0),{...auth,'x-csrf-token':'invalid'})).status).toBe(403)
    expect((await act({...activate(a,0),confirmed:false})).status).toBe(400)
    expect((await act(activate(a,0))).status).not.toBe(200)
    await diagnose(a)
    const disabled=createApp(client,{...config,nativeEnabled:false},fixture.fetcher)
    expect((await disabled.request(runtime,{method:'POST',headers:{...auth,origin:config.trustedOrigins[0]!,'content-type':'application/json'},body:JSON.stringify(activate(a,0))})).status).not.toBe(200)
    const activation=await Promise.all([act(activate(a,0)),act(activate(a,0))])
    expect(activation.map(r=>r.status).sort()).toEqual([200,409])
    expect(await status()).toMatchObject({activeVersion:a,accepting:true,revision:1})
    const device=await req('/devices','POST',{assetCode:'MANAGED-FIXTURE',displayName:'隔离测试'},auth)
    expect(device.status).toBe(201)
    const deviceId=(await device.json() as {deviceId:string}).deviceId
    const pairing=devicePairingSchema.parse(await(await req('/devices/'+deviceId+'/pairing-code','POST',undefined,auth)).json())
    const enrolled=await req('/device/v1/enroll','POST',{pairingCode:pairing.pairingCode,installationId:randomUUID()},{'X-Jianqu-Environment':'TEST'})
    expect(enrolled.status).toBe(201)
    const deviceAuth={'X-Jianqu-Environment':'TEST',Authorization:'Bearer '+deviceEnrollSchema.parse(await enrolled.json()).deviceToken}
    const plan=await req('/rental/plans','POST',{code:'MANAGED-MONTH',name:'月租',termMonths:1,amountCents:18000},auth)
    expect(plan.status).toBe(201)
    const planId=(await plan.json() as {planId:string}).planId
    expect((await req('/rental/plans/'+planId+'/status','PUT',{status:'published'},auth)).status).toBe(200)
    const create=(idempotencyKey=randomUUID())=>req('/device/v1/rental-orders','POST',{planId,idempotencyKey},deviceAuth)
    const orderKey=randomUUID(),created=await create(orderKey);expect(created.status).toBe(201)
    const order=rentalOrderSchema.parse(await created.json()),intent=(await latestIntent(databaseFor(client),order.orderId))!
    expect(intent.credentialVersion).toBe(a);expect(fixture.submits).toBe(1)
    const trade=fixture.trades.get(intent.outTradeNo!)!
    expect((await act(pause(1))).status).toBe(200)
    expect(await status()).toMatchObject({accepting:false,pending:1,revision:2})
    expect((await create()).status).not.toBe(201)
    const replay=await create(orderKey);expect(replay.status).toBe(200)
    expect(rentalOrderSchema.parse(await replay.json()).orderId).toBe(order.orderId)
    expect(fixture.submits).toBe(1)
    const b=await save({...second.input,baseVersion:a})
    await client.execute('UPDATE payment_diagnosis SET started_at=0')
    await diagnose(b)
    expect(await status()).toMatchObject({activeVersion:a,candidateVersion:b,activationBlock:'pending_orders'})
    expect((await act(activate(b,2))).status).not.toBe(200)
    trade.state='SUCCESS'
    const old=fixture.notice(trade)
    const notify=(n:{body:string,headers:Record<string,string>})=>fetch(origin+'/payments/wechat/notify',{method:'POST',body:n.body,headers:n.headers})
    const [noticeResult,poll]=await Promise.all([notify(old),req('/device/v1/rental-orders/'+order.orderId,'GET',undefined,deviceAuth)])
    expect(noticeResult.status).toBe(204);expect(poll.status).toBe(200)
    expect((await notify(old)).status).toBe(204)
    expect((await client.execute('SELECT count(*) AS n FROM rental_leases')).rows[0]?.n).toBe(1)
    expect(await status()).toMatchObject({activeVersion:a,accepting:false,pending:0,activationBlock:null})
    const result=await client.execute('SELECT result FROM payment_diagnosis')
    const fresh=JSON.parse(String(result.rows[0]!.result))
    await client.execute({sql:'UPDATE payment_diagnosis SET result=?',args:[JSON.stringify({...fresh,checkedAt:Date.now()-7200000})]})
    expect(await status()).toMatchObject({activationBlock:'diagnosis_required'})
    expect((await act(activate(b,2))).status).not.toBe(200)
    await client.execute({sql:'UPDATE payment_diagnosis SET result=?',args:[JSON.stringify(fresh)]})
    expect((await act(activate(b,2))).status).toBe(200)
    expect(await status()).toMatchObject({activeVersion:b,accepting:true,revision:3})
    expect((await notify(fixture.notice(trade,second))).status).toBe(409)
    expect((await notify(old)).status).toBe(204)
    const next=await create();expect(next.status).toBe(201)
    const secondOrder=rentalOrderSchema.parse(await next.json()),secondIntent=(await latestIntent(databaseFor(client),secondOrder.orderId))!
    expect(secondIntent.credentialVersion).toBe(b)
    expect(fixture.submits).toBe(2)
    await stop();client=await openDatabase(config);await start()
    expect(await status()).toMatchObject({activeVersion:b,accepting:true,pending:1,revision:3})
    expect((await act(pause(3))).status).toBe(200)
    const closed=await req('/device/v1/rental-orders/'+secondOrder.orderId+'/cancel','POST',undefined,deviceAuth)
    expect(closed.status).toBe(200)
    expect(rentalOrderSchema.parse(await closed.json()).orderState).toBe('closed')
    expect(await status()).toMatchObject({activeVersion:b,accepting:false,pending:0,revision:4})
    expect((await client.execute('SELECT count(*) AS n FROM rental_leases')).rows[0]?.n).toBe(1)
    expect((await client.execute('SELECT count(*) AS n FROM lease_grants')).rows[0]?.n).toBe(1)
    await expect(client.execute({sql:'UPDATE payment_intents SET credential_version=? WHERE id=?',args:[b,intent.id]})).rejects.toThrow()
    expect((await act(activate(b,4))).status).toBe(200)
    writeFileSync(keyFile,randomBytes(32),{mode:0o600})
    expect(await status()).toMatchObject({accepting:false,activationBlock:'storage'})
    expect((await create()).status).not.toBe(201)
    writeFileSync(keyFile,key,{mode:0o600})
    expect(await status()).toMatchObject({accepting:true,activeVersion:b})
    const other=fixture.candidate()
    const c=await save({...other.input,mchid:'1900000099',baseVersion:b})
    expect(await status()).toMatchObject({candidateVersion:c,activeVersion:b,activationBlock:'merchant_changed'})
    expect((await act(activate(c,5))).status).not.toBe(200)
    const audit=JSON.stringify((await client.execute("SELECT * FROM audit_events WHERE action='payment_channel.runtime_change'")).rows)
    expect(audit.includes(first.input.apiV3Key)).toBe(false)
    expect(audit.includes(second.input.apiV3Key)).toBe(false)
    expect(audit.includes('PRIVATE KEY')).toBe(false)
    const legacy=await prepareOrder(databaseFor(client),config,deviceId,{planId,idempotencyKey:randomUUID()},randomUUID(),{channel:'wechat_native',appId:first.input.appId,mchid:first.input.mchid})
    expect(legacy.ok).toBe(true)
    expect(await status()).toMatchObject({activationBlock:'legacy_orders'})
    expect(fixture.submits).toBe(2)
  }finally{await stop()}
},30000)
