import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { errorSchema, sessionSchema, recordSchema, recordListSchema } from '@starter/contracts'
import { loadConfig, type Config } from '../src/config.js'
import { openDatabase, databaseFor, migrateDatabase } from '../src/db/client.js'
import { users, sessions } from '../src/db/schema.js'
import { bootstrapAdmin } from '../src/auth/bootstrap.js'
import { hashPassword, hashToken } from '../src/auth/security.js'
import { createApp } from '../src/app.js'
import type { Client } from '@libsql/client'

const origin = loadConfig({}).trustedOrigins[0]!
const password = 'test-only-' + randomUUID()
describe('service foundation with a real file database', () => {
  let dir: string
  let client: Client
  let config: Config
  let app: ReturnType<typeof createApp>
  beforeEach(async () => {
    const root = process.env.STARTER_TEST_DIR
    if (!root) throw new Error('Run tests via pnpm test')
    dir = await mkdtemp(join(root, 'case-'))
    config = loadConfig({ NODE_ENV: 'test', DATABASE_PATH: join(dir, 'test.sqlite') })
    client = await openDatabase(config)
    app = createApp(client, config)
  })
  afterEach(() => { client?.close() })
  function request(path: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) {
    return app.request(path, { method, headers: { origin, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  }
  async function login(username = 'admin') {
    const response = await request('/auth/login', 'POST', { username, password })
    expect(response.status).toBe(200)
    const raw = response.headers.get('set-cookie')!
    expect(raw).toContain('HttpOnly')
    expect(raw).toContain('SameSite=Lax')
    expect(raw).not.toContain('Domain=')
    const cookie = raw.split(';')[0]!
    const session = sessionSchema.parse(await response.json())
    expect(response.headers.get('cache-control')).toBe('no-store')
    return { cookie, 'x-csrf-token': session.csrfToken }
  }
  async function admin() { await bootstrapAdmin(databaseFor(client), { username: 'admin', password }); return login() }

  it('applies migrations twice, enforces foreign keys and makes bootstrap one-time', async () => {
    await migrateDatabase(client)
    const results = await Promise.allSettled([
      bootstrapAdmin(databaseFor(client), { username: 'admin', password }),
      bootstrapAdmin(databaseFor(client), { username: 'other', password }),
    ])
    expect(results.filter(x => x.status === 'fulfilled')).toHaveLength(1)
    const rows = await databaseFor(client).select().from(users)
    expect(rows).toHaveLength(1)
    expect(rows[0]?.passwordHash).not.toContain(password)
    expect(rows[0]?.role).toBe('admin')
    await expect(client.execute({ sql: 'INSERT INTO sessions VALUES (?, ?, ?)', args: ['bad', 'absent', 1] })).rejects.toThrow()
  })
  it('requires authentication, validates input and returns traceable errors', async () => {
    const denied = await request('/records')
    expect(denied.status).toBe(401)
    expect(errorSchema.parse(await denied.json()).error.requestId).toBe(denied.headers.get('x-request-id'))
    expect((await request('/auth/login', 'POST', { username: 'admin', password }, { origin: 'https://evil.invalid' })).status).toBe(403)
    expect((await request('/auth/login', 'POST', { username: 'bad username', password })).status).toBe(400)
    const headers = await admin()
    const invalid = await request('/records', 'POST', { title: '', description: '' }, headers)
    expect(invalid.status).toBe(400)
    const body = errorSchema.parse(await invalid.json())
    expect(body.error.code).toBe('invalid_input')
    expect(body.error.fields).toEqual([{ field: 'title', message: '内容过短或不能为空' }])
    expect(body.error.requestId).toBe(invalid.headers.get('x-request-id'))
    expect((await request('/records?pageSize=101', 'GET', undefined, headers)).status).toBe(400)
    expect((await request('/unknown')).status).toBe(404)
  })
  it('persists records and sessions across database reopen, supports CRUD and revokes logout', async () => {
    const headers = await admin()
    const token = headers.cookie.split('=')[1]!
    const stored = await databaseFor(client).select().from(sessions)
    expect(stored[0]?.tokenHash).toBe(hashToken(token))
    expect(stored[0]?.tokenHash).not.toBe(token)
    const created = await request('/records', 'POST', { title: 'first', description: 'persist' }, headers)
    expect(created.status).toBe(201)
    const row = recordSchema.parse(await created.json())
    client.close()
    client = await openDatabase(config)
    app = createApp(client, config)
    expect((await request('/auth/session', 'GET', undefined, headers)).status).toBe(200)
    const list = recordListSchema.parse(await (await request('/records', 'GET', undefined, headers)).json())
    expect(list.rows).toEqual([row])
    expect(list.total).toBe(1)
    const updated = await request('/records/' + row.id, 'PUT', { title: 'changed', description: '' }, headers)
    expect(recordSchema.parse(await updated.json()).title).toBe('changed')
    expect((await request('/records/' + row.id, 'DELETE', undefined, headers)).status).toBe(204)
    expect((await request('/records/' + row.id, 'GET', undefined, headers)).status).toBe(404)
    expect((await request('/auth/logout', 'POST', undefined, headers)).status).toBe(204)
    expect((await request('/auth/session', 'GET', undefined, headers)).status).toBe(401)
  })
  it('permits operator business writes but denies system access, invalid origin and missing CSRF', async () => {
    const headers = await admin()
    const input = { title: 'x', description: '' }
    expect((await request('/records', 'POST', input, { cookie: headers.cookie })).status).toBe(403)
    expect((await request('/records', 'POST', input, { ...headers, origin: 'https://evil.invalid' })).status).toBe(403)
    await databaseFor(client).insert(users).values({ id: randomUUID(), username: 'operator', role: 'operator', passwordHash: await hashPassword(password) })
    const operator = await login('operator')
    expect((await request('/records', 'GET', undefined, operator)).status).toBe(200)
    expect((await request('/records', 'POST', input, operator)).status).toBe(201)
    expect((await request('/accounts', 'GET', undefined, operator)).status).toBe(403)
    expect((await request('/system/runtime', 'GET', undefined, operator)).status).toBe(403)
    expect((await request('/auth/logout', 'POST', undefined, { cookie: operator.cookie })).status).toBe(403)
  })
  it('rejects expired sessions and rotates the previous session on login', async () => {
    const headers = await admin()
    const response = await request('/auth/login', 'POST', { username: 'admin', password }, { cookie: headers.cookie })
    expect(response.status).toBe(200)
    expect((await request('/auth/session', 'GET', undefined, headers)).status).toBe(401)
    const cookie = response.headers.get('set-cookie')!.split(';')[0]!
    const token = cookie.split('=')[1]!
    await databaseFor(client).update(sessions).set({ expiresAt: 1 }).where(eq(sessions.tokenHash, hashToken(token)))
    expect((await request('/auth/session', 'GET', undefined, { cookie })).status).toBe(401)
  })
  it('handles concurrent logins and writes with one initialized connection', async () => {
    await bootstrapAdmin(databaseFor(client), { username: 'admin', password })
    const headers = await Promise.all([login(), login(), login()])
    const results = await Promise.all(headers.map((session, i) => request('/records', 'POST', { title: 'concurrent-' + i, description: '' }, session)))
    expect(results.map(r => r.status)).toEqual([201, 201, 201])
    const list = recordListSchema.parse(await (await request('/records', 'GET', undefined, headers[0])).json())
    expect(list.total).toBe(3)
    const check = await client.execute('PRAGMA foreign_keys')
    expect(Number(check.rows[0]?.foreign_keys)).toBe(1)
  })
  it('returns generic credential failure and persists per-account rate limits', async () => {
    await bootstrapAdmin(databaseFor(client), { username: 'admin', password })
    // A real wall-clock quarter-hour rollover can reset the fixed-window counter
    // during the test (especially across a database reopen). Exercise both
    // sides of that boundary deterministically, keeping real DB and HTTP.
    const windowMs = 15 * 60 * 1000
    const windowStart = Math.floor(Date.now() / windowMs) * windowMs
    const clock = vi.spyOn(Date, 'now').mockReturnValue(windowStart + 1000)
    try {
      const wrong = await request('/auth/login', 'POST', { username: 'admin', password: 'wrong' })
      const unknown = await request('/auth/login', 'POST', { username: 'unknown', password: 'wrong' })
      expect(wrong.status).toBe(401)
      expect(unknown.status).toBe(401)
      expect(errorSchema.parse(await wrong.json()).error.code).toBe(errorSchema.parse(await unknown.json()).error.code)
      for (let i = 0; i < 7; i++) expect((await request('/auth/login', 'POST', { username: 'admin', password: 'wrong' })).status).toBe(401)
      client.close()
      client = await openDatabase(config)
      app = createApp(client, config)
      expect((await request('/auth/login', 'POST', { username: 'admin', password })).status).toBe(429)
      clock.mockReturnValue(windowStart + windowMs)
      expect((await request('/auth/login', 'POST', { username: 'admin', password })).status).toBe(200)
    } finally { clock.mockRestore() }
  })
})
describe('configuration', () => {
  it('requires an explicit absolute DB path and HTTPS origins in production', () => {
    expect(() => loadConfig({ NODE_ENV: 'production' })).toThrow()
    expect(() => loadConfig({ NODE_ENV: 'production', TRUSTED_ORIGINS: origin, DATABASE_PATH: 'relative.sqlite' })).toThrow()
    expect(loadConfig({ NODE_ENV: 'production', TRUSTED_ORIGINS: 'https://example.com', DATABASE_PATH: join(tmpdir(), 'example.sqlite') }).secure).toBe(true)
    expect(() => loadConfig({ PORT: 'invalid' })).toThrow()
  })
})
