import { randomBytes, randomUUID, X509Certificate } from 'node:crypto'
import { mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { rootCertificates } from 'node:tls'
import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { createApp, gateFor } from '../src/app.js'
import { bootstrapRoutes, expireReservations } from '../src/compute/bootstrap.js'
import { controlRoutes } from '../src/compute/control.js'
import { NodePool } from '../src/compute/pool.js'
import { residentEdge } from '../src/compute/resident.js'
import { loadConfig } from '../src/config.js'
import { databaseFor, openDatabase } from '../src/db/client.js'
import { computeNodes as nodes } from '../src/db/compute-schema.js'
import { auditEvents } from '../src/db/schema.js'

const hex = () => randomBytes(32).toString('hex')
const post = (body: object, headers: Record<string, string> = {}) => ({
  method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
})
const port = 18140

describe('Proto resident registration and transport boundaries', () => {
  let client: Awaited<ReturnType<typeof openDatabase>>
  let pool: NodePool
  afterEach(() => { pool?.close(); client?.close() })

  async function setup() {
    const root = process.env.STARTER_TEST_DIR
    if (!root) throw Error('Use the isolated runner')
    const dir = await mkdtemp(join(root, 'compute-resident-'))
    const config = loadConfig({ NODE_ENV: 'test', DATABASE_PATH: join(dir, 'app.sqlite') })
    client = await openDatabase(config)
    const db = databaseFor(client)
    const run = gateFor(client)
    pool = new NodePool([port], 443, hex(), { cert: '', key: '' }, randomBytes(32), undefined, true)
    const socket = bootstrapRoutes(db, run, pool.ports)
    const bootstrap = (input: object) => socket.request('/first-node', post(input))
    const input = { actor: 'test-operator', name: 'office-test', codeHash: hex() }
    return { config, db, run, bootstrap, input }
  }

  it('reserves once, checks the independent pin and audits each transition exactly once', async () => {
    const { db, bootstrap, input } = await setup()
    expect((await bootstrap({ ...input, port })).status).toBe(400)
    const pair = await Promise.all([bootstrap(input), bootstrap(input)])
    expect(pair.map(r => r.status).sort()).toEqual([200, 201])
    const [first, retry] = await Promise.all(pair.map(r => r.json()))
    expect(first).toEqual(retry)
    const [node] = await db.select().from(nodes)
    expect(first).toEqual({ id: node!.id, state: 'pending' })
    expect(node).toMatchObject({ port, codeHash: input.codeHash, generation: 0, revision: 1 })
    expect((await bootstrap({ ...input, codeHash: hex() })).status).toBe(409)
    expect((await bootstrap({ ...input, name: 'wrong' })).status).toBe(409)
    const fingerprint = hex()
    const approval = { ...input, fingerprint }
    expect((await bootstrap(approval)).status).toBe(403)
    // Enrollment consumes the code and stores the certificate pin in OpenSSL notation.
    await db.update(nodes).set({ state: 'approval', revision: 2, codeHash: null, claimHash: hex(),
      fingerprint: fingerprint.toUpperCase().match(/../g)!.join(':') }).where(eq(nodes.id, node!.id))
    expect((await bootstrap({ ...input, fingerprint: hex() })).status).toBe(403)
    expect((await db.select().from(nodes))[0]).toMatchObject({ state: 'approval', revision: 2 })
    const approved = await Promise.all([bootstrap(approval), bootstrap(approval)])
    for (const res of approved) {
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ id: node!.id, state: 'active' })
    }
    expect((await bootstrap({ ...input, fingerprint: hex() })).status).toBe(403)
    expect(await db.select().from(nodes)).toMatchObject([{ state: 'active', revision: 3, generation: 1 }])
    const audit = await db.select().from(auditEvents).where(eq(auditEvents.resourceId, node!.id))
    expect(audit.map(row => row.action).sort()).toEqual(['compute.approve', 'compute.create'])
    expect(JSON.stringify(audit)).not.toContain(input.codeHash)
    expect(JSON.stringify(audit)).not.toContain(fingerprint)
  })

  it('reclaims expired reservations once, releases the port and preserves working installations', async () => {
    const { db, bootstrap, input } = await setup()
    expect((await bootstrap(input)).status).toBe(201)
    await db.update(nodes).set({ expiresAt: 1 }).where(eq(nodes.port, port))
    expect((await bootstrap(input)).status).toBe(409)
    expect((await bootstrap({ ...input, codeHash: hex() })).status).toBe(409)
    await expireReservations(db)
    const next = { ...input, codeHash: hex() }
    expect((await bootstrap(next)).status).toBe(201)
    expect(await db.select().from(nodes).where(eq(nodes.port, port))).toHaveLength(2)
    const seed = { name: 'other-test', expiresAt: 1 }
    await db.insert(nodes).values([
      { ...seed, id: randomUUID(), port: port + 1, state: 'approval', claimHash: hex() },
      { ...seed, id: randomUUID(), port: port + 2, state: 'active', claimHash: hex() },
      { ...seed, id: randomUUID(), port: port + 3, state: 'active', lastSeenAt: 1 },
      { ...seed, id: randomUUID(), port: port + 4, state: 'paused' },
      { ...seed, id: randomUUID(), port: port + 5, state: 'active' },
    ])
    await expireReservations(db)
    await expireReservations(db)
    const rows = await db.select().from(nodes)
    const revoked = rows.filter(row => row.state === 'revoked')
    expect(revoked.map(row => row.port).sort()).toEqual([port, port + 1, port + 2])
    for (const row of revoked) {
      expect(row).toMatchObject({ generation: 1, revision: 2, claimHash: null, codeHash: null })
    }
    expect(rows.find(row => row.codeHash === next.codeHash)?.state).toBe('pending')
    for (const n of [3, 4, 5]) {
      expect(rows.find(row => row.port === port + n)).toMatchObject({
        state: n === 4 ? 'paused' : 'active', generation: 0, revision: 1,
      })
    }
  })

  it('opens the short FRP window only for the source of an authenticated grant', async () => {
    const { db, run, input, config } = await setup()
    let now = Date.now()
    const edge = residentEdge(controlRoutes(db, run, pool), 'public-ca', () => now)
    const api = createApp(client, config, fetch, pool)
    // The operator socket must never be mounted on either HTTP router.
    for (const path of ['/first-node', '/compute-node/v1/first-node']) {
      expect((await edge.request(path, post(input))).status).toBe(404)
      expect((await api.request(path, post(input))).status).toBe(404)
    }
    expect(await db.select().from(nodes)).toHaveLength(0)
    const ca = await edge.request('/compute-node/v1/ca')
    expect(ca.headers.get('cache-control')).toBe('no-store')
    expect(await ca.text()).toBe('public-ca')
    // Seed an already approved identity. Grant verification reads only the public key.
    const cert = new X509Certificate(rootCertificates[0]!)
    const fingerprint = cert.fingerprint256
    const nodeId = randomUUID()
    const [row] = await db.insert(nodes).values({ id: nodeId, name: input.name, state: 'active', generation: 1,
      expiresAt: Date.now() + 60_000, port, certificate: cert.toString(), fingerprint, lastSeenAt: Date.now() }).returning()
    const auth = 'Bearer ' + pool.credential(row!)
    const peer = '192.0.2.5'
    const allow = (source: string) => edge.request('/allow-frp', { headers: { 'x-trial-peer': source } })
    const grant = (source?: string, token = auth) => edge.request('/compute-node/v1/grant', post(
      { nodeId, fingerprint }, { authorization: token, ...(source && { 'x-trial-peer': source }) }))
    expect((await allow(peer)).status).toBe(404)
    expect((await grant()).status).toBe(403)
    expect((await grant('invalid')).status).toBe(403)
    expect((await grant(peer, 'Bearer ' + hex())).status).toBe(403)
    expect((await allow(peer)).status).toBe(404)
    expect((await grant(peer)).status).toBe(200)
    expect((await allow(peer)).status).toBe(204)
    expect((await allow('192.0.2.6')).status).toBe(404)
    now += 15_000
    expect((await allow(peer)).status).toBe(404)
  })
})
