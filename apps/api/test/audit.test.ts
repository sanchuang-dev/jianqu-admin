import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Client } from '@libsql/client'
import { eq } from 'drizzle-orm'
import { accountSchema, auditListSchema, recordSchema, sessionSchema } from '@starter/contracts'
import { createApp } from '../src/app.js'
import { bootstrapAdmin } from '../src/auth/bootstrap.js'
import { loadConfig } from '../src/config.js'
import { databaseFor, openDatabase } from '../src/db/client.js'
import { auditEvents, records, users } from '../src/db/schema.js'

describe('operation audit', () => {
  let client: Client | undefined
  afterEach(() => { client?.close(); client = undefined })
  async function setup() {
    const root = process.env.STARTER_TEST_DIR
    if (!root) throw new Error('Run via isolated runner')
    const dir = await mkdtemp(join(root, 'audit-'))
    const config = loadConfig({ NODE_ENV: 'test', DATABASE_PATH: join(dir, 'test.sqlite') })
    client = await openDatabase(config)
    const db = databaseFor(client)
    const app = createApp(client, config)
    const password = 'test-only-' + randomUUID()
    const admin = await bootstrapAdmin(db, { username: 'audit-admin', password })
    const request = (path: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) => app.request(path, {
      method, headers: { origin: config.trustedOrigins[0]!, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    async function login(username: string, secret = password) {
      const response = await request('/auth/login', 'POST', { username, password: secret })
      expect(response.status).toBe(200)
      return { cookie: response.headers.get('set-cookie')!.split(';')[0]!, 'x-csrf-token': sessionSchema.parse(await response.json()).csrfToken }
    }
    const auth = await login('audit-admin')
    async function list(query = '') {
      const response = await request('/system/audit' + query, 'GET', undefined, auth)
      expect(response.status).toBe(200)
      expect(response.headers.get('cache-control')).toBe('no-store')
      return auditListSchema.parse(await response.json())
    }
    return { db, app, config, admin, auth, request, login, list, password }
  }

  it('records real account and record operations, filters consistently and preserves privacy', async () => {
    const { request, auth, admin, login, list, password } = await setup()
    const accountInput = { username: 'audit-operator', password, role: 'operator', nickname: 'private-nickname', avatarUrl: 'https://example.com/private-avatar.png' }
    const created = await request('/accounts', 'POST', accountInput, auth)
    expect(created.status).toBe(201)
    const account = accountSchema.parse(await created.json())
    const createRequestId = created.headers.get('x-request-id')!
    const createdAudit = await list('?requestId=' + createRequestId)
    expect(createdAudit.total).toBe(1)
    expect(createdAudit.rows[0]).toMatchObject({ actorId: admin.id, actorUsername: 'audit-admin', actorRole: 'admin', action: 'account.create', resourceId: account.id, outcome: 'success', details: { role: 'operator', enabled: true } })
    expect((await request('/accounts', 'POST', accountInput, auth)).status).toBe(409)
    expect((await request('/accounts/' + account.id, 'PUT', { nickname: 'changed-private', avatarUrl: null, role: 'operator' }, auth)).status).toBe(200)
    expect((await request('/accounts/' + account.id + '/status', 'PUT', { enabled: false }, auth)).status).toBe(200)
    expect((await request('/accounts/' + account.id + '/status', 'PUT', { enabled: true }, auth)).status).toBe(200)
    const nextPassword = 'new-test-' + randomUUID()
    expect((await request('/accounts/' + account.id + '/password', 'PUT', { password: nextPassword }, auth)).status).toBe(204)
    const operator = await login(account.username, nextPassword)
    expect((await request('/system/audit')).status).toBe(401)
    expect((await request('/system/audit', 'GET', undefined, operator)).status).toBe(403)
    expect((await request('/accounts', 'POST', accountInput, operator)).status).toBe(403)
    expect((await request('/records', 'POST', { title: 'private-title', description: 'private-description' }, { cookie: operator.cookie })).status).toBe(403)
    expect((await request('/records', 'POST', { title: '', description: '' }, operator)).status).toBe(400)
    const recordResponse = await request('/records', 'POST', { title: 'private-title', description: 'private-description' }, operator)
    expect(recordResponse.status).toBe(201)
    const record = recordSchema.parse(await recordResponse.json())
    expect((await request('/records/' + record.id, 'PUT', { title: 'changed-title', description: '' }, operator)).status).toBe(200)
    expect((await request('/records/' + record.id, 'DELETE', undefined, operator)).status).toBe(204)
    expect((await request('/records/' + record.id, 'DELETE', undefined, operator)).status).toBe(404)
    expect((await request('/auth/profile', 'PUT', { nickname: 'private-profile', avatarUrl: null }, operator)).status).toBe(200)
    expect((await request('/auth/password', 'PUT', { currentPassword: nextPassword, password }, operator)).status).toBe(204)
    const all = await list('?pageSize=100')
    expect(all.total).toBe(15)
    const success = await list('?outcome=success&pageSize=100')
    expect(success.total).toBe(10)
    expect(new Set(success.rows.map(row => row.action))).toEqual(new Set(['account.create', 'account.edit', 'account.status', 'account.password_reset', 'record.create', 'record.update', 'record.delete', 'profile.update', 'profile.password_change']))
    expect((await list('?outcome=denied')).total).toBe(2)
    expect((await list('?outcome=failed')).total).toBe(3)
    expect((await list('?resourceId=' + record.id)).total).toBe(4)
    expect((await list('?actorUsername=audit-operator&action=record.create')).total).toBe(3)
    const first = await list('?pageSize=2')
    const second = await list('?page=2&pageSize=2')
    expect(first.total).toBe(all.total)
    expect([...first.rows, ...second.rows]).toEqual(all.rows.slice(0, 4))
    expect((await list('?from=0&to=1')).total).toBe(0)
    expect((await request('/system/audit?from=2&to=1', 'GET', undefined, auth)).status).toBe(400)
    expect((await request('/system/audit?pageSize=101', 'GET', undefined, auth)).status).toBe(400)
    expect((await request('/system/audit', 'POST', {}, auth)).status).toBe(404)
    const serialized = JSON.stringify(all)
    for (const secret of [password, nextPassword, operator.cookie, auth.cookie, 'private-title', 'private-description', 'changed-title', 'private-nickname', 'private-avatar', 'private-profile']) expect(serialized).not.toContain(secret)
  }, 20000)

  it('rolls business changes back when success audit insertion fails and records the failure', async () => {
    const { db, request, auth, list, password } = await setup()
    const created = await request('/records', 'POST', { title: 'original', description: '' }, auth)
    const record = recordSchema.parse(await created.json())
    const accountResponse = await request('/accounts', 'POST', { username: 'audit-target', password, role: 'operator', nickname: null, avatarUrl: null }, auth)
    const account = accountSchema.parse(await accountResponse.json())
    const beforeAccount = await db.query.users.findFirst({ where: eq(users.id, account.id) })
    await client!.execute("CREATE TRIGGER test_audit_failure BEFORE INSERT ON audit_events WHEN NEW.outcome='success' BEGIN SELECT RAISE(ABORT, 'test_audit_failure'); END")
    const result = await request('/records/' + record.id, 'PUT', { title: 'must not persist', description: '' }, auth)
    expect(result.status).toBe(500)
    expect((await db.query.records.findFirst({ where: eq(records.id, record.id) }))?.title).toBe('original')
    expect((await request('/records/' + record.id, 'DELETE', undefined, auth)).status).toBe(500)
    expect(await db.query.records.findFirst({ where: eq(records.id, record.id) })).toBeTruthy()
    expect((await request('/accounts/' + account.id + '/status', 'PUT', { enabled: false }, auth)).status).toBe(500)
    expect((await request('/accounts/' + account.id + '/password', 'PUT', { password: 'new-' + randomUUID() }, auth)).status).toBe(500)
    expect(await db.query.users.findFirst({ where: eq(users.id, account.id) })).toEqual(beforeAccount)
    expect((await list('?outcome=success')).total).toBe(2)
    expect((await list('?outcome=failed')).total).toBe(4)
    expect((await list('?requestId=' + result.headers.get('x-request-id'))).rows[0]).toMatchObject({ action: 'record.update', outcome: 'failed', errorCode: 'internal_error' })
    await client!.execute('DROP TRIGGER test_audit_failure')
    expect((await request('/records/' + record.id, 'DELETE', undefined, auth)).status).toBe(204)
    expect((await db.select().from(auditEvents)).filter(e => e.action === 'record.delete' && e.outcome === 'success')).toHaveLength(1)
  }, 20000)
})
