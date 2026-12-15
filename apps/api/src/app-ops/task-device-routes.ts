import {Hono,type Context} from 'hono'
import {and,eq,or,isNotNull} from 'drizzle-orm'
import {z} from 'zod'
import {deviceTokenSchema,appOpsPollSchema,appOpsPollResultSchema,appOpsDeviceDistributionSchema,appOpsCatalogSchema,appOpsClassifiedCatalogSchema,appOpsDeviceTaskResultSchema,appOpsAuthorizeSchema,appOpsAuthorizeResultSchema,appOpsReceiptSchema,type AppOpsReceipt} from '@starter/contracts'
import type {Database} from '../db/client.js'
import type {Config} from '../config.js'
import type {connectionGate} from '../db/connection-gate.js'
import {appOpsApps,appOpsVersions,appOpsTasks,appOpsEvents,appOpsManaged,appOpsFunctionalCategories} from '../db/schema.js'
import {authenticatedDevice} from '../devices/identity-service.js'
import {fail,invalidInput,jsonInput,type Env} from '../http.js'
import {deviceTask,target,terminal,validateReceipt} from './task-state.js'
import {allowedObservationNames,currentTask,findTask,deviceRow,liveTask,mayAuthorize,recordContact,type Tx} from './task-data.js'
import {appOpsAssetPath} from './storage.js'
import {open} from 'node:fs/promises'
import {Readable} from 'node:stream'

import {activeDistribution,distributionItems,materializeDistributionItem} from './distribution-data.js'

