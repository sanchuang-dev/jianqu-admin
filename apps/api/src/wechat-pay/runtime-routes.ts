import { Hono } from 'hono'
import { sql } from 'drizzle-orm'
import { paymentRuntimeActionSchema } from '@starter/contracts'
import { actorGuard,readSession,validWrite } from '../auth/session.js'
import { auditFailures,auditSuccess } from '../audit/service.js'
import type { Config } from '../config.js'
import type { Database } from '../db/client.js'
import type { connectionGate } from '../db/connection-gate.js'
import { fail,invalidInput,jsonInput,type Env } from '../http.js'
import type { ChannelRuntime } from './channel-runtime.js'

export function runtimeRoutes(db:Database, config:Config, run:ReturnType<typeof connectionGate>, runtime:ChannelRuntime) {
  const routes=new Hono<Env>()
  routes.use('*',async(c,next)=>{c.header('Cache-Control','no-store');await next()})
  routes.get('/',c=>run(false,async()=>{
    const actor=await readSession(c,db)
    if(!actor)return fail(c,'unauthenticated')
    if(actor.user.role!=='admin')return fail(c,'forbidden')
    return c.json(await runtime.snapshot())
  }))
  routes.post('/',auditFailures(db,'payment_channel.runtime_change','payment_channel','none',run))
  routes.post('/',c=>run(true,async()=>{
    const actor=await readSession(c,db)
    if(!actor)return fail(c,'unauthenticated')
    if(actor.user.role!=='admin')return fail(c,'forbidden')
    if(!validWrite(c,config,actor.token))return fail(c,'csrf_denied')
    const parsed=paymentRuntimeActionSchema.safeParse(await jsonInput(c))
    if(!parsed.success)return invalidInput(c,parsed.error.issues)
    const input=parsed.data,current=await runtime.snapshot()
    if(current.mode!=='managed')return fail(c,'forbidden')
    if(input.revision!==current.revision)return fail(c,'conflict')
    if(input.action==='activate' && (current.activationBlock!==null||input.version!==current.candidateVersion))return fail(c,'payment_channel_disabled')
    if(input.action==='pause'&&!current.activeVersion)return fail(c,'conflict')
    const version=input.action==='activate'?input.version:current.activeVersion!
    const enabled=input.action==='activate'
    const now=Date.now()
    const [result]=await db.batch([
      db.run(sql`insert into payment_runtime (singleton,version,accepting,revision,changed_at)
        select 1,${version},${enabled?1:0},${current.revision+1},${now}
        where ${actorGuard(actor)} and coalesce((select revision from payment_runtime where singleton=1),0)=${input.revision}
        on conflict(singleton) do update set version=excluded.version,accepting=excluded.accepting,revision=excluded.revision,changed_at=excluded.changed_at
        where payment_runtime.revision=${input.revision}`),
      auditSuccess(db,c,actor,{action:'payment_channel.runtime_change',resourceType:'payment_channel',resourceId:version},{enabled}),
    ])
    if(!result.rowsAffected)return fail(c,'conflict')
    return c.json(await runtime.snapshot())
  }))
  return routes
}
