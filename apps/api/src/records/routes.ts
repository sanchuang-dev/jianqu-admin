import { Hono } from 'hono'
import { randomUUID } from 'node:crypto'
import { and, count, desc, eq, sql } from 'drizzle-orm'
import { listQuerySchema, recordInputSchema, recordListSchema, recordSchema } from '@starter/contracts'
import { readSession, validWrite, actorGuard } from '../auth/session.js'
import { records } from '../db/schema.js'
import type { Database } from '../db/client.js'
import type { Config } from '../config.js'
import { fail, invalidInput, jsonInput, type Env } from '../http.js'
import { auditFailures, auditSuccess } from '../audit/service.js'
export function recordRoutes(db: Database, config: Config) {
  const routes = new Hono<Env>()
  routes.post('/', auditFailures(db, 'record.create', 'record', 'none'))
  routes.put('/:id', auditFailures(db, 'record.update', 'record', 'param'))
  routes.delete('/:id', auditFailures(db, 'record.delete', 'record', 'param'))
  routes.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    const session = await readSession(c, db)
    if (!session) return fail(c, 'unauthenticated')
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      if (!validWrite(c, config, session.token)) return fail(c, 'csrf_denied')
    }
    await next()
  })
  routes.get('/', async c => {
    const parsed = listQuerySchema.safeParse(c.req.query())
    if (!parsed.success) return invalidInput(c, parsed.error.issues)
    const { page, pageSize } = parsed.data
    const [total] = await db.select({ total: count() }).from(records)
    const rows = await db.select().from(records).orderBy(desc(records.createdAt), desc(records.id)).limit(pageSize).offset((page - 1) * pageSize)
    return c.json(recordListSchema.parse({ rows, total: total?.total ?? 0 }))
  })
  routes.get('/:id', async c => {
    const row = await db.query.records.findFirst({ where: eq(records.id, c.req.param('id')) })
    return row ? c.json(recordSchema.parse(row)) : fail(c, 'not_found')
  })
  routes.post('/', async c => {
    const parsed = recordInputSchema.safeParse(await jsonInput(c))
    if (!parsed.success) return invalidInput(c, parsed.error.issues)
    const row = { ...parsed.data, id: randomUUID(), createdAt: Date.now(), updatedAt: Date.now() }
    const actor = await readSession(c, db)
    if (!actor) return fail(c, 'unauthenticated')
    const [result] = await db.batch([
      db.run(sql`insert into records (id,title,description,created_at,updated_at) select ${row.id},${row.title},${row.description},${row.createdAt},${row.updatedAt} where ${actorGuard(actor)}`),
      auditSuccess(db, c, actor, { action: 'record.create', resourceType: 'record', resourceId: row.id }),
    ])
    if (!result.rowsAffected) return fail(c, 'unauthenticated')
    return c.json(recordSchema.parse(row), 201)
  })
  routes.put('/:id', async c => {
    const parsed = recordInputSchema.safeParse(await jsonInput(c))
    if (!parsed.success) return invalidInput(c, parsed.error.issues)
    const actor = await readSession(c, db)
    if (!actor) return fail(c, 'unauthenticated')
    const id = c.req.param('id')
    const [[row]] = await db.batch([
      db.update(records).set({ ...parsed.data, updatedAt: Date.now() }).where(and(eq(records.id, id), actorGuard(actor))).returning(),
      auditSuccess(db, c, actor, { action: 'record.update', resourceType: 'record', resourceId: id }),
    ])
    if (!row && !await readSession(c, db)) return fail(c, 'unauthenticated')
    return row ? c.json(recordSchema.parse(row)) : fail(c, 'not_found')
  })
  routes.delete('/:id', async c => {
    const actor = await readSession(c, db)
    if (!actor) return fail(c, 'unauthenticated')
    const id = c.req.param('id')
    const [[row]] = await db.batch([
      db.delete(records).where(and(eq(records.id, id), actorGuard(actor))).returning({ id: records.id }),
      auditSuccess(db, c, actor, { action: 'record.delete', resourceType: 'record', resourceId: id }),
    ])
    if (!row && !await readSession(c, db)) return fail(c, 'unauthenticated')
    return row ? c.body(null, 204) : fail(c, 'not_found')
  })
  return routes
}
