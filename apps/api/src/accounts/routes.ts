import { Hono } from 'hono'
import { randomUUID } from 'node:crypto'
import { and, count, desc, eq, or, sql } from 'drizzle-orm'
import { accountSchema, accountListSchema, accountListQuerySchema, accountCreateSchema, accountEditSchema, accountStatusSchema, passwordResetSchema } from '@starter/contracts'
import { users } from '../db/schema.js'
import { accountFields, identity } from '../auth/identity.js'
import { readSession, validWrite, actorGuard } from '../auth/session.js'
import { hashPassword } from '../auth/security.js'
import type { Database } from '../db/client.js'
import type { Config } from '../config.js'
import { fail, invalidInput, jsonInput, type Env } from '../http.js'
import { auditFailures, auditSuccess } from '../audit/service.js'

const publicAccount = (row: Pick<typeof users.$inferSelect, keyof typeof accountFields>) => accountSchema.parse({ ...identity(row), enabled: row.enabled, createdAt: row.createdAt, lastLoginAt: row.lastLoginAt })
function constraint(error: unknown, needle: string): boolean {
  for (let e = error, i = 0; e instanceof Error && i < 5; e = e.cause, i++) if (e.message.includes(needle)) return true
  return false
}
export function accountRoutes(db: Database, config: Config) {
  const routes = new Hono<Env>()
  routes.post('/', auditFailures(db, 'account.create', 'account', 'none'))
  routes.put('/:id', auditFailures(db, 'account.edit', 'account', 'param'))
  routes.put('/:id/status', auditFailures(db, 'account.status', 'account', 'param'))
  routes.put('/:id/password', auditFailures(db, 'account.password_reset', 'account', 'param'))
  routes.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    const session = await readSession(c, db)
    if (!session) return fail(c, 'unauthenticated')
    if (session.user.role !== 'admin') return fail(c, 'forbidden')
    if (c.req.method !== 'GET' && !validWrite(c, config, session.token)) return fail(c, 'csrf_denied')
    await next()
  })
  routes.get('/', async c => {
    const parsed = accountListQuerySchema.safeParse(c.req.query())
    if (!parsed.success) return invalidInput(c, parsed.error.issues)
    const { page, pageSize, search, role, status } = parsed.data
    const pattern = '%' + (search ?? '').replace(/[\\%_]/g, char => '\\' + char) + '%'
    const where = and(search ? or(sql`${users.username} like ${pattern} escape '\\'`, sql`${users.nickname} like ${pattern} escape '\\'`) : undefined, role ? eq(users.role, role) : undefined, status ? eq(users.enabled, status === 'enabled') : undefined)
    const [total] = await db.select({ total: count() }).from(users).where(where)
    const rows = await db.select(accountFields).from(users).where(where).orderBy(desc(users.createdAt), desc(users.id)).limit(pageSize).offset((page - 1) * pageSize)
    return c.json(accountListSchema.parse({ rows: rows.map(publicAccount), total: total?.total ?? 0 }))
  })
  routes.post('/', async c => {
    const parsed = accountCreateSchema.safeParse(await jsonInput(c))
    if (!parsed.success) return invalidInput(c, parsed.error.issues)
    const actor = await readSession(c, db)
    if (!actor || actor.user.role !== 'admin') return fail(c, 'forbidden')
    const { password, ...input } = parsed.data
    const hash = await hashPassword(password)
    const id = randomUUID()
    try {
      const now = Date.now()
      const [result, , [row]] = await db.batch([
        db.run(sql`insert into users (id,username,password_hash,role,avatar_url,nickname,enabled,created_at) select ${id},${input.username},${hash},${input.role},${input.avatarUrl},${input.nickname},1,${now} where ${actorGuard(actor)}`),
        auditSuccess(db, c, actor, { action: 'account.create', resourceType: 'account', resourceId: id }, { role: input.role, enabled: true }),
        db.select(accountFields).from(users).where(eq(users.id, id)),
      ])
      if (!result.rowsAffected) return fail(c, 'forbidden')
      if (!row) throw new Error('Created account is missing')
      return c.json(publicAccount(row), 201)
    } catch (error) { if (constraint(error, 'UNIQUE constraint failed: users.username')) return fail(c, 'username_taken'); throw error }
  })
  routes.put('/:id', async c => {
    const parsed = accountEditSchema.safeParse(await jsonInput(c))
    if (!parsed.success) return invalidInput(c, parsed.error.issues)
    const actor = await readSession(c, db)
    if (!actor || actor.user.role !== 'admin') return fail(c, 'forbidden')
    const id = c.req.param('id')
    if (id === actor.user.id && parsed.data.role !== 'admin') return fail(c, 'account_protected')
    try {
      const [[row]] = await db.batch([
        db.update(users).set(parsed.data).where(and(eq(users.id, id), actorGuard(actor))).returning(accountFields),
        auditSuccess(db, c, actor, { action: 'account.edit', resourceType: 'account', resourceId: id }, { role: parsed.data.role }),
      ])
      return row ? c.json(publicAccount(row)) : fail(c, 'conflict')
    } catch (error) { if (constraint(error, 'last_super_admin')) return fail(c, 'account_protected'); throw error }
  })
  routes.put('/:id/status', async c => {
    const parsed = accountStatusSchema.safeParse(await jsonInput(c))
    if (!parsed.success) return invalidInput(c, parsed.error.issues)
    const actor = await readSession(c, db)
    if (!actor || actor.user.role !== 'admin') return fail(c, 'forbidden')
    const id = c.req.param('id')
    if (id === actor.user.id && !parsed.data.enabled) return fail(c, 'account_protected')
    try {
      const [[row]] = await db.batch([
        db.update(users).set(parsed.data).where(and(eq(users.id, id), actorGuard(actor))).returning(accountFields),
        auditSuccess(db, c, actor, { action: 'account.status', resourceType: 'account', resourceId: id }, { enabled: parsed.data.enabled }),
      ])
      return row ? c.json(publicAccount(row)) : fail(c, 'conflict')
    } catch (error) { if (constraint(error, 'last_super_admin')) return fail(c, 'account_protected'); throw error }
  })
  routes.put('/:id/password', async c => {
    const parsed = passwordResetSchema.safeParse(await jsonInput(c))
    if (!parsed.success) return invalidInput(c, parsed.error.issues)
    const actor = await readSession(c, db)
    if (!actor || actor.user.role !== 'admin') return fail(c, 'forbidden')
    if (actor.user.id === c.req.param('id')) return fail(c, 'account_protected')
    const passwordHash = await hashPassword(parsed.data.password)
    const id = c.req.param('id')
    const [[row]] = await db.batch([
      db.update(users).set({ passwordHash }).where(and(eq(users.id, id), actorGuard(actor))).returning({ id: users.id }),
      auditSuccess(db, c, actor, { action: 'account.password_reset', resourceType: 'account', resourceId: id }),
    ])
    return row ? c.body(null, 204) : fail(c, 'conflict')
  })
  return routes
}
