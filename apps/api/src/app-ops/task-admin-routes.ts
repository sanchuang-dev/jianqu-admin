import {Hono,type Context} from 'hono'
import {and,count,desc,eq,sql} from 'drizzle-orm'
import {z} from 'zod'
import {appOpsTaskCreateSchema,appOpsTaskListQuerySchema,appOpsTaskListSchema,appOpsResolveSchema,appOpsEnabledInputSchema,appOpsDeviceStateSchema,appOpsDeviceDetailSchema,appOpsCapabilitiesSchema,appOpsObservationSchema,appOpsDistributionPublishSchema,appOpsCurrentDistributionSchema,appOpsDistributionHistorySchema,appOpsVersionListQuerySchema,type AuditAction} from '@starter/contracts'
import type {Database} from '../db/client.js'
import type {Config} from '../config.js'
import type {connectionGate} from '../db/connection-gate.js'
import {appOpsTasks,devices,auditEvents,appOpsDistributions,appOpsDistributionItems} from '../db/schema.js'
import {readSession,validWrite,actorGuard,type VerifiedSession} from '../auth/session.js'
import {auditFailures} from '../audit/service.js'
import {fail,invalidInput,jsonInput,type Env} from '../http.js'
import {randomUUID} from 'node:crypto'
import {adminTask,beforePermit,terminal,target} from './task-state.js'
import {allowedActor,appRow,contact,currentCredential,currentTask,deviceRow,findTask,taskInput,type Tx} from './task-data.js'

import {distributionById,currentDistribution,distributionItems,distributionView,stopDistribution} from './distribution-data.js'

