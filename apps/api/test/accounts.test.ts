import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Client } from '@libsql/client'
import { eq } from 'drizzle-orm'
import { accountSchema, accountListSchema, sessionSchema, errorSchema } from '@starter/contracts'
import { loadConfig } from '../src/config.js'
import { databaseFor, openDatabase } from '../src/db/client.js'
import { bootstrapAdmin } from '../src/auth/bootstrap.js'
import { users } from '../src/db/schema.js'
import { createApp } from '../src/app.js'

describe('account administration', () => {
  let client: Client | undefined
  afterEach(() => { client?.close(); client = undefined })

  it('enforces account lifecycle, self-profile, password changes and administrator protection', async () => {
    const root = process.env.STARTER_TEST_DIR
    if (!root) throw new Error('Run via isolated runner')
    const dir = await mkdtemp(join(root, 'accounts-'))
    const config = loadConfig({ NODE_ENV: 'test', DATABASE_PATH: join(dir, 'test.sqlite') })
    client = await openDatabase(config)
    const db = databaseFor(client)
    const app = createApp(client, config)
    const password = 'test-only-' + randomUUID()
    const nextPassword = 'changed-' + randomUUID()
    const admin = await bootstrapAdmin(db, { username: 'admin', password })
    const request = (path: string, method = 'GET', body?: unknown, headers: Record<string,string> = {}) => app.request(path, { method, headers: { origin: config.trustedOrigins[0]!, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    async function login(username: string, secret = password) {
      const result = await request('/auth/login', 'POST', { username, password: secret })
      expect(result.status).toBe(200)
      return { cookie: result.headers.get('set-cookie')!.split(';')[0]!, 'x-csrf-token': sessionSchema.parse(await result.json()).csrfToken }
    }
    const auth = await login('admin')
    expect((await request('/accounts')).status).toBe(401)
    const input = { username: 'new-operator', password, role: 'operator', nickname: '运营 A', avatarUrl: null }
    expect((await request('/accounts', 'POST', input, { cookie: auth.cookie })).status).toBe(403)
    const created = await request('/accounts', 'POST', input, auth)
    expect(created.status).toBe(201)
    const raw = await created.json()
    expect(raw).not.toHaveProperty('passwordHash')
    const account = accountSchema.parse(raw)
    expect(account).toMatchObject({ username: input.username, role: 'operator', enabled: true, lastLoginAt: null })
    expect(account.createdAt).not.toBeNull()
    const duplicate = await request('/accounts', 'POST', input, auth)
    expect(duplicate.status).toBe(409)
    expect(errorSchema.parse(await duplicate.json()).error.code).toBe('username_taken')
    const list = await request('/accounts?search='+encodeURIComponent('运营 A')+'&role=operator&status=enabled&pageSize=1', 'GET', undefined, auth)
    expect(accountListSchema.parse(await list.json()).rows).toEqual([account])
    const other = await login(account.username)
    expect((await request('/accounts', 'GET', undefined, other)).status).toBe(403)
    expect((await request('/accounts', 'POST', input, other)).status).toBe(403)
    const profile = await request('/auth/profile', 'PUT', { nickname: '新昵称', avatarUrl: '/avatars/sample.svg' }, other)
    expect(sessionSchema.parse(await profile.json()).user.nickname).toBe('新昵称')
    expect((await request('/auth/profile', 'PUT', { nickname: null, avatarUrl: null, role: 'admin' }, other)).status).toBe(400)
    expect((await request('/accounts/'+admin.id+'/status', 'PUT', { enabled: false }, auth)).status).toBe(409)
    await expect(db.update(users).set({ role: 'operator' }).where(eq(users.id, admin.id))).rejects.toThrow()
    await expect(db.delete(users).where(eq(users.id, admin.id))).rejects.toThrow()
    expect((await request('/accounts/'+account.id+'/status', 'PUT', { enabled: false }, auth)).status).toBe(200)
    expect((await request('/auth/session', 'GET', undefined, other)).status).toBe(401)
    expect((await request('/auth/login', 'POST', { username: account.username, password })).status).toBe(401)
    expect((await request('/accounts/'+account.id+'/status', 'PUT', { enabled: true }, auth)).status).toBe(200)
    const active = await login(account.username)
    expect((await request('/accounts/'+account.id+'/password', 'PUT', { password: nextPassword }, auth)).status).toBe(204)
    expect((await request('/auth/session', 'GET', undefined, active)).status).toBe(401)
    const changed = await login(account.username, nextPassword)
    expect((await request('/auth/password', 'PUT', { currentPassword: 'wrong', password }, changed)).status).toBe(401)
    expect((await request('/auth/password', 'PUT', { currentPassword: nextPassword, password }, changed)).status).toBe(204)
    expect((await request('/auth/session', 'GET', undefined, changed)).status).toBe(401)
    const final = await login(account.username)
    expect((await request('/accounts/'+account.id, 'PUT', { role: 'admin', nickname: null, avatarUrl: null }, auth)).status).toBe(200)
    expect((await request('/auth/session', 'GET', undefined, final)).status).toBe(401)
    const promoted = await login(account.username)
    expect((await request('/accounts', 'GET', undefined, promoted)).status).toBe(200)
    const results = await Promise.all([
      request('/accounts/'+account.id+'/status','PUT',{enabled:false},auth),
      request('/accounts/'+admin.id+'/status','PUT',{enabled:false},promoted),
    ])
    expect(results.filter(result => result.status === 200)).toHaveLength(1)
    expect((await db.select().from(users)).filter(row => row.role === 'admin' && row.enabled)).toHaveLength(1)
  }, 20000)
})
