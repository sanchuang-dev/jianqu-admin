import { randomBytes, randomUUID, X509Certificate } from 'node:crypto'
import { desc, eq, ne, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { computeActionSchema, computeCreatedSchema, computeCreateSchema, computeKey,
  computeNodeSchema, computeOverviewSchema } from '@starter/contracts'
import { auditFailures, auditSuccess } from '../audit/service.js'
import { actorGuard, readSession, validWrite } from '../auth/session.js'
import type { Config } from '../config.js'
import type { Database } from '../db/client.js'
import { computeNodes as nodes, computeJobs as jobs } from '../db/compute-schema.js'
import { fail, invalidInput, jsonInput, type Env } from '../http.js'
import { digest, type NodePool, type Registered } from './pool.js'

export type AdminPool = Pick<NodePool, 'ports' | 'ready' | 'drop'> & {
  diagnostics?: () => { queueReady: boolean, certificateUntil: number }
}

export async function availablePort(db: Database, ports: readonly number[]) {
  const used = new Set((await db.select({ port: nodes.port }).from(nodes).where(ne(nodes.state, 'revoked'))).map(n => n.port))
  return ports.find(p => !used.has(p))
}

function project(row: Registered, pool: AdminPool) {
  const { id, name, state, revision, generation, port, fingerprint, lastSeenAt } = row
  const services = state === 'active' || state === 'paused'
    ? ['image.thumbnail.v1', 'sample.frames.v1', 'video.transcode.v1'] : []
  return { id, name, state, revision, generation, port, fingerprint, lastSeenAt,
    ready: state === 'active' && pool.ready(id), services,
    ...(pool.diagnostics && row.certificate && { certificateUntil: Date.parse(new X509Certificate(row.certificate).validTo) }) }
}

const transitions = {
  approve: { from: ['approval'], to: 'active' },
  pause: { from: ['active'], to: 'paused' },
  resume: { from: ['paused'], to: 'active' },
  revoke: { from: ['pending', 'approval', 'active', 'paused'], to: 'revoked' },
} as const

export function computeAdminRoutes(db: Database, config: Config, pool?: AdminPool) {
  const routes = new Hono<Env>()
  routes.use('*', async (c, next) => { c.header('Cache-Control', 'no-store'); await next() })
  routes.get('/', async c => {
    const actor = await readSession(c, db)
    if (!actor) return fail(c, 'unauthenticated')
    if (actor.user.role !== 'admin') return fail(c, 'forbidden')
    if (!pool) return c.json(computeOverviewSchema.parse({ enabled: false, nodes: [], jobs: [] }))
    const [rows, recent] = await db.batch([
      db.select().from(nodes).orderBy(nodes.port),
      db.select({ jobId: jobs.jobId, state: jobs.state, attempt: jobs.attempt, createdAt: jobs.createdAt,
        bytes: jobs.resultBytes }).from(jobs).orderBy(desc(jobs.createdAt)).limit(50),
    ])
    return c.json(computeOverviewSchema.parse({ enabled: true, ...(pool.diagnostics && { runtime: pool.diagnostics() }), nodes: rows.map(row => project(row, pool)), jobs: recent }))
  })

  routes.post('/nodes', auditFailures(db, 'compute.create', 'compute_node', 'none'), async c => {
    const actor = await readSession(c, db)
    if (!actor) return fail(c, 'unauthenticated')
    if (actor.user.role !== 'admin') return fail(c, 'forbidden')
    if (!validWrite(c, config, actor.token)) return fail(c, 'csrf_denied')
    if (!pool) return fail(c, 'compute_unavailable')
    const input = computeCreateSchema.safeParse(await jsonInput(c))
    if (!input.success) return invalidInput(c, input.error.issues)
    const port = await availablePort(db, pool.ports)
    if (!port) return fail(c, 'compute_unavailable')
    const code = randomBytes(24).toString('hex')
    const id = randomUUID()
    const [write, , [row]] = await db.batch([
      db.run(sql`insert into compute_nodes(id,name,state,port,code_hash,expires_at)
        select ${id},${input.data.name},'pending',${port},${digest(code)},${Date.now() + 600_000}
        where ${actorGuard(actor)} on conflict do nothing`),
      auditSuccess(db, c, actor, { action: 'compute.create', resourceType: 'compute_node', resourceId: id }, { revision: 1 }),
      db.select().from(nodes).where(eq(nodes.id, id)),
    ])
    if (!write.rowsAffected || !row) return fail(c, 'conflict')
    return c.json(computeCreatedSchema.parse({ node: project(row, pool), code }), 201)
  })

  routes.post('/nodes/:id/action', auditFailures(db, 'compute.action', 'compute_node', 'param'), async c => {
    const actor = await readSession(c, db)
    if (!actor) return fail(c, 'unauthenticated')
    if (actor.user.role !== 'admin') return fail(c, 'forbidden')
    if (!validWrite(c, config, actor.token)) return fail(c, 'csrf_denied')
    if (!pool) return fail(c, 'compute_unavailable')
    const id = c.req.param('id')
    if (!computeKey.safeParse(id).success) return fail(c, 'invalid_input')
    const input = computeActionSchema.safeParse(await jsonInput(c))
    if (!input.success) return invalidInput(c, input.error.issues)
    const { action, revision } = input.data
    const step = transitions[action]
    if (revision >= Number.MAX_SAFE_INTEGER) return fail(c, 'conflict')
    const [write, , [row]] = await db.batch([
      db.run(sql`update compute_nodes set state=${step.to}, revision=revision+1, generation=generation+1,
          code_hash=null, claim_hash=case when ${action}='revoke' then null else claim_hash end
        where id=${id} and revision=${revision} and state in ${[...step.from]}
          and (${action}!='approve' or expires_at>${Date.now()}) and ${actorGuard(actor)}`),
      auditSuccess(db, c, actor, { action: `compute.${action}`, resourceType: 'compute_node', resourceId: id },
        { revision: revision + 1 }),
      db.select().from(nodes).where(eq(nodes.id, id)),
    ])
    if (!write.rowsAffected || !row) return fail(c, 'conflict')
    pool.drop(id)
    return c.json(computeNodeSchema.parse(project(row, pool)))
  })
  return routes
}
