import { Hono } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { and, eq, lt, sql } from 'drizzle-orm'
import { loginSchema, sessionSchema, profileSchema, passwordChangeSchema } from '@starter/contracts'
import type { Database } from '../db/client.js'
import { loginLimits, sessions, users } from '../db/schema.js'
import { csrfFor, hashToken, randomToken, verifyPassword, hashPassword } from './security.js'
import { fail, invalidInput, jsonInput, type Env } from '../http.js'
import type { Config } from '../config.js'
import { identity, identityFields } from './identity.js'

import { COOKIE, readSession, validWrite, actorGuard } from './session.js'
import { auditFailures, auditSuccess } from '../audit/service.js'
const windowMs = 15 * 60 * 1000
export function authRoutes(db: Database, config: Config) {
  const routes = new Hono<Env>()
  routes.put('/profile', auditFailures(db, 'profile.update', 'account', 'self'))
  routes.put('/password', auditFailures(db, 'profile.password_change', 'account', 'self'))
  routes.use('*', async (c, next) => { c.header('Cache-Control', 'no-store'); await next() })
  routes.post('/login', async c => {
    if (!config.trustedOrigins.includes(c.req.header('origin') ?? '')) return fail(c, 'origin_denied')
    const parsed = loginSchema.safeParse(await jsonInput(c))
    if (!parsed.success) return invalidInput(c, parsed.error.issues)
    const { username, password } = parsed.data
    const now = Date.now()
    const window = Math.floor(now / windowMs)
    await db.delete(loginLimits).where(lt(loginLimits.window, window - 1))
    async function attempt(key: string) {
      const row = await db.insert(loginLimits).values({ key, window, attempts: 1 }).onConflictDoUpdate({
        target: loginLimits.key,
        set: { window, attempts: sql`case when ${loginLimits.window} = ${window} then ${loginLimits.attempts} + 1 else 1 end` },
      }).returning({ attempts: loginLimits.attempts })
      return row[0]?.attempts ?? Number.MAX_SAFE_INTEGER
    }
    if (await attempt('global') > 100 || await attempt('user:' + hashToken(username)) > 8) return fail(c, 'rate_limited')
    const user = await db.query.users.findFirst({ where: eq(users.username, username) })
    if (!(await verifyPassword(password, user?.passwordHash)) || !user || !user.enabled) return fail(c, 'invalid_credentials')
    const token = randomToken()
    const old = getCookie(c, COOKIE)
    const fresh = and(eq(users.id, user.id), eq(users.passwordHash, user.passwordHash), eq(users.enabled, true))
    const results = await db.batch([
      db.delete(sessions).where(lt(sessions.expiresAt, now)),
      db.insert(sessions).select(db.select({ tokenHash: sql<string>`${hashToken(token)}`.as('token_hash'), userId: users.id, expiresAt: sql<number>`${now + config.sessionTtlMs}`.as('expires_at') }).from(users).where(fresh)).returning({ tokenHash: sessions.tokenHash }),
      db.update(users).set({ lastLoginAt: Date.now() }).where(fresh).returning(identityFields),
      db.delete(sessions).where(and(eq(sessions.tokenHash, hashToken(old ?? '')), sql`exists (select 1 from sessions where token_hash=${hashToken(token)})`)),
    ])
    if (!results[1].length || !results[2][0]) return fail(c, 'invalid_credentials')
    setCookie(c, COOKIE, token, { path: '/', httpOnly: true, secure: config.secure, sameSite: 'Lax', maxAge: config.sessionTtlMs / 1000 })
    return c.json(sessionSchema.parse({ user: identity(results[2][0]), csrfToken: csrfFor(token) }))
  })
  routes.get('/session', async c => {
    const session = await readSession(c, db)
    if (!session) return fail(c, 'unauthenticated')
    return c.json(sessionSchema.parse({ user: session.user, csrfToken: csrfFor(session.token) }))
  })
  routes.post('/logout', async c => {
    const session = await readSession(c, db)
    if (!session) return fail(c, 'unauthenticated')
    if (!validWrite(c, config, session.token)) return fail(c, 'csrf_denied')
    await db.delete(sessions).where(eq(sessions.tokenHash, hashToken(session.token)))
    deleteCookie(c, COOKIE, { path: '/', secure: config.secure, httpOnly: true, sameSite: 'Lax' })
    return c.body(null, 204)
  })
  routes.put('/profile', async c => {
    const session = await readSession(c, db)
    if (!session) return fail(c, 'unauthenticated')
    if (!validWrite(c, config, session.token)) return fail(c, 'csrf_denied')
    const parsed = profileSchema.safeParse(await jsonInput(c))
    if (!parsed.success) return invalidInput(c, parsed.error.issues)
    const [[row]] = await db.batch([
      db.update(users).set(parsed.data).where(and(eq(users.id, session.user.id), actorGuard(session))).returning(identityFields),
      auditSuccess(db, c, session, { action: 'profile.update', resourceType: 'account', resourceId: session.user.id }),
    ])
    return row ? c.json(sessionSchema.parse({ user: identity(row), csrfToken: csrfFor(session.token) })) : fail(c, 'unauthenticated')
  })
  routes.put('/password', async c => {
    const session = await readSession(c, db)
    if (!session) return fail(c, 'unauthenticated')
    if (!validWrite(c, config, session.token)) return fail(c, 'csrf_denied')
    const parsed = passwordChangeSchema.safeParse(await jsonInput(c))
    if (!parsed.success) return invalidInput(c, parsed.error.issues)
    const user = await db.query.users.findFirst({ where: eq(users.id, session.user.id) })
    if (!user || !await verifyPassword(parsed.data.currentPassword, user.passwordHash)) return fail(c, 'invalid_credentials')
    const passwordHash = await hashPassword(parsed.data.password)
    const [[row]] = await db.batch([
      db.update(users).set({ passwordHash }).where(and(eq(users.id, user.id), eq(users.passwordHash, user.passwordHash), actorGuard(session))).returning({ id: users.id }),
      auditSuccess(db, c, session, { action: 'profile.password_change', resourceType: 'account', resourceId: user.id }),
    ])
    if (!row) return fail(c, 'conflict')
    deleteCookie(c, COOKIE, { path: '/', secure: config.secure, httpOnly: true, sameSite: 'Lax' })
    return c.body(null, 204)
  })
  return routes
}
