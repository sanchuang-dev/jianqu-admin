import { randomUUID } from 'node:crypto'
import { mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import type { Client } from '@libsql/client'
import { afterEach, describe, expect, it } from 'vitest'
import {
  auditListSchema, computeCreatedSchema, computeNodeSchema, computeOverviewSchema, errorSchema, sessionSchema,
} from '@starter/contracts'
import { createApp } from '../src/app.js'
import { bootstrapAdmin } from '../src/auth/bootstrap.js'
import { loadConfig } from '../src/config.js'
import { databaseFor, openDatabase } from '../src/db/client.js'
import { auditEvents } from '../src/db/schema.js'

type Headers = Record<string, string>
const createPath = '/compute/nodes'
const input = { name: 'win-' + randomUUID() }

describe('compute administration through authenticated Hono routes', () => {
  let client: Client | undefined
  afterEach(() => { client?.close(); client = undefined })

  async function setup(enabled = true) {
    const root = process.env.STARTER_TEST_DIR
    if (!root) throw new Error('Use the isolated test runner')
    const dir = await mkdtemp(join(root, 'compute-admin-'))
    const config = loadConfig({ NODE_ENV: 'test', DATABASE_PATH: join(dir, 'app.sqlite') })
    client = await openDatabase(config)
    const db = databaseFor(client)
    const pool = { ports: [35881], ready: () => false, drop: () => {} }
    const app = enabled ? createApp(client, config, fetch, pool) : createApp(client, config)
    const password = 'test-' + randomUUID()
    await bootstrapAdmin(db, { username: 'compute-admin', password })

    function request(path: string, headers: Headers = {}, body?: unknown) {
      return app.request(path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { origin: config.trustedOrigins[0]!, 'content-type': 'application/json', ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
    }
    async function login(username: string) {
      const response = await request('/auth/login', {}, { username, password })
      expect(response.status).toBe(200)
      const session = sessionSchema.parse(await response.json())
      return { cookie: response.headers.get('set-cookie')!.split(';')[0]!, 'x-csrf-token': session.csrfToken }
    }
    const admin = await login('compute-admin')
    return { admin, db, login, request, password }
  }

  it('is disabled without a pool and cannot issue enrollment codes', async () => {
    const { admin, request } = await setup(false)
    const read = await request('/compute', admin)
    expect(read.status).toBe(200)
    expect(computeOverviewSchema.parse(await read.json())).toEqual({ enabled: false, nodes: [], jobs: [] })
    expect((await request(createPath, admin, input)).status).toBe(503)
  })

  it('enforces session, role, origin and CSRF checks on registration and lifecycle actions', async () => {
    const { admin, login, request, password } = await setup()
    const account = { username: 'compute-operator', password, nickname: null, avatarUrl: null, role: 'operator' }
    expect((await request('/accounts', admin, account)).status).toBe(201)
    const operator = await login(account.username)
    expect((await request('/compute')).status).toBe(401)
    expect((await request('/compute', operator)).status).toBe(403)
    const verifyWrites = async (path: string, body: object) => {
      expect((await request(path, {}, body)).status).toBe(401)
      expect((await request(path, operator, body)).status).toBe(403)
      const csrf = await request(path, { cookie: admin.cookie }, body)
      expect(csrf.status).toBe(403)
      expect(errorSchema.parse(await csrf.json()).error.code).toBe('csrf_denied')
      const origin = await request(path, { ...admin, origin: 'https://invalid.example' }, body)
      expect(origin.status).toBe(403)
      expect(['origin_denied', 'csrf_denied']).toContain(errorSchema.parse(await origin.json()).error.code)
    }
    await verifyWrites(createPath, input)
    expect((await request(createPath, admin, { ...input, port: 99 })).status).toBe(400)
    const { node } = computeCreatedSchema.parse(await (await request(createPath, admin, input)).json())
    await verifyWrites(createPath + '/' + node.id + '/action', { action: 'revoke', revision: node.revision })
    const snapshot = computeOverviewSchema.parse(await (await request('/compute', admin)).json())
    expect(snapshot.nodes).toEqual([node])
  })

  it('rejects stale revisions, persists revocation and never returns the code in reads or audit', async () => {
    const { admin, request, db } = await setup()
    const created = await request(createPath, admin, input)
    expect(created.ok).toBe(true)
    expect(created.headers.get('cache-control')).toBe('no-store')
    const { node, code } = computeCreatedSchema.parse(await created.json())
    expect(node).toMatchObject({ state: 'pending', port: 35881, ready: false })
    const overview = async () => {
      const response = await request('/compute', admin)
      expect(response.status).toBe(200)
      const text = await response.text()
      expect(text.includes(code)).toBe(false)
      return computeOverviewSchema.parse(JSON.parse(text))
    }
    expect(await overview()).toEqual({ enabled: true, nodes: [node], jobs: [] })
    const path = createPath + '/' + node.id + '/action'
    const revoke = (revision: number) => request(path, admin, { action: 'revoke', revision })
    expect((await revoke(node.revision + 1)).status).toBe(409)
    expect((await overview()).nodes).toEqual([node])
    const revoked = await revoke(node.revision)
    expect(revoked.status).toBe(200)
    const updated = computeNodeSchema.parse(await revoked.json())
    expect(updated).toMatchObject({ id: node.id, state: 'revoked', ready: false, revision: node.revision + 1 })
    expect((await overview()).nodes).toEqual([updated])
    const raw = JSON.stringify(await db.select().from(auditEvents))
    expect(raw.includes(code)).toBe(false)
    expect(raw.includes(input.name)).toBe(false)
    const audit = await request('/system/audit?pageSize=100', admin)
    const events = auditListSchema.parse(await audit.json()).rows
    for (const action of ['compute.create', 'compute.revoke']) {
      expect(events).toContainEqual(expect.objectContaining({
        action, outcome: 'success', resourceType: 'compute_node', resourceId: node.id,
      }))
    }
    expect(events.some(event => event.outcome === 'failed' && event.resourceType === 'compute_node')).toBe(true)
  })
})