const uuid=z.uuid()
export function taskDeviceRoutes(db:Database,config:Config,run:ReturnType<typeof connectionGate>){
  const routes=new Hono<Env>()
  const binding=config.deviceBinding
  async function access(c:Context<Env>,reader:Database|Tx){
    const token=deviceTokenSchema.safeParse(/^Bearer ([A-Za-z0-9_-]+)$/i.exec(c.req.header('Authorization')??'')?.[1])
    if(!binding)return fail(c,'not_found')
    if(!token.success)return fail(c,'device_credential_invalid')
    const r=await authenticatedDevice(reader,token.data)
    return r.ok?r.value:fail(c,r.code)
  }
  type Actor=Exclude<Awaited<ReturnType<typeof access>>,Response>
  const envelope=(a:Actor)=>({deviceId:a.deviceId,environment:binding!.environment,serverTime:Date.now()})
  async function own(c:Context<Env>,reader:Database|Tx,a:Actor){
    const id=uuid.safeParse(c.req.param('id'))
    if(!id.success)return fail(c,'invalid_input')
    const t=await findTask(reader,id.data)
    if(!t||t.deviceId!==a.deviceId||t.credentialId!==a.credentialId||t.environment!==binding?.environment||t.claimedAt===null)return fail(c,'not_found')
    return t
  }
  routes.get('/catalog',c=>run(false,async()=>{
    const a=await access(c,db);if(a instanceof Response)return a
    const view=c.req.query('view')
    if(view!==undefined&&view!=='classified')return fail(c,'invalid_input')
    if(view==='classified'){
      const category=appOpsFunctionalCategories
      const rows=await db.select({appId:appOpsApps.id,packageName:appOpsApps.packageName,displayName:appOpsApps.displayName,iconUrl:appOpsApps.iconUrl,description:appOpsApps.description,category:appOpsApps.category,sortOrder:appOpsApps.sortOrder,versionId:appOpsVersions.id,versionCode:appOpsVersions.versionCode,functionalCategory:{categoryId:category.id,name:category.name,column:category.column,sortOrder:category.sortOrder}})
        .from(appOpsApps).innerJoin(appOpsVersions,eq(appOpsApps.currentVersionId,appOpsVersions.id)).leftJoin(category,eq(appOpsApps.functionalCategoryId,category.id))
        .where(and(eq(appOpsApps.kind,'THIRD_PARTY'),eq(appOpsApps.listed,true),eq(appOpsVersions.status,'APPROVED'),or(eq(appOpsApps.category,'LIFE_BENEFITS'),isNotNull(category.column))))
        .orderBy(category.sortOrder,appOpsApps.sortOrder,appOpsApps.id)
      return c.json(appOpsClassifiedCatalogSchema.parse({...envelope(a),apps:rows}))
    }
    const rows=await db.select({appId:appOpsApps.id,packageName:appOpsApps.packageName,displayName:appOpsApps.displayName,iconUrl:appOpsApps.iconUrl,description:appOpsApps.description,category:appOpsApps.category,sortOrder:appOpsApps.sortOrder,versionId:appOpsVersions.id,versionCode:appOpsVersions.versionCode}).from(appOpsApps).innerJoin(appOpsVersions,eq(appOpsApps.currentVersionId,appOpsVersions.id)).where(and(eq(appOpsApps.kind,'THIRD_PARTY'),eq(appOpsApps.category,'LIFE_BENEFITS'),eq(appOpsApps.listed,true),eq(appOpsVersions.status,'APPROVED'))).orderBy(appOpsApps.sortOrder,appOpsApps.id)
    return c.json(appOpsCatalogSchema.parse({...envelope(a),apps:rows}))
  }))
  routes.get('/distribution',c=>run(false,async()=>{
    const a=await access(c,db);if(a instanceof Response)return a
    const row=await activeDistribution(db,config,a.deviceId,a.credentialId)
    const items=row?(await distributionItems(db,row.id)).filter(i=>i.taskId===null&&i.reason===null):[]
    return c.json(appOpsDeviceDistributionSchema.parse({...envelope(a),distribution:row?{distributionId:row.id,
      items:items.map(({appId,versionId,packageName})=>({appId,versionId,packageName}))}:null}))
  }))
  routes.post('/poll',async c=>{
    const input=appOpsPollSchema.safeParse(await jsonInput(c))
    return run(true,()=>db.transaction(async tx=>{
      const a=await access(c,tx);if(a instanceof Response)return a
      if(!input.success)return invalidInput(c,input.error.issues)
      const d=await deviceRow(tx,a.deviceId)
      if(!d)return fail(c,'not_found')
      const occupied=await currentTask(tx,a.deviceId)
      let row=occupied
      if(row&&(row.credentialId!==a.credentialId||row.environment!==binding?.environment))row=undefined
      const requested=c.req.query('distributionId')
      if(requested!==undefined&&!uuid.safeParse(requested).success)return fail(c,'invalid_input')
      const manifest=requested===undefined?undefined:await activeDistribution(tx,config,a.deviceId,a.credentialId)
      if(requested!==undefined&&manifest?.id!==requested)return fail(c,'conflict')
      const {observations,...cap}=input.data
      const names=await allowedObservationNames(tx,a.deviceId,a.credentialId,row)
      if(manifest)for(const item of await distributionItems(tx,manifest.id))names.add(item.packageName)
      if(observations.some(o=>!names.has(o.packageName)))return fail(c,'invalid_input')
      await recordContact(tx,a.deviceId,a.credentialId,cap,observations,Date.now())
      if(!occupied&&manifest)row=await materializeDistributionItem(tx,config,manifest,observations)
      if(row?.status==='QUEUED'){
        if(!await liveTask(tx,config,row))row=undefined
        else [row]=await tx.update(appOpsTasks).set({status:'CLAIMED',claimedAt:Date.now(),updatedAt:Date.now()}).where(eq(appOpsTasks.id,row.id)).returning()
      }
      return c.json(appOpsPollResultSchema.parse({...envelope(a),appOpsEnabled:d.appOpsEnabled,task:row?deviceTask(row):null}))
    },{behavior:'immediate'}))
  })
  routes.get('/tasks/:id',c=>run(false,async()=>{
    const a=await access(c,db);if(a instanceof Response)return a
    const row=await own(c,db,a);if(row instanceof Response)return row
    return c.json(appOpsDeviceTaskResultSchema.parse({...envelope(a),task:deviceTask(row)}))
  }))
  routes.get('/tasks/:id/apk',async c=>{
    const approved=await run(true,async()=>{
      const a=await access(c,db);if(a instanceof Response)return a
      const row=await own(c,db,a);if(row instanceof Response)return row
      if(!row.versionId||!['CLAIMED','DOWNLOADING','READY'].includes(row.status)||!await liveTask(db,config,row))return fail(c,'forbidden')
      return row
    })
    if(approved instanceof Response)return approved
    const t=target(approved)!
    let file
    try{file=await open(appOpsAssetPath(config,approved.appId,approved.versionId!),'r')}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return fail(c,'not_found');throw e}
    try{
      const stat=await file.stat()
      if(!stat.isFile()||stat.size!==t.sizeBytes){await file.close();return fail(c,'conflict')}
      // Recheck immediately before exposing the stream; revocation blocks subsequent requests.
      const checked=await run(true,async()=>{
        const a=await access(c,db);if(a instanceof Response)return a
        const row=await own(c,db,a);if(row instanceof Response)return row
        return ['CLAIMED','DOWNLOADING','READY'].includes(row.status)&&await liveTask(db,config,row)?null:fail(c,'forbidden')
      })
      if(checked){await file.close();return checked}
      const stream=file.createReadStream({autoClose:true})
      const signal=AbortSignal.any([c.req.raw.signal,AbortSignal.timeout(15*60*1000)])
      const abort=()=>stream.destroy(new Error('APK stream cancelled'))
      signal.addEventListener('abort',abort,{once:true})
      stream.once('close',()=>signal.removeEventListener('abort',abort))
      if(signal.aborted)abort()
      return new Response(Readable.toWeb(stream) as ReadableStream,{headers:{'Content-Type':'application/vnd.android.package-archive','Content-Length':String(t.sizeBytes),'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}})
    }catch(e){await file.close();throw e}
  })
  routes.post('/tasks/:id/authorize',async c=>{
    const input=appOpsAuthorizeSchema.safeParse(await jsonInput(c))
    return run(true,()=>db.transaction(async tx=>{
      const a=await access(c,tx);if(a instanceof Response)return a
      const row=await own(c,tx,a);if(row instanceof Response)return row
      if(!input.success)return invalidInput(c,input.error.issues)
      const v=input.data,now=Date.now(),payload=JSON.stringify(v)
      if(!await liveTask(tx,config,row))return fail(c,'forbidden')
      const event=await tx.query.appOpsEvents.findFirst({where:eq(appOpsEvents.id,v.eventId)})
      if(event){
        if(event.taskId!==row.id||event.kind!=='AUTHORIZE'||event.payload!==payload||row.permitId!==v.eventId||row.permitSeq!==row.lastEventSeq||!['AUTHORIZED','AWAITING_USER'].includes(row.status)||!row.permitExpiresAt||row.permitExpiresAt<=now)return fail(c,'conflict')
        return c.json(appOpsAuthorizeResultSchema.parse({...envelope(a),taskId:row.id,eventId:v.eventId,expiresAt:row.permitExpiresAt}))
      }
      if(v.expectedEventSeq!==row.lastEventSeq)return fail(c,'conflict')
      const confirmation=row.status==='AWAITING_USER'&&row.sessionId!==null&&row.permitSeq!==row.lastEventSeq
      if(row.status!=='READY'&&!confirmation)return fail(c,'conflict')
      if(!await mayAuthorize(tx,config,row))return fail(c,'conflict')
      const expiresAt=now+60000
      await tx.insert(appOpsEvents).values({id:v.eventId,taskId:row.id,kind:'AUTHORIZE',seq:null,payload,receivedAt:now})
      await tx.update(appOpsTasks).set({status:confirmation?'AWAITING_USER':'AUTHORIZED',permitId:v.eventId,permitExpiresAt:expiresAt,permitSeq:row.lastEventSeq,updatedAt:now}).where(eq(appOpsTasks.id,row.id))
      return c.json(appOpsAuthorizeResultSchema.parse({...envelope(a),taskId:row.id,eventId:v.eventId,expiresAt}))
    },{behavior:'immediate'}))
  })
  routes.post('/tasks/:id/receipts',async c=>{
    const input=appOpsReceiptSchema.safeParse(await jsonInput(c))
    return run(true,()=>db.transaction(async tx=>{
      const a=await access(c,tx);if(a instanceof Response)return a
      const row=await own(c,tx,a);if(row instanceof Response)return row
      if(!input.success)return invalidInput(c,input.error.issues)
      const r=input.data,payload=JSON.stringify(r)
      const existing=await tx.query.appOpsEvents.findFirst({where:eq(appOpsEvents.id,r.eventId)})
      if(existing)return existing.taskId===row.id&&existing.kind==='RECEIPT'&&existing.payload===payload?c.json(appOpsDeviceTaskResultSchema.parse({...envelope(a),task:deviceTask(row)})):fail(c,'conflict')
      if(terminal(row.status)||!validateReceipt(row,r))return fail(c,'conflict')
      if(r.status==='SUCCEEDED'&&r.reason==='NO_CHANGE'&&!await liveTask(tx,config,row))return fail(c,'forbidden')
      // A pending system-confirmation UI may already have been opened under its original permit.
      // A factual late submission is not a second permit; the client must not open UI without fresh permission.
      await tx.insert(appOpsEvents).values({id:r.eventId,taskId:row.id,kind:'RECEIPT',seq:r.eventSeq,payload,receivedAt:Date.now()})
      const [updated]=await tx.update(appOpsTasks).set({status:r.status,lastEventSeq:r.eventSeq,lastObserved:r.observation?JSON.stringify(r.observation):row.lastObserved,
        failureReason:r.reason,sessionId:r.sessionId??row.sessionId,updatedAt:Date.now()}).where(eq(appOpsTasks.id,row.id)).returning()
      await updateManaged(tx,row,r)
      return c.json(appOpsDeviceTaskResultSchema.parse({...envelope(a),task:deviceTask(updated!)}))
    },{behavior:'immediate'}))
  })
  return routes
}
async function updateManaged(tx:Tx,row:Awaited<ReturnType<typeof findTask>> & {},r:AppOpsReceipt){
  if(r.status!=='SUCCEEDED'||row.action==='SELF_UPDATE')return
  const where=and(eq(appOpsManaged.deviceId,row.deviceId),eq(appOpsManaged.credentialId,row.credentialId),eq(appOpsManaged.appId,row.appId))
  if(row.action==='UNINSTALL'){await tx.delete(appOpsManaged).where(where);return}
  // A no-op proves the version, not the installation source.
  if(r.reason==='NO_CHANGE')return
  const o=r.observation!
  const installed={versionCode:o.versionCode!,signerSha256:o.signerSha256!}
  await tx.insert(appOpsManaged).values({deviceId:row.deviceId,credentialId:row.credentialId,appId:row.appId,...installed})
    .onConflictDoUpdate({target:[appOpsManaged.deviceId,appOpsManaged.credentialId,appOpsManaged.appId],set:installed})
}
