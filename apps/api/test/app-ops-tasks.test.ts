import {afterEach,describe,expect,it} from 'vitest'
import {mkdtemp,readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {randomUUID,createHash} from 'node:crypto'
import {serve} from '@hono/node-server'
import type {Client} from '@libsql/client'
import {sessionSchema,deviceSchema,devicePairingSchema,deviceEnrollSchema,appOpsAppSchema,appOpsVersionSchema,appOpsFunctionalCategorySchema,appOpsAppListSchema,appOpsCatalogSchema,appOpsClassifiedCatalogSchema,appOpsTaskSchema,appOpsPollResultSchema,appOpsAuthorizeResultSchema,appOpsDeviceTaskResultSchema,appOpsDeviceDistributionSchema,appOpsDistributionSchema} from '@starter/contracts'
import {createApp} from '../src/app.js'
import {bootstrapAdmin} from '../src/auth/bootstrap.js'
import {loadConfig} from '../src/config.js'
import {databaseFor,openDatabase} from '../src/db/client.js'

const fixtures=fileURLToPath(new URL('./fixtures/apk/',import.meta.url))
const signer='8cf874a66d261d97c8ce64dbc1afc82ce06aea29ecec2248a43340e2412bbe99'
const pkg='com.example.appops'
const prefix='/device/v1/app-ops'
const observation=(state:'INSTALLED'|'ABSENT'|'UNKNOWN',versionCode:number|null=null,signerSha256:string|null=null,packageName=pkg)=>({packageName,state,versionCode,signerSha256,observedAt:Date.now()})
const poll=(observations:ReturnType<typeof observation>[])=>({launcherVersionCode:100,androidApi:31,abis:['arm64-v8a'],owner:true,home:true,observations})
const receipt=(eventSeq:number,status:string,obs:ReturnType<typeof observation>|null=null,fields:Record<string,unknown>={})=>({eventId:randomUUID(),eventSeq,status,observation:obs,sessionId:null,systemStatus:null,reason:null,health:null,...fields})
describe('APP-OPS-04 single-device task lifecycle on real HTTP and SQLite',()=>{
  let client:Client|undefined,server:ReturnType<typeof serve>|undefined
  afterEach(async()=>{if(server){const s=server;server=undefined;await new Promise<void>((resolve,reject)=>s.close(e=>e?reject(e):resolve()))}client?.close();client=undefined})
  async function setup(){
    const root=process.env.STARTER_TEST_DIR;if(!root)throw Error('isolated runner required')
    const dir=await mkdtemp(join(root,'app-ops-tasks-'))
    const config=loadConfig({NODE_ENV:'test',DATABASE_PATH:join(dir,'test.sqlite'),DEVICE_API_ENV:'TEST',DEVICE_DB_ID:randomUUID(),DEVICE_PAIRING_KEY:createHash('sha256').update(randomUUID()).digest('hex'),APP_OPS_LAUNCHER_SIGNER_SHA256:signer,APP_OPS_BUILD_TOOLS_DIR:process.env.APP_OPS_BUILD_TOOLS_DIR,APP_OPS_JAVA_PATH:process.env.APP_OPS_JAVA_PATH})
    client=await openDatabase(config)
    const password='test-only-'+randomUUID();await bootstrapAdmin(databaseFor(client),{username:'tasks-admin',password})
    const listen=Promise.withResolvers<number>();server=serve({fetch:createApp(client,config).fetch,hostname:'127.0.0.1',port:0},info=>listen.resolve(info.port))
    const base='http://127.0.0.1:'+await listen.promise
    const req=(path:string,method='GET',body?:unknown,headers:Record<string,string>={})=>fetch(base+path,{method,headers:{origin:config.trustedOrigins[0]!,connection:'close',...(body===undefined?{}:{'content-type':'application/json'}),...headers},...(body===undefined?{}:{body:JSON.stringify(body)})})
    async function login(username:string){const r=await req('/auth/login','POST',{username,password});expect(r.status).toBe(200);return {cookie:r.headers.get('set-cookie')!.split(';')[0]!,'x-csrf-token':sessionSchema.parse(await r.json()).csrfToken}}
    const auth=await login('tasks-admin')
    expect((await req('/accounts','POST',{username:'tasks-operator',password,role:'operator',nickname:null,avatarUrl:null},auth)).status).toBe(201)
    const operator=await login('tasks-operator')
    async function enroll(id:string){
      const r=await req('/devices/'+id+'/pairing-code','POST',undefined,auth);expect(r.status).toBe(201)
      const code=devicePairingSchema.parse(await r.json())
      const e=await req('/device/v1/enroll','POST',{pairingCode:code.pairingCode,installationId:randomUUID()},{'X-Jianqu-Environment':'TEST'});expect(e.status).toBe(201)
      const token=deviceEnrollSchema.parse(await e.json()).deviceToken
      return {'X-Jianqu-Environment':'TEST',Authorization:'Bearer '+token}
    }
    async function device(){
      const r=await req('/devices','POST',{assetCode:randomUUID(),displayName:'Isolated device'},auth);expect(r.status).toBe(201)
      const id=deviceSchema.parse(await r.json()).deviceId
      return {id,headers:await enroll(id)}
    }
    async function asset(packageName=pkg,kind='THIRD_PARTY',fixture='valid-third-party.apk'){
      const r=await req('/app-ops/apps','POST',{packageName,kind,displayName:'Fixture',category:kind==='THIRD_PARTY'?'LIFE_BENEFITS':null,source:'isolated test fixture',distributionAuthorization:'test only'},auth);expect(r.status).toBe(201)
      const app=appOpsAppSchema.parse(await r.json());const bytes=await readFile(join(fixtures,fixture)),form=new FormData();form.append('file',new Blob([bytes]),fixture)
      const upload=await fetch(base+'/app-ops/apps/'+app.appId+'/versions',{method:'POST',headers:{origin:config.trustedOrigins[0]!,connection:'close',...auth},body:form});expect(upload.status).toBe(201)
      const version=appOpsVersionSchema.parse(await upload.json())
      expect((await req('/app-ops/versions/'+version.versionId+'/status','PUT',{status:'APPROVED'},auth)).status).toBe(200)
      expect((await req('/app-ops/apps/'+app.appId+'/distribution','PUT',{listed:true,currentVersionId:version.versionId},auth)).status).toBe(200)
      return {app,version,bytes}
    }
    const enable=(id:string,enabled=true,headers=auth)=>req('/devices/'+id+'/app-ops','PUT',{enabled},headers)
    return {req,auth,operator,device,enroll,asset,enable}
  }
  it('publishes immutable distribution intents, claims serially, and preserves old task truth on replacement',async()=>{
    const {req,auth,operator,device,asset,enable}=await setup()
    const d=await device(),other=await device()
    const first=await asset(),second=await asset('com.example.appops.rotation','THIRD_PARTY','signature-v31.apk')
    const path='/app-ops/distributions'
    const body={distributionId:randomUUID(),deviceId:d.id,replaceDistributionId:null,items:[first,second].map(({app,version})=>({appId:app.appId,versionId:version.versionId}))}
    const manifest=async(headers=d.headers)=>appOpsDeviceDistributionSchema.parse(await (await req(prefix+'/distribution','GET',undefined,headers)).json()).distribution
    const view=async(id=body.distributionId)=>appOpsDistributionSchema.parse(await (await req(path+'/'+id,'GET',undefined,auth)).json())
    const next=async(observations:ReturnType<typeof observation>[],id=body.distributionId)=>req(prefix+'/poll?distributionId='+id,'POST',poll(observations),d.headers)
    expect((await req(path,'POST',body,auth)).status).toBe(403)
    await enable(d.id)
    expect((await req(path,'POST',body,operator)).status).toBe(403)
    expect((await req(path,'POST',body,{cookie:auth.cookie})).status).toBe(403)
    expect((await req(path,'POST',{...body,items:[body.items[0],body.items[0]]},auth)).status).toBe(400)
    expect((await req(path,'POST',{...body,items:[{...body.items[0],versionId:second.version.versionId}]},auth)).status).toBe(409)
    const created=await req(path,'POST',body,auth);expect(created.status).toBe(201)
    expect(appOpsDistributionSchema.parse(await created.json()).items.map(i=>i.task)).toEqual([null,null])
    expect((await req(path,'POST',body,auth)).status).toBe(200)
    expect((await req(path,'POST',{...body,items:[...body.items].reverse()},auth)).status).toBe(409)
    expect((await req(path,'POST',{...body,distributionId:randomUUID()},auth)).status).toBe(409)
    expect(await manifest(other.headers)).toBeNull()
    expect((await manifest())?.items.map(i=>i.packageName)).toEqual([first.app.packageName,second.app.packageName])
    expect(appOpsPollResultSchema.parse(await (await req(prefix+'/poll','POST',poll([observation('ABSENT')]),d.headers)).json()).task).toBeNull()
    const obs=[observation('ABSENT'),observation('ABSENT',null,null,second.app.packageName)]
    expect((await next([...obs,observation('ABSENT',null,null,'com.example.unassigned')])).status).toBe(400)
    const claims=await Promise.all([next(obs),next(obs)])
    const tasks=await Promise.all(claims.map(async res=>{expect(res.status).toBe(200);return appOpsPollResultSchema.parse(await res.json()).task!}))
    expect(tasks[0]).toMatchObject({appId:first.app.appId,action:'INSTALL',status:'CLAIMED'})
    expect(tasks[1]?.taskId).toBe(tasks[0]?.taskId)
    expect((await view()).items[1]?.task).toBeNull()
    const p=prefix+'/tasks/'+tasks[0]!.taskId
    expect((await req(p+'/receipts','POST',receipt(1,'FAILED',null,{reason:'NETWORK'}),d.headers)).status).toBe(200)
    const response=await next(obs);expect(response.status).toBe(200)
    const task=appOpsPollResultSchema.parse(await response.json()).task!
    expect(task).toMatchObject({appId:second.app.appId,action:'INSTALL',status:'CLAIMED'})
    expect((await view()).items[0]?.task?.status).toBe('FAILED')
    const replacement={...body,distributionId:randomUUID(),replaceDistributionId:body.distributionId,items:[body.items[0]!]}
    expect((await req(path,'POST',replacement,auth)).status).toBe(201)
    const stopped=await view()
    expect(stopped.stoppedAt).not.toBeNull()
    expect(stopped.items.map(i=>i.task?.status)).toEqual(['FAILED','CANCELLED'])
    expect((await next(obs)).status).toBe(409)
    const retry=await next([obs[0]!],replacement.distributionId)
    expect(appOpsPollResultSchema.parse(await retry.json()).task?.appId).toBe(first.app.appId)
    expect((await req(path+'/'+replacement.distributionId+'/stop','POST',undefined,auth)).status).toBe(200)
    expect((await view(replacement.distributionId)).items[0]?.task?.status).toBe('CANCELLED')
    expect(await manifest()).toBeNull()
    const history='/devices/'+d.id+'/app-ops/distributions'
    expect((await req(history)).status).toBe(401)
    expect((await req(history+'?page=0','GET',undefined,auth)).status).toBe(400)
    for(const [index,id] of [replacement.distributionId,body.distributionId].entries()){
      const page=await req(history+'?pageSize=1&page='+(index+1),'GET',undefined,operator)
      expect(await page.json()).toMatchObject({total:2,rows:[{distributionId:id,stoppedAt:expect.any(Number)}]})
    }
    expect(await (await req('/devices/'+other.id+'/app-ops/distributions','GET',undefined,auth)).json()).toEqual({total:0,rows:[]})
  },60000)
  it('lists approved unlisted versions and rejects concurrent stale selections',async()=>{
    const {req,auth,operator,asset}=await setup()
    const {app,version}=await asset()
    const path='/app-ops/apps/'+app.appId+'/distribution'
    const options=async()=> (await req('/app-ops/listing-candidates','GET',undefined,auth)).json()
    expect(await options()).toEqual({rows:[],total:0})
    expect((await req(path,'PUT',{listed:false,currentVersionId:null},auth)).status).toBe(200)
    expect(await options()).toMatchObject({total:1,rows:[{appId:app.appId,versionId:version.versionId}]})
    const input={listed:true,currentVersionId:version.versionId,requireUnlisted:true}
    expect((await req(path,'PUT',input,operator)).status).toBe(403)
    const results=await Promise.all([req(path,'PUT',input,auth),req(path,'PUT',input,auth)])
    expect(results.map(r=>r.status).sort()).toEqual([200,409])
    expect(await options()).toEqual({rows:[],total:0})
  },60000)
  it('never revives withdrawn pending intent or claims past a quarantined UNKNOWN',async()=>{
    const {req,auth,device,asset,enable,enroll}=await setup()
    const d=await device(),first=await asset(),second=await asset('com.example.appops.rotation','THIRD_PARTY','signature-v31.apk')
    await enable(d.id)
    const path='/app-ops/distributions'
    const body={distributionId:randomUUID(),deviceId:d.id,replaceDistributionId:null,items:[first,second].map(({app,version})=>({appId:app.appId,versionId:version.versionId}))}
    expect((await req(path,'POST',body,auth)).status).toBe(201)
    const appPath='/app-ops/apps/'+second.app.appId+'/distribution'
    expect((await req(appPath,'PUT',{listed:false,currentVersionId:null},auth)).status).toBe(200)
    expect((await req(appPath,'PUT',{listed:true,currentVersionId:second.version.versionId},auth)).status).toBe(200)
    const next=async(headers=d.headers,id=body.distributionId)=>req(prefix+'/poll?distributionId='+id,'POST',poll([observation('ABSENT'),observation('ABSENT',null,null,second.app.packageName)]),headers)
    const claimed=await next();expect(claimed.status).toBe(200)
    const task=appOpsPollResultSchema.parse(await claimed.json()).task!
    expect(task.appId).toBe(first.app.appId)
    const taskPath=prefix+'/tasks/'+task.taskId
    expect((await req(taskPath+'/receipts','POST',receipt(1,'READY',observation('ABSENT')),d.headers)).status).toBe(200)
    expect((await req(taskPath+'/authorize','POST',{eventId:randomUUID(),expectedEventSeq:1},d.headers)).status).toBe(200)
    expect((await req('/devices/'+d.id+'/revoke','POST',undefined,auth)).status).toBe(204)
    const old=appOpsDistributionSchema.parse(await (await req(path+'/'+body.distributionId,'GET',undefined,auth)).json())
    expect(old.authorized).toBe(false)
    expect(old.items[0]?.task?.status).toBe('UNKNOWN')
    expect(old.items[1]).toMatchObject({reason:'STOP_REQUESTED',task:null})
    const headers=await enroll(d.id);await enable(d.id)
    const replacement={...body,distributionId:randomUUID(),replaceDistributionId:body.distributionId,items:[body.items[1]!]}
    expect((await req(path,'POST',replacement,auth)).status).toBe(201)
    const blocked=await next(headers,replacement.distributionId);expect(blocked.status).toBe(200)
    expect(appOpsPollResultSchema.parse(await blocked.json()).task).toBeNull()
    expect(appOpsDistributionSchema.parse(await (await req(path+'/'+replacement.distributionId,'GET',undefined,auth)).json()).items[0]?.task).toBeNull()
  },60000)
  it('maintains functional categories without losing benefits or approved assets',async()=>{
    const {req,auth,operator,device,asset}=await setup()
    const d=await device(),{app,version}=await asset()
    const path='/app-ops/categories',input={name:'影音娱乐',column:'CONTENT_AV',sortOrder:10}
    expect((await req(path,'POST',input,operator)).status).toBe(403)
    expect((await req(path,'POST',input,{cookie:auth.cookie})).status).toBe(403)
    const create=await req(path,'POST',input,auth);expect(create.status).toBe(201)
    const category=appOpsFunctionalCategorySchema.parse(await create.json())
    expect((await req(path,'POST',input,auth)).status).toBe(409)
    const appPath='/app-ops/apps/'+app.appId
    expect((await req(appPath,'PUT',{functionalCategoryId:randomUUID()},auth)).status).toBe(409)
    const updated=appOpsAppSchema.parse(await (await req(appPath,'PUT',{functionalCategoryId:category.categoryId},auth)).json())
    expect(updated).toMatchObject({category:'LIFE_BENEFITS',functionalCategoryId:category.categoryId,listed:true,currentVersionId:version.versionId})
    expect((await req(path+'/'+category.categoryId,'DELETE',undefined,auth)).status).toBe(409)
    const filtered=appOpsAppListSchema.parse(await (await req('/app-ops/apps?functionalCategoryId='+category.categoryId,'GET',undefined,auth)).json())
    expect(filtered.total).toBe(1)
    const old=appOpsCatalogSchema.parse(await (await req(prefix+'/catalog','GET',undefined,d.headers)).json())
    expect(old.apps[0]).not.toHaveProperty('functionalCategory')
    const catalog=async()=>appOpsClassifiedCatalogSchema.parse(await (await req(prefix+'/catalog?view=classified','GET',undefined,d.headers)).json())
    expect((await catalog()).apps[0]).toMatchObject({appId:app.appId,category:'LIFE_BENEFITS',functionalCategory:category})
    expect((await req(path+'/'+category.categoryId,'PUT',{...input,name:'新闻资讯',column:'CONTENT_NEWS',sortOrder:20},auth)).status).toBe(200)
    expect((await catalog()).apps[0]?.functionalCategory).toMatchObject({categoryId:category.categoryId,column:'CONTENT_NEWS',name:'新闻资讯'})
    expect((await req(appPath,'PUT',{category:null},auth)).status).toBe(200)
    expect(appOpsCatalogSchema.parse(await (await req(prefix+'/catalog','GET',undefined,d.headers)).json()).apps).toHaveLength(0)
    expect((await catalog()).apps).toHaveLength(1)
    expect((await req(appPath,'PUT',{functionalCategoryId:null},auth)).status).toBe(200)
    expect((await catalog()).apps).toHaveLength(0)
    expect((await req(path+'/'+category.categoryId,'DELETE',undefined,auth)).status).toBe(204)
  },60000)
  it('enforces task identity, permission, single active task, exact download, sequenced receipts and managed uninstall',async()=>{
    const {req,auth,operator,device,asset,enable}=await setup()
    const d=await device(),other=await device(),{app,version,bytes}=await asset()
    const body={taskId:randomUUID(),deviceId:d.id,appId:app.appId,versionId:version.versionId,action:'INSTALL'}
    const admin='/app-ops/tasks',path=prefix+'/tasks/'+body.taskId
    expect((await req(admin,'POST',body,auth)).status).toBe(403)
    expect((await enable(d.id,true,operator)).status).toBe(403)
    expect((await enable(d.id)).status).toBe(200)
    expect((await req(admin,'POST',body,operator)).status).toBe(403)
    expect((await req(admin,'POST',body,{cookie:auth.cookie})).status).toBe(403)
    const creates=await Promise.all([req(admin,'POST',body,auth),req(admin,'POST',{...body,taskId:randomUUID()},auth)])
    // Whichever task wins, stop it if necessary and create the intended ID.
    if(creates[0]!.status!==201){expect(creates[0]!.status).toBe(409);const winner=appOpsTaskSchema.parse(await creates[1]!.json());expect((await req(admin+'/'+winner.taskId+'/stop','POST',undefined,auth)).status).toBe(200);expect((await req(admin,'POST',body,auth)).status).toBe(201)}else expect(creates[1]!.status).toBe(409)
    expect((await req(admin,'POST',body,auth)).status).toBe(200)
    expect((await req(admin,'POST',{...body,action:'UPDATE'},auth)).status).toBe(409)
    expect((await req(path+'/apk','GET',undefined,d.headers)).status).toBe(404)
    const p=await req(prefix+'/poll','POST',poll([observation('ABSENT')]),d.headers);expect(p.status).toBe(200);expect(appOpsPollResultSchema.parse(await p.json()).task?.status).toBe('CLAIMED')
    expect((await req(path,'GET',undefined,other.headers)).status).toBe(404)
    expect((await req(path+'/apk','GET',undefined,{...d.headers,'X-Jianqu-Environment':'PROD'})).status).toBe(409)
    const file=await req(path+'/apk','GET',undefined,d.headers);expect(file.status).toBe(200);expect(file.headers.get('content-length')).toBe(String(bytes.length));expect(createHash('sha256').update(Buffer.from(await file.arrayBuffer())).digest('hex')).toBe(version.sha256)
    const send=(r:unknown)=>req(path+'/receipts','POST',r,d.headers)
    const ready=receipt(1,'READY',observation('ABSENT'))
    expect((await send(ready)).status).toBe(200)
    expect((await send(ready)).status).toBe(200)
    expect((await send({...ready,status:'FAILED',reason:'SYSTEM_FAILURE'})).status).toBe(409)
    expect((await send(receipt(3,'SUCCEEDED',observation('INSTALLED',version.versionCode,signer)))).status).toBe(409)
    const permit={eventId:randomUUID(),expectedEventSeq:1}
    const a=await req(path+'/authorize','POST',permit,d.headers);expect(a.status).toBe(200);const allowed=appOpsAuthorizeResultSchema.parse(await a.json())
    expect(appOpsAuthorizeResultSchema.parse(await (await req(path+'/authorize','POST',permit,d.headers)).json()).expiresAt).toBe(allowed.expiresAt)
    expect((await req(path+'/authorize','POST',{...permit,eventId:randomUUID()},d.headers)).status).toBe(409)
    // Force the expiry boundary in the isolated DB, then verify no new permit or renewal is possible.
    await client!.execute({sql:'UPDATE app_ops_tasks SET permit_expires_at=? WHERE id=?',args:[Date.now()-1,body.taskId]})
    expect((await req(path+'/authorize','POST',permit,d.headers)).status).toBe(409)
    expect((await req(path+'/authorize','POST',{...permit,eventId:randomUUID()},d.headers)).status).toBe(409)
    expect((await send(receipt(2,'SUBMITTED',null,{sessionId:1}))).status).toBe(200)
    expect((await send(receipt(3,'VERIFYING',null,{sessionId:1,systemStatus:0}))).status).toBe(200)
    expect((await send(receipt(4,'SUCCEEDED',observation('INSTALLED',version.versionCode,'a'.repeat(64)),{sessionId:1}))).status).toBe(409)
    const success=receipt(4,'SUCCEEDED',observation('INSTALLED',version.versionCode,signer),{sessionId:1})
    const done=await send(success);expect(done.status).toBe(200);expect(appOpsDeviceTaskResultSchema.parse(await done.json()).task.status).toBe('SUCCEEDED')
    expect((await send(success)).status).toBe(200)
    expect((await send(receipt(5,'FAILED',null,{reason:'SYSTEM_FAILURE'}))).status).toBe(409)
    const uninstall={...body,taskId:randomUUID(),action:'UNINSTALL',versionId:null}
    expect((await req(admin,'POST',uninstall,auth)).status).toBe(201)
    const up=prefix+'/tasks/'+uninstall.taskId
    expect((await req(prefix+'/poll','POST',poll([observation('INSTALLED',version.versionCode,signer)]),d.headers)).status).toBe(200)
    expect((await req(up+'/apk','GET',undefined,d.headers)).status).toBe(403)
    expect((await req(up+'/receipts','POST',receipt(1,'READY',observation('INSTALLED',version.versionCode,signer)),d.headers)).status).toBe(200)
    expect((await req(up+'/authorize','POST',{eventId:randomUUID(),expectedEventSeq:1},d.headers)).status).toBe(200)
    expect((await req(up+'/receipts','POST',receipt(2,'SUBMITTED'),d.headers)).status).toBe(200)
    expect((await req(up+'/receipts','POST',receipt(3,'VERIFYING'),d.headers)).status).toBe(200)
    expect((await req(up+'/receipts','POST',receipt(4,'SUCCEEDED',observation('ABSENT')),d.headers)).status).toBe(200)
    expect((await req(admin,'POST',{...uninstall,taskId:randomUUID()},auth)).status).toBe(409)
  },60000)
  it('leaves third-party upgrade compatibility to Android and records the effective installed certificate',async()=>{
    const {req,auth,device,asset,enable}=await setup()
    const d=await device(),{app,version}=await asset('com.example.appops.rotation','THIRD_PARTY','signature-v31.apk')
    const effective='ef1bb9ef7cf13b7ef2a2a0b797c37b92a58e01d89b69005918e0aa671dc70a44'
    expect(version.signerSha256).not.toBe(effective)
    await enable(d.id)
    const body={taskId:randomUUID(),deviceId:d.id,appId:app.appId,versionId:version.versionId,action:'UPDATE'}
    const admin='/app-ops/tasks',path=prefix+'/tasks/'+body.taskId
    const previous=observation('INSTALLED',102,effective,app.packageName)
    const installed=observation('INSTALLED',103,effective,app.packageName)
    expect((await req(admin,'POST',body,auth)).status).toBe(201)
    expect((await req(prefix+'/poll','POST',{...poll([previous]),androidApi:33},d.headers)).status).toBe(200)
    const send=(r:unknown)=>req(path+'/receipts','POST',r,d.headers)
    expect((await send(receipt(1,'READY',previous))).status).toBe(200)
    expect((await req(path+'/authorize','POST',{eventId:randomUUID(),expectedEventSeq:1},d.headers)).status).toBe(200)
    expect((await send(receipt(2,'SUBMITTED',null,{sessionId:42}))).status).toBe(200)
    expect((await send(receipt(3,'VERIFYING',null,{sessionId:42}))).status).toBe(200)
    expect((await send(receipt(4,'SUCCEEDED',installed,{sessionId:42}))).status).toBe(409)
    expect((await send(receipt(4,'SUCCEEDED',installed,{sessionId:43,systemStatus:0}))).status).toBe(409)
    expect((await send(receipt(4,'SUCCEEDED',installed,{sessionId:42,systemStatus:0}))).status).toBe(200)
    const uninstall={...body,taskId:randomUUID(),versionId:null,action:'UNINSTALL'}
    expect((await req(admin,'POST',uninstall,auth)).status).toBe(201)
    const result=await req(prefix+'/poll','POST',{...poll([installed]),androidApi:33},d.headers)
    expect(appOpsPollResultSchema.parse(await result.json()).task).toMatchObject({expectedInstalledVersionCode:103,expectedSignerSha256:effective})
  },60000)
  it('revocation quarantines authorized work and prevents a new credential inheriting it',async()=>{
    const {req,auth,device,asset,enable,enroll}=await setup();const d=await device(),{app,version}=await asset()
    await enable(d.id);const body={taskId:randomUUID(),deviceId:d.id,appId:app.appId,versionId:version.versionId,action:'INSTALL'}
    const admin='/app-ops/tasks',path=prefix+'/tasks/'+body.taskId
    expect((await req(admin,'POST',body,auth)).status).toBe(201)
    await req(prefix+'/poll','POST',poll([observation('ABSENT')]),d.headers)
    expect((await req(path+'/receipts','POST',receipt(1,'READY',observation('ABSENT')),d.headers)).status).toBe(200)
    const permit={eventId:randomUUID(),expectedEventSeq:1}
    expect((await req(path+'/authorize','POST',permit,d.headers)).status).toBe(200)
    expect((await req('/devices/'+d.id+'/revoke','POST',undefined,auth)).status).toBe(204)
    expect((await req(path+'/authorize','POST',permit,d.headers)).status).toBe(403)
    expect(appOpsTaskSchema.parse(await (await req(admin+'/'+body.taskId,'GET',undefined,auth)).json()).status).toBe('UNKNOWN')
    const next=await enroll(d.id);await enable(d.id)
    expect((await req(path,'GET',undefined,next)).status).toBe(404)
    expect((await req(admin,'POST',{...body,taskId:randomUUID()},auth)).status).toBe(409)
    const resolved=await req(admin+'/'+body.taskId+'/resolve','POST',{evidenceNote:'Verified onsite: no pending system session'},auth);expect(resolved.status).toBe(200)
    expect(appOpsTaskSchema.parse(await resolved.json()).status).toBe('ABANDONED')
    expect((await req(admin,'POST',{...body,taskId:randomUUID()},auth)).status).toBe(201)
  },60000)
  it('downlisting cancels pre-authorize tasks and never manufactures a success from poll',async()=>{
    const {req,auth,device,asset,enable}=await setup();const d=await device(),{app,version}=await asset()
    await enable(d.id);const body={taskId:randomUUID(),deviceId:d.id,appId:app.appId,versionId:version.versionId,action:'INSTALL'}
    const admin='/app-ops/tasks',path=prefix+'/tasks/'+body.taskId
    expect((await req(admin,'POST',body,auth)).status).toBe(201)
    const p=await req(prefix+'/poll','POST',poll([observation('INSTALLED',version.versionCode,signer)]),d.headers)
    expect(appOpsPollResultSchema.parse(await p.json()).task?.status).toBe('CLAIMED')
    expect((await req('/app-ops/apps/'+app.appId+'/distribution','PUT',{listed:false,currentVersionId:version.versionId},auth)).status).toBe(200)
    expect((await req(path+'/apk','GET',undefined,d.headers)).status).toBe(403)
    expect(appOpsTaskSchema.parse(await (await req(admin+'/'+body.taskId,'GET',undefined,auth)).json()).status).toBe('CANCELLED')
    expect((await req(admin,'POST',{...body,taskId:randomUUID()},auth)).status).toBe(409)
  },60000)
  it('requires self-update owner capability and recovered healthy target, not a system callback',async()=>{
    const {req,auth,device,asset,enable}=await setup()
    const d=await device(),{app,version}=await asset('cn.sanchuang.jianqu.test','LAUNCHER','launcher-trusted.apk')
    await enable(d.id)
    const body={taskId:randomUUID(),deviceId:d.id,appId:app.appId,versionId:version.versionId,action:'SELF_UPDATE'}
    const admin='/app-ops/tasks',path=prefix+'/tasks/'+body.taskId
    expect((await req(admin,'POST',{...body,action:'INSTALL'},auth)).status).toBe(409)
    expect((await req(admin,'POST',{...body,action:'INSTALL',forcePrompt:true},auth)).status).toBe(400)
    const created=await req(admin,'POST',{...body,forcePrompt:true},auth)
    expect(created.status).toBe(201)
    expect(appOpsTaskSchema.parse(await created.json()).target?.forcePrompt).toBe(true)
    expect((await req(admin,'POST',{...body,forcePrompt:true},auth)).status).toBe(200)
    expect((await req(admin,'POST',body,auth)).status).toBe(409)
    const previous=observation('INSTALLED',100,signer,app.packageName)
    const p=await req(prefix+'/poll','POST',{...poll([previous]),owner:false},d.headers)
    const claimed=appOpsPollResultSchema.parse(await p.json()).task
    expect(claimed?.status).toBe('CLAIMED')
    expect(claimed?.target?.forcePrompt).toBe(true)
    expect((await req(path+'/receipts','POST',receipt(1,'DOWNLOADING'),d.headers)).status).toBe(200)
    expect((await req(path+'/receipts','POST',receipt(2,'READY',previous),d.headers)).status).toBe(200)
    const health={launcherVersionCode:version.versionCode,owner:true,home:true,credentialUsable:true,recoveredTaskId:body.taskId}
    const current=observation('INSTALLED',version.versionCode,signer,app.packageName)
    expect((await req(path+'/receipts','POST',{...receipt(3,'SUCCEEDED',current,{reason:'NO_CHANGE'}),health},d.headers)).status).toBe(409)
    const permit={eventId:randomUUID(),expectedEventSeq:2}
    expect((await req(path+'/authorize','POST',permit,d.headers)).status).toBe(409)
    expect((await req(prefix+'/poll','POST',{...poll([previous]),home:false},d.headers)).status).toBe(200)
    expect((await req(path+'/authorize','POST',permit,d.headers)).status).toBe(409)
    expect((await req(prefix+'/poll','POST',poll([previous]),d.headers)).status).toBe(200)
    expect((await req(path+'/authorize','POST',permit,d.headers)).status).toBe(200)
    expect((await req(path+'/receipts','POST',receipt(3,'SUBMITTED',null,{sessionId:12}),d.headers)).status).toBe(200)
    expect((await req(path+'/receipts','POST',receipt(4,'VERIFYING',null,{sessionId:12,systemStatus:0}),d.headers)).status).toBe(200)
    const ok=receipt(5,'SUCCEEDED',current,{sessionId:12,systemStatus:0})
    expect((await req(path+'/receipts','POST',ok,d.headers)).status).toBe(409)
    expect((await req(path+'/receipts','POST',{...ok,sessionId:null,health},d.headers)).status).toBe(409)
    expect((await req(path+'/receipts','POST',{...ok,health:{...health,recoveredTaskId:randomUUID()}},d.headers)).status).toBe(409)
    expect((await req(path+'/receipts','POST',{...ok,health:{...health,home:false}},d.headers)).status).toBe(409)
    expect((await req(path+'/receipts','POST',{...ok,health},d.headers)).status).toBe(200)
  },60000)
  it('does not create uninstall provenance from a no-op and binds confirmation to the existing system session',async()=>{
    const {req,auth,device,asset,enable}=await setup()
    const d=await device(),{app,version}=await asset()
    await enable(d.id)
    const base={deviceId:d.id,appId:app.appId,versionId:version.versionId,action:'INSTALL'}
    const admin='/app-ops/tasks',first={...base,taskId:randomUUID()},firstPath=prefix+'/tasks/'+first.taskId
    expect((await req(admin,'POST',first,auth)).status).toBe(201)
    const installed=observation('INSTALLED',version.versionCode,signer)
    expect((await req(prefix+'/poll','POST',poll([installed]),d.headers)).status).toBe(200)
    expect((await req(firstPath+'/receipts','POST',receipt(1,'READY',installed),d.headers)).status).toBe(200)
    expect((await req(firstPath+'/receipts','POST',receipt(2,'SUCCEEDED',installed,{reason:'NO_CHANGE'}),d.headers)).status).toBe(200)
    expect((await req(admin,'POST',{...base,taskId:randomUUID(),action:'UNINSTALL',versionId:null},auth)).status).toBe(409)
    const second={...base,taskId:randomUUID()},path=prefix+'/tasks/'+second.taskId
    expect((await req(admin,'POST',second,auth)).status).toBe(201)
    expect((await req(prefix+'/poll','POST',{...poll([observation('ABSENT')]),owner:false},d.headers)).status).toBe(200)
    expect((await req(path+'/receipts','POST',receipt(1,'DOWNLOADING'),d.headers)).status).toBe(200)
    expect((await req(path+'/receipts','POST',receipt(2,'READY',observation('ABSENT')),d.headers)).status).toBe(200)
    expect((await req(path+'/authorize','POST',{eventId:randomUUID(),expectedEventSeq:2},d.headers)).status).toBe(200)
    expect((await req(path+'/receipts','POST',receipt(3,'AWAITING_USER',null,{sessionId:5,systemStatus:-1}),d.headers)).status).toBe(200)
    const confirmation={eventId:randomUUID(),expectedEventSeq:3}
    expect((await req(path+'/authorize','POST',confirmation,d.headers)).status).toBe(200)
    expect((await req(path+'/authorize','POST',{...confirmation,eventId:randomUUID()},d.headers)).status).toBe(409)
    expect((await req(path+'/receipts','POST',receipt(4,'SUBMITTED',null,{sessionId:6}),d.headers)).status).toBe(409)
    expect((await enable(d.id,false)).status).toBe(200)
    expect((await req(path+'/authorize','POST',confirmation,d.headers)).status).toBe(403)
    expect((await req(path+'/receipts','POST',receipt(4,'SUBMITTED',null,{sessionId:5}),d.headers)).status).toBe(200)
    expect((await req(path+'/receipts','POST',receipt(5,'VERIFYING',null,{sessionId:5,systemStatus:0}),d.headers)).status).toBe(200)
    expect((await req(path+'/receipts','POST',receipt(6,'SUCCEEDED',installed,{sessionId:5}),d.headers)).status).toBe(200)
  },60000)

})