const uuid=z.uuid()
async function audit(tx:Tx,c:Context<Env>,actor:VerifiedSession,action:AuditAction,id:string){
  await tx.insert(auditEvents).values({id:randomUUID(),occurredAt:Date.now(),actorId:actor.user.id,actorUsername:actor.user.username,actorRole:actor.user.role,action,resourceType:'device',resourceId:id,outcome:'success',requestId:c.get('requestId'),details:'{}'})
}
export function taskAdminRoutes(db:Database,config:Config,run:ReturnType<typeof connectionGate>){
  const routes=new Hono<Env>()
  const binding=config.deviceBinding
  const actions=[['/app-ops/tasks','app.task.create'],['/app-ops/tasks/:id/stop','app.task.stop'],['/app-ops/tasks/:id/resolve','app.task.resolve'],['/app-ops/distributions','app.distribution.publish'],['/app-ops/distributions/:id/stop','app.distribution.stop']] as const
  for(const [path,action] of actions)routes.post(path,auditFailures(db,action,'device','none',run))
  routes.put('/devices/:id/app-ops',auditFailures(db,'device.app_ops','device','param',run))
  async function access(c:Context<Env>,write:boolean){
    c.header('Cache-Control','no-store')
    const actor=await readSession(c,db)
    if(!actor)return fail(c,'unauthenticated')
    if(write&&(!validWrite(c,config,actor.token)||actor.user.role!=='admin'))return fail(c,validWrite(c,config,actor.token)?'forbidden':'csrf_denied')
    return actor
  }
  routes.get('/devices/:id/app-ops/distributions',c=>run(false,async()=>{
    const actor=await access(c,false);if(actor instanceof Response)return actor
    const id=uuid.safeParse(c.req.param('id'))
    const query=appOpsVersionListQuerySchema.safeParse(c.req.query())
    if(!id.success||!query.success)return fail(c,'invalid_input')
    if(!await deviceRow(db,id.data))return fail(c,'not_found')
    const {page,pageSize}=query.data
    const d=appOpsDistributions,where=eq(d.deviceId,id.data)
    const [[total],rows]=await db.batch([
      db.select({total:count()}).from(d).where(where),
      db.select({distributionId:d.id,createdAt:d.createdAt,stoppedAt:d.stoppedAt,replaceDistributionId:d.replaceId})
        .from(d).where(where).orderBy(desc(d.createdAt),desc(d.id)).limit(pageSize).offset((page-1)*pageSize),
    ])
    return c.json(appOpsDistributionHistorySchema.parse({rows,total:total?.total??0}))
  }))
  routes.get('/devices/:id/app-ops/distribution',c=>run(false,async()=>{
    const actor=await access(c,false);if(actor instanceof Response)return actor
    const id=uuid.safeParse(c.req.param('id'));if(!id.success)return fail(c,'invalid_input')
    if(!await deviceRow(db,id.data))return fail(c,'not_found')
    const row=await currentDistribution(db,id.data)
    return c.json(appOpsCurrentDistributionSchema.parse({distribution:row?await distributionView(db,config,row):null}))
  }))
  routes.get('/app-ops/distributions/:id',c=>run(false,async()=>{
    const actor=await access(c,false);if(actor instanceof Response)return actor
    const id=uuid.safeParse(c.req.param('id'));if(!id.success)return fail(c,'invalid_input')
    const row=await distributionById(db,id.data)
    return row?c.json(await distributionView(db,config,row)):fail(c,'not_found')
  }))
  routes.post('/app-ops/distributions',async c=>{
    const input=appOpsDistributionPublishSchema.safeParse(await jsonInput(c))
    return run(true,async()=>{
      const actor=await access(c,true);if(actor instanceof Response)return actor
      if(!input.success)return invalidInput(c,input.error.issues)
      if(!binding)return fail(c,'not_found')
      const v=input.data
      return db.transaction(async tx=>{
        if(!await allowedActor(tx,actorGuard(actor)))return fail(c,'forbidden')
        const prior=await distributionById(tx,v.distributionId)
        if(prior){
          const items=await distributionItems(tx,prior.id)
          if(prior.deviceId!==v.deviceId||prior.replaceId!==v.replaceDistributionId||
             items.length!==v.items.length||items.some((item,i)=>item.appId!==v.items[i]?.appId||item.versionId!==v.items[i]?.versionId))
            return fail(c,'conflict')
          return c.json(await distributionView(tx,config,prior))
        }
        const d=await deviceRow(tx,v.deviceId),credential=await currentCredential(tx,v.deviceId)
        if(!d)return fail(c,'not_found')
        if(!d.appOpsEnabled||d.status!=='enabled'||!credential)return fail(c,'forbidden')
        const current=await currentDistribution(tx,d.id)
        if((current?.id??null)!==v.replaceDistributionId)return fail(c,'conflict')
        const items:typeof appOpsDistributionItems.$inferInsert[]=[]
        for(const [ordinal,item] of v.items.entries()){
          const app=await appRow(tx,item.appId)
          if(app?.kind!=='THIRD_PARTY')return fail(c,'conflict')
          const snapshot=await taskInput(tx,config,{taskId:v.distributionId,deviceId:d.id,...item,action:'INSTALL'},credential.pairingCodeId)
          if(!snapshot)return fail(c,'conflict')
          items.push({distributionId:v.distributionId,...item,ordinal,packageName:snapshot.packageName})
        }
        const now=Date.now()
        if(current)await stopDistribution(tx,current,now)
        const [row]=await tx.insert(appOpsDistributions).values({id:v.distributionId,deviceId:d.id,credentialId:credential.pairingCodeId,
          revision:d.appOpsRevision,environment:binding.environment,replaceId:v.replaceDistributionId,createdAt:now}).returning()
        await tx.insert(appOpsDistributionItems).values(items)
        await audit(tx,c,actor,'app.distribution.publish',d.id)
        return c.json(await distributionView(tx,config,row!),201)
      },{behavior:'immediate'})
    })
  })
  routes.post('/app-ops/distributions/:id/stop',c=>run(true,async()=>{
    const actor=await access(c,true);if(actor instanceof Response)return actor
    const id=uuid.safeParse(c.req.param('id'));if(!id.success)return fail(c,'invalid_input')
    return db.transaction(async tx=>{
      if(!await allowedActor(tx,actorGuard(actor)))return fail(c,'forbidden')
      const row=await distributionById(tx,id.data);if(!row)return fail(c,'not_found')
      if(row.stoppedAt!==null)return c.json(await distributionView(tx,config,row))
      const stopped=await stopDistribution(tx,row,Date.now())
      await audit(tx,c,actor,'app.distribution.stop',row.deviceId)
      return c.json(await distributionView(tx,config,stopped))
    },{behavior:'immediate'})
  }))
  routes.get('/app-ops/tasks',c=>run(false,async()=>{
    const actor=await access(c,false);if(actor instanceof Response)return actor
    const q=appOpsTaskListQuerySchema.safeParse(c.req.query());if(!q.success)return invalidInput(c,q.error.issues)
    const {deviceId,appId,status,page,pageSize}=q.data
    const where=and(deviceId?eq(appOpsTasks.deviceId,deviceId):undefined,appId?eq(appOpsTasks.appId,appId):undefined,status?eq(appOpsTasks.status,status):undefined)
    const [[n],rows]=await db.batch([db.select({n:count()}).from(appOpsTasks).where(where),db.select().from(appOpsTasks).where(where).orderBy(desc(appOpsTasks.createdAt),desc(appOpsTasks.id)).limit(pageSize).offset((page-1)*pageSize)])
    return c.json(appOpsTaskListSchema.parse({rows:rows.map(adminTask),total:n?.n??0}))
  }))
  routes.get('/app-ops/tasks/:id',c=>run(false,async()=>{
    const actor=await access(c,false);if(actor instanceof Response)return actor
    const id=uuid.safeParse(c.req.param('id'));if(!id.success)return fail(c,'invalid_input')
    const row=await findTask(db,id.data);return row?c.json(adminTask(row)):fail(c,'not_found')
  }))
  routes.post('/app-ops/tasks',async c=>{
    const input=appOpsTaskCreateSchema.safeParse(await jsonInput(c))
    return run(true,async()=>{
      const actor=await access(c,true);if(actor instanceof Response)return actor
      if(!input.success)return invalidInput(c,input.error.issues)
      if(!binding)return fail(c,'not_found')
      const v=input.data
      return db.transaction(async tx=>{
        if(!await allowedActor(tx,actorGuard(actor)))return fail(c,'forbidden')
        const prior=await findTask(tx,v.taskId)
        if(prior)return prior.deviceId===v.deviceId&&prior.appId===v.appId&&prior.action===v.action&&prior.versionId===v.versionId&&(target(prior)?.forcePrompt===true)===(v.forcePrompt===true)?c.json(adminTask(prior)):fail(c,'conflict')
        const d=await deviceRow(tx,v.deviceId),credential=await currentCredential(tx,v.deviceId)
        if(!d)return fail(c,'not_found')
        if(!d.appOpsEnabled||d.status!=='enabled'||!credential)return fail(c,'forbidden')
        if(await currentTask(tx,d.id))return fail(c,'conflict')
        const snapshot=await taskInput(tx,config,v,credential.pairingCodeId)
        if(!snapshot)return fail(c,'conflict')
        const now=Date.now()
        const [row]=await tx.insert(appOpsTasks).values({id:v.taskId,deviceId:d.id,credentialId:credential.pairingCodeId,revision:d.appOpsRevision,environment:binding.environment,action:v.action,appId:v.appId,versionId:v.versionId,...snapshot,status:'QUEUED',createdAt:now,updatedAt:now}).returning()
        await audit(tx,c,actor,'app.task.create',d.id)
        return c.json(adminTask(row!),201)
      },{behavior:'immediate'})
    })
  })
  for(const operation of ['stop','resolve'] as const)routes.post('/app-ops/tasks/:id/'+operation,async c=>{
    const input=operation==='resolve'?appOpsResolveSchema.safeParse(await jsonInput(c)):null
    const id=uuid.safeParse(c.req.param('id'))
    return run(true,async()=>{
      const actor=await access(c,true);if(actor instanceof Response)return actor
      if(!id.success||input&&!input.success)return fail(c,'invalid_input')
      return db.transaction(async tx=>{
        if(!await allowedActor(tx,actorGuard(actor)))return fail(c,'forbidden')
        const row=await findTask(tx,id.data);if(!row)return fail(c,'not_found')
        if(operation==='resolve'){
          if(row.status==='ABANDONED')return row.evidenceNote===input?.data?.evidenceNote?c.json(adminTask(row)):fail(c,'conflict')
          if(row.status!=='UNKNOWN')return fail(c,'conflict')
        }else if(terminal(row.status)||row.stopRequested)return c.json(adminTask(row))
        const values=operation==='resolve'?{status:'ABANDONED' as const,evidenceNote:input!.data!.evidenceNote,stopRequested:true}:
          {stopRequested:true,...(beforePermit(row.status)?{status:'CANCELLED' as const,failureReason:'STOP_REQUESTED'}:{})}
        const [updated]=await tx.update(appOpsTasks).set({...values,updatedAt:Date.now()}).where(eq(appOpsTasks.id,row.id)).returning()
        await audit(tx,c,actor,operation==='resolve'?'app.task.resolve':'app.task.stop',row.deviceId)
        return c.json(adminTask(updated!))
      },{behavior:'immediate'})
    })
  })
  routes.get('/devices/:id/app-ops',c=>run(false,async()=>{
    const actor=await access(c,false);if(actor instanceof Response)return actor
    const id=uuid.safeParse(c.req.param('id'));if(!id.success)return fail(c,'invalid_input')
    const d=await deviceRow(db,id.data);if(!d)return fail(c,'not_found')
    const r=await contact(db,d.id)
    return c.json(appOpsDeviceDetailSchema.parse({deviceId:d.id,appOpsEnabled:d.appOpsEnabled,appOpsRevision:d.appOpsRevision,lastContactAt:r?.contactedAt??null,
      capabilities:r?.capabilities?appOpsCapabilitiesSchema.parse(JSON.parse(r.capabilities)):null,observations:r?.observations?z.array(appOpsObservationSchema).parse(JSON.parse(r.observations)):null}))
  }))
  routes.put('/devices/:id/app-ops',async c=>{
    const id=uuid.safeParse(c.req.param('id')),input=appOpsEnabledInputSchema.safeParse(await jsonInput(c))
    return run(true,async()=>{
      const actor=await access(c,true);if(actor instanceof Response)return actor
      if(!id.success||!input.success)return fail(c,'invalid_input')
      return db.transaction(async tx=>{
        if(!await allowedActor(tx,actorGuard(actor)))return fail(c,'forbidden')
        const d=await deviceRow(tx,id.data);if(!d)return fail(c,'not_found')
        if(input.data.enabled&&(!binding||d.status!=='enabled'||!await currentCredential(tx,d.id)))return fail(c,'conflict')
        if(d.appOpsEnabled===input.data.enabled)return c.json(appOpsDeviceStateSchema.parse({deviceId:d.id,appOpsEnabled:d.appOpsEnabled,appOpsRevision:d.appOpsRevision}))
        const [row]=await tx.update(devices).set({appOpsEnabled:input.data.enabled,appOpsRevision:sql`${devices.appOpsRevision}+1`,updatedAt:Date.now()}).where(eq(devices.id,d.id)).returning()
        await audit(tx,c,actor,'device.app_ops',d.id)
        return c.json(appOpsDeviceStateSchema.parse({deviceId:d.id,appOpsEnabled:row!.appOpsEnabled,appOpsRevision:row!.appOpsRevision}))
      },{behavior:'immediate'})
    })
  })
  return routes
}
