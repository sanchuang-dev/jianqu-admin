import { randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { eq, sql } from 'drizzle-orm'
import {
  llmCreateSchema, llmIdSchema, llmListSchema, llmResultSchema, llmTrySchema, llmWrittenSchema,
} from '@starter/contracts'
import { auditFailures, auditSuccess } from '../audit/service.js'
import { actorGuard, readSession, validWrite, type VerifiedSession } from '../auth/session.js'
import type { Config } from '../config.js'
import type { Database } from '../db/client.js'
import type { connectionGate } from '../db/connection-gate.js'
import { llmModels as models } from '../db/schema.js'
import { fail, invalidInput, jsonInput, type Env } from '../http.js'
import { readSelection } from '../voice/selection.js'
import { generate } from '../voice/upstream.js'
import { credentials, seal, selectedIds, serviceId } from './catalog.js'

export function llmRoutes(db: Database, config: Config, run: ReturnType<typeof connectionGate>) {
  const routes = new Hono<{ Variables: Env['Variables'] & { admin?: VerifiedSession } }>()
  const testing = new Set<string>()
  const resourceType = 'voice_settings'
  routes.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    const actor = await run(false, () => readSession(c, db))
    if (!actor) return fail(c, 'unauthenticated')
    c.set('admin', actor)
    await next()
  })
  routes.get('/', c => run(false, async () => {
    if (c.get('admin')!.user.role !== 'admin') return fail(c, 'forbidden')
    if (!config.llmKey) return c.json(llmListSchema.parse({ enabled: false, models: [] }))
    const inUse = selectedIds(await readSelection(db))
    const rows = await db.select({ id: models.id, model: models.model, label: models.label, baseUrl: models.baseUrl,
      verifiedAt: models.verifiedAt }).from(models).orderBy(models.label)
    return c.json(llmListSchema.parse({ enabled: true, models: rows.map(r => ({ ...r, inUse: inUse.has(serviceId(r.id)) })) }))
  }))

  routes.post('/', auditFailures(db, 'llm.create', resourceType, 'none', run))
  routes.delete('/:id', auditFailures(db, 'llm.delete', resourceType, 'param', run))
  routes.post('/:id/trial', auditFailures(db, 'llm.trial', resourceType, 'param', run))
  routes.use('*', async (c, next) => {
    const actor = c.get('admin')!
    if (actor.user.role !== 'admin') return fail(c, 'forbidden')
    if (!validWrite(c, config, actor.token)) return fail(c, 'csrf_denied')
    if (!config.llmKey) return fail(c, 'voice_unavailable')
    await next()
  })

  routes.post('/', async c => {
    const input = llmCreateSchema.safeParse(await jsonInput(c))
    if (!input.success) return invalidInput(c, input.error.issues)
    const { label, baseUrl, model } = input.data
    const actor = c.get('admin')!
    const id = randomUUID()
    const sealed = await seal(config, id, input.data)
    return run(true, async () => {
      const [result] = await db.batch([
        db.run(sql`insert into llm_models(id,label,base_url,model,sealed_key)
          select ${id},${label},${baseUrl},${model},${sealed}
          where ${actorGuard(actor)} and (select count(*) from llm_models) < 32 on conflict do nothing`),
        auditSuccess(db, c, actor, { action: 'llm.create', resourceType, resourceId: id }, {}),
      ])
      if (!result.rowsAffected) return fail(c, await readSession(c, db) ? 'conflict' : 'unauthenticated')
      return c.json(llmWrittenSchema.parse({ id }), 201)
    })
  })

  routes.delete('/:id', c => run(true, async () => {
    const { data: id } = llmIdSchema.safeParse(c.req.param('id'))
    if (!id) return fail(c, 'invalid_input')
    if (testing.has(id) || selectedIds(await readSelection(db)).has(serviceId(id))) return fail(c, 'conflict')
    const actor = c.get('admin')!
    const [result] = await db.batch([
      db.run(sql`delete from llm_models where id=${id} and ${actorGuard(actor)}`),
      auditSuccess(db, c, actor, { action: 'llm.delete', resourceType, resourceId: id }, {}),
    ])
    if (!result.rowsAffected) return fail(c, 'not_found')
    return c.json(llmWrittenSchema.parse({ id }))
  }))

  routes.post('/:id/trial', async c => {
    const { data: id } = llmIdSchema.safeParse(c.req.param('id'))
    const input = llmTrySchema.safeParse(await jsonInput(c))
    if (!id || !input.success) return fail(c, 'invalid_input')
    if (testing.has(id) || testing.size >= 3) return fail(c, 'rate_limited')
    testing.add(id)
    const actor = c.get('admin')!
    const deadline = AbortSignal.timeout(14000)
    const signal = AbortSignal.any([c.req.raw.signal, deadline])
    try {
      const [row] = await run(false, async () => db.select().from(models).where(eq(models.id, id)))
      if (!row) return fail(c, 'not_found')
      const start = performance.now()
      let answer = ''
      let usage
      try {
        const chat = await credentials(config, row)
        usage = await generate({ provider: 'openai-compatible', model: row.model, chat },
          { text: input.data.text, history: [], speak: false, speed: 1 }, signal, async delta => { answer += delta })
        signal.throwIfAborted()
      } catch {
        return fail(c, deadline.aborted ? 'voice_timeout' : 'voice_generation_failed')
      }
      const response = llmResultSchema.parse({ answer, elapsedMs: Math.round(performance.now() - start),
        usage: usage && { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens } })
      return run(false, async () => {
        const [result] = await db.batch([
          db.run(sql`update llm_models set verified_at=${Date.now()} where id=${id} and ${actorGuard(actor)}`),
          auditSuccess(db, c, actor, { action: 'llm.trial', resourceType, resourceId: id }, {}),
        ])
        if (!result.rowsAffected) return fail(c, 'unauthenticated')
        return c.json(response)
      })
    } finally {
      testing.delete(id)
    }
  })
  return routes
}
