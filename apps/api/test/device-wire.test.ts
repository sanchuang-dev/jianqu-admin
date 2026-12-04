import { describe, expect, it, vi } from 'vitest'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { serve } from '@hono/node-server'
import { deviceSchema, devicePairingSchema, deviceEnrollSchema, deviceAdmissionSchema, sessionSchema } from '@starter/contracts'
import { loadConfig } from '../src/config.js'
import { openDatabase, databaseFor } from '../src/db/client.js'
import { bootstrapAdmin } from '../src/auth/bootstrap.js'
import { createApp } from '../src/app.js'

describe('DEVICE-01C real HTTP device pairing lifecycle',()=>{
  it('enforces environment, authentication, one-shot enrollment, audit rollback, revocation and persistent rate limits',async()=>{
    if(!process.env.STARTER_TEST_DIR)throw new Error('Use isolated test runner')
    const dir=mkdtempSync(join(process.env.STARTER_TEST_DIR,'wire-'))
    const config=loadConfig({NODE_ENV:'test',DATABASE_PATH:join(dir,'test.sqlite'),DEVICE_API_ENV:'TEST',DEVICE_DB_ID:randomUUID(),DEVICE_PAIRING_KEY:randomBytes(32).toString('hex')})
    let db=await openDatabase(config)
    let server:ReturnType<typeof serve>|undefined
    let origin=''
    async function start(){
      const app=createApp(db,config)
      server=serve({fetch:app.fetch,hostname:'127.0.0.1',port:0})
      if(!server.listening)await new Promise<void>(resolve=>server!.once('listening',resolve))
      const addr=server.address()
      if(!addr||typeof addr==='string')throw new Error('HTTP listener missing')
      origin='http://127.0.0.1:'+addr.port
    }
    async function stop(){if(server)await new Promise<void>((resolve,reject)=>server!.close(err=>err?reject(err):resolve()));server=undefined;db.close()}
    const trusted=config.trustedOrigins[0]!
    const request=(path:string,method='GET',headers:Record<string,string>={},body?:unknown)=>fetch(origin+path,{method,headers:{...headers,...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)}),redirect:'manual'})
    const error=async(r:Response,status:number,code:string)=>{
      expect(r.status).toBe(status);const b=await r.json() as {error:{code:string;requestId:string}}
      expect(b.error.code).toBe(code);expect(b.error.requestId).toBe(r.headers.get('x-request-id'))
      if(code.startsWith('device_')||code==='environment_mismatch'||code==='pairing_code_invalid'||code==='rate_limited')expect(r.headers.get('cache-control')).toBe('no-store')
    }
    const test={'X-Jianqu-Environment':'TEST'}
    const wire=(code:string,headers=test)=>request('/device/v1/enroll','POST',headers,{pairingCode:code,installationId:randomUUID()})
    try{
      const password='test-only-'+randomUUID()
      await bootstrapAdmin(databaseFor(db),{username:'pairing-admin',password})
      await start()
      const login=await request('/auth/login','POST',{origin:trusted},{username:'pairing-admin',password})
      expect(login.status).toBe(200)
      const auth={origin:trusted,cookie:login.headers.get('set-cookie')!.split(';')[0]!, 'x-csrf-token':sessionSchema.parse(await login.json()).csrfToken}
      const opPassword='test-only-'+randomUUID()
      const account=await request('/accounts','POST',auth,{username:'pairing-operator',password:opPassword,role:'operator',nickname:null,avatarUrl:null})
      expect(account.status).toBe(201)
      const opLogin=await request('/auth/login','POST',{origin:trusted},{username:'pairing-operator',password:opPassword})
      expect(opLogin.status).toBe(200)
      const op={origin:trusted,cookie:opLogin.headers.get('set-cookie')!.split(';')[0]!, 'x-csrf-token':sessionSchema.parse(await opLogin.json()).csrfToken}
      const create=await request('/devices','POST',auth,{assetCode:'WIRE-01',displayName:'Wire'})
      expect(create.status).toBe(201)
      const initial=deviceSchema.parse(await create.json()),id=initial.deviceId,base='/devices/'+id
      expect(initial).toMatchObject({paired:false,pairingAvailable:true,revision:1})
      const issue=()=>request(base+'/pairing-code','POST',auth)
      const revoke=()=>request(base+'/revoke','POST',auth)
      const get=async()=>deviceSchema.parse(await (await request(base,'GET',auth)).json())
      await error(await request(base+'/pairing-code','POST',op),403,'forbidden')
      await error(await request(base+'/revoke','POST',op),403,'forbidden')
      await error(await request(base+'/pairing-code','POST',{cookie:auth.cookie}),403,'csrf_denied')
      const first=devicePairingSchema.parse(await (await issue()).json())
      const secondResponse=await issue();expect(secondResponse.status).toBe(201);expect(secondResponse.headers.get('cache-control')).toBe('no-store')
      const second=devicePairingSchema.parse(await secondResponse.json())
      expect(second.pairingCode).not.toBe(first.pairingCode)
      expect(await get()).toMatchObject({paired:false,pairingCodeExpiresAt:second.expiresAt,revision:3})
      await error(await wire(second.pairingCode,{} as typeof test),400,'invalid_input')
      await error(await wire(second.pairingCode,{'X-Jianqu-Environment':'PROD'}),409,'environment_mismatch')
      const oversized=await request('/device/v1/enroll','POST',{'X-Jianqu-Environment':'PROD'},{pairingCode:'X'.repeat(20000)})
      await error(oversized,409,'environment_mismatch')
      expect((await db.execute('SELECT * FROM device_enroll_limits')).rows).toHaveLength(0)
      await error(await wire(first.pairingCode),401,'pairing_code_invalid')
      await db.execute("CREATE TRIGGER test_wire_audit_failure BEFORE INSERT ON audit_events WHEN NEW.action='device.enroll' BEGIN SELECT RAISE(ABORT,'audit failure'); END")
      await error(await wire(second.pairingCode),500,'internal_error')
      expect(await get()).toMatchObject({paired:false,pairingCodeExpiresAt:second.expiresAt,revision:3})
      await db.execute('DROP TRIGGER test_wire_audit_failure')
      const concurrent=await Promise.all([wire(second.pairingCode),wire(second.pairingCode)])
      expect(concurrent.map(r=>r.status).sort()).toEqual([201,401])
      const success=concurrent.find(r=>r.status===201)!
      const registered=deviceEnrollSchema.parse(await success.json())
      expect(registered).toMatchObject({deviceId:id,environment:'TEST'})
      expect(success.headers.get('cache-control')).toBe('no-store')
      const bearer={...test,Authorization:'Bearer '+registered.deviceToken}
      const check=()=>request('/device/v1/admission','GET',bearer)
      expect(deviceAdmissionSchema.parse(await (await check()).json())).toMatchObject({deviceId:id,accessState:'NOT_RENTED',leaseExpiresAt:null,revision:4})
      await error(await request('/device/v1/admission','GET',{...bearer,'X-Jianqu-Environment':'PROD'}),409,'environment_mismatch')
      await error(await request(base,'GET',bearer),401,'unauthenticated')
      await error(await issue(),409,'conflict')
      expect(await get()).toMatchObject({paired:true,lastPairedAt:registered.serverTime,pairedAt:registered.serverTime,pairingCodeExpiresAt:null})
      expect(JSON.stringify((await db.execute('SELECT * FROM device_credentials')).rows)).not.toContain(registered.deviceToken)
      expect(JSON.stringify((await db.execute('SELECT * FROM device_pairing_codes')).rows)).not.toContain(second.pairingCode)
      expect((await revoke()).status).toBe(204)
      const reset=await get()
      expect(reset).toMatchObject({paired:false,pairedAt:null,revision:5})
      expect(reset.lastRevokedAt).not.toBeNull()
      expect((await revoke()).status).toBe(204)
      expect((await get()).revision).toBe(5)
      await error(await check(),403,'device_credential_revoked')
      expect((await request(base+'/status','PUT',auth,{status:'disabled'})).status).toBe(200)
      await error(await check(),403,'device_disabled')
      expect((await request(base+'/status','PUT',auth,{status:'enabled'})).status).toBe(200)
      await error(await check(),403,'device_credential_revoked')
      const third=devicePairingSchema.parse(await (await issue()).json())
      const again=deviceEnrollSchema.parse(await (await wire(third.pairingCode)).json())
      const fresh={...test,Authorization:'Bearer '+again.deviceToken}
      expect((await request('/device/v1/admission','GET',fresh)).status).toBe(200)
      const log=await request('/system/audit?resourceId='+id,'GET',auth)
      expect(log.status).toBe(200)
      const audit=await log.text()
      expect(audit).toContain('device.enroll');expect(audit).toContain('device.revoke');expect(audit).not.toContain(again.deviceToken);expect(audit).not.toContain(third.pairingCode)
      // Force the same minute's rate count instead of relying on test duration.
      const frozenNow=Date.now()
      vi.spyOn(Date,'now').mockReturnValue(frozenNow)
      const window=Math.floor(frozenNow/60000)
      await db.execute({sql:"UPDATE device_enroll_limits SET window=?,attempts=10 WHERE key LIKE 'source:%'",args:[window]})
      const limited=await wire(third.pairingCode,{...test,'X-Forwarded-For':'203.0.113.2'} as typeof test)
      await error(limited,429,'rate_limited');expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0)
      await stop();db=await openDatabase(config);await start()
      expect((await request('/device/v1/admission','GET',fresh)).status).toBe(200)
      await error(await check(),403,'device_credential_revoked')
      await error(await wire(third.pairingCode),429,'rate_limited')
      await db.execute({sql:"UPDATE device_enroll_limits SET window=?,attempts=120 WHERE key='global'",args:[window]})
      await db.execute("DELETE FROM device_enroll_limits WHERE key LIKE 'source:%'")
      await error(await wire(third.pairingCode),429,'rate_limited')
      expect((await db.execute("SELECT * FROM device_enroll_limits WHERE key LIKE 'source:%'")).rows).toHaveLength(0)
    }finally{vi.restoreAllMocks();await stop()}
  },40000)
  it('uses separate real TEST/PROD-bound files, expires codes and rolls back staff changes on audit failure',async()=>{
    if(!process.env.STARTER_TEST_DIR)throw new Error('Use isolated test runner')
    const dir=mkdtempSync(join(process.env.STARTER_TEST_DIR,'wire-isolation-'))
    const testConfig=loadConfig({NODE_ENV:'test',DATABASE_PATH:join(dir,'test.sqlite'),DEVICE_API_ENV:'TEST',DEVICE_DB_ID:randomUUID(),DEVICE_PAIRING_KEY:randomBytes(32).toString('hex')})
    const prodConfig=loadConfig({NODE_ENV:'production',TRUSTED_ORIGINS:'https://isolated-admin.example.com',DATABASE_PATH:join(dir,'prod-fixture.sqlite'),DEVICE_API_ENV:'PROD',DEVICE_DB_ID:randomUUID(),DEVICE_PAIRING_KEY:randomBytes(32).toString('hex')})
    const testDb=await openDatabase(testConfig),prodDb=await openDatabase(prodConfig)
    try{
      const app=createApp(testDb,testConfig),other=createApp(prodDb,prodConfig)
      const password='test-only-'+randomUUID(),origin=testConfig.trustedOrigins[0]!
      await bootstrapAdmin(databaseFor(testDb),{username:'isolation-admin',password})
      const login=await app.request('/auth/login',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({username:'isolation-admin',password})})
      const headers={origin,cookie:login.headers.get('set-cookie')!.split(';')[0]!, 'x-csrf-token':sessionSchema.parse(await login.json()).csrfToken,'content-type':'application/json'}
      const created=deviceSchema.parse(await (await app.request('/devices',{method:'POST',headers,body:JSON.stringify({assetCode:'ISOLATION',displayName:'Isolated'})})).json())
      const base='/devices/'+created.deviceId
      const issue=()=>app.request(base+'/pairing-code',{method:'POST',headers})
      const revoke=()=>app.request(base+'/revoke',{method:'POST',headers})
      const body=(pairingCode:string)=>JSON.stringify({pairingCode,installationId:randomUUID()})
      const enroll=(pairingCode:string)=>app.request('/device/v1/enroll',{method:'POST',headers:{'X-Jianqu-Environment':'TEST','content-type':'application/json'},body:body(pairingCode)})
      const expired=devicePairingSchema.parse(await (await issue()).json())
      await testDb.execute("UPDATE device_pairing_codes SET issued_at=1,expires_at=2")
      const expiredResponse=await enroll(expired.pairingCode)
      expect(expiredResponse.status).toBe(401)
      expect((await expiredResponse.json()).error.code).toBe('pairing_code_invalid')
      const usable=devicePairingSchema.parse(await (await issue()).json())
      await testDb.execute("CREATE TRIGGER test_staff_audit_failure BEFORE INSERT ON audit_events WHEN NEW.action IN ('device.pairing_code','device.revoke') AND NEW.outcome='success' BEGIN SELECT RAISE(ABORT,'audit failure'); END")
      expect((await issue()).status).toBe(500)
      expect((await revoke()).status).toBe(500)
      const fact=deviceSchema.parse(await (await app.request(base,{headers})).json())
      expect(fact.pairingCodeExpiresAt).toBe(usable.expiresAt)
      const rejected=await other.request('/device/v1/enroll',{method:'POST',headers:{'X-Jianqu-Environment':'TEST','content-type':'application/json'},body:body(usable.pairingCode)})
      expect(rejected.status).toBe(409)
      expect((await prodDb.execute('SELECT * FROM device_enroll_limits')).rows).toHaveLength(0)
      const wrongIssuer=await other.request('/device/v1/enroll',{method:'POST',headers:{'X-Jianqu-Environment':'PROD','content-type':'application/json'},body:body(usable.pairingCode)})
      expect(wrongIssuer.status).toBe(401)
      const token=deviceEnrollSchema.parse(await (await enroll(usable.pairingCode)).json()).deviceToken
      const remote=await other.request('/device/v1/admission',{headers:{'X-Jianqu-Environment':'PROD',Authorization:'Bearer '+token}})
      expect(remote.status).toBe(401)
      expect((await remote.json()).error.code).toBe('device_credential_invalid')
      expect((await revoke()).status).toBe(500)
      expect((await app.request('/device/v1/admission',{headers:{'X-Jianqu-Environment':'TEST',Authorization:'Bearer '+token}})).status).toBe(200)
      await testDb.execute('DROP TRIGGER test_staff_audit_failure')
      expect((await revoke()).status).toBe(204)
      const next=devicePairingSchema.parse(await (await issue()).json())
      const [enrolled,disabled]=await Promise.all([enroll(next.pairingCode),app.request(base+'/status',{method:'PUT',headers,body:JSON.stringify({status:'disabled'})})])
      expect([201,401]).toContain(enrolled.status)
      expect(disabled.status).toBe(200)
      if(enrolled.status===201){const enrolledToken=deviceEnrollSchema.parse(await enrolled.json()).deviceToken;expect((await app.request('/device/v1/admission',{headers:{'X-Jianqu-Environment':'TEST',Authorization:'Bearer '+enrolledToken}})).status).toBe(403)}
      expect((await testDb.execute('SELECT * FROM device_credentials WHERE revoked_at IS NULL')).rows).toHaveLength(0)
      expect((await testDb.execute('SELECT * FROM device_pairing_codes WHERE consumed_at IS NULL AND invalidated_at IS NULL')).rows).toHaveLength(0)
      expect((await prodDb.execute('SELECT * FROM device_credentials')).rows).toHaveLength(0)
    }finally{testDb.close();prodDb.close()}
  },30000)
})
