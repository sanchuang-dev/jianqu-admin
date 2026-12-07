import { Hono } from 'hono'
import { randomUUID } from 'node:crypto'
import { desc, sql } from 'drizzle-orm'
import { merchantCandidateInputSchema, paymentChannelStatusSchema } from '@starter/contracts'
import { actorGuard, readSession, validWrite } from '../auth/session.js'
import { auditFailures, auditSuccess } from '../audit/service.js'
import type { Database } from '../db/client.js'
import { paymentCandidates } from '../db/schema.js'
import type { Config } from '../config.js'
import { fail, invalidInput, jsonInput, type Env } from '../http.js'
import type { ChannelRuntime } from './channel-runtime.js'
import { paymentNotifyUrl } from './candidate-diagnosis.js'
import { CandidateFieldError, decryptCandidate, encryptCandidate, readCandidateKey, validateCandidate } from './candidate-credentials.js'

export function paymentChannelRoutes(db: Database, config: Config, runtime: ChannelRuntime) {
  const routes = new Hono<Env>()
  const binding = config.deviceBinding
  const notifyUrl = binding ? paymentNotifyUrl(binding.environment) : null
  const latest = async () => (await db.select().from(paymentCandidates).orderBy(desc(paymentCandidates.sequence)).limit(1))[0]
  const status = async (storage: 'ready' | 'unavailable', candidate: ReturnType<typeof validateCandidate>['metadata'] | null) =>
    paymentChannelStatusSchema.parse({
      environment: binding?.environment ?? null, storage, simulated: config.rentalTestSimulated,
      nativeConfigured: config.nativeCredentials !== null || (await runtime.snapshot()).activeVersion !== null, nativeEnabled: !!await runtime.newOrderContext(),
      notifyUrl, candidate,
    })
  routes.post('/', auditFailures(db, 'payment_channel.save_candidate', 'payment_channel', 'none'))
  routes.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    const actor = await readSession(c, db)
    if (!actor) return fail(c, 'unauthenticated')
    if (actor.user.role !== 'admin') return fail(c, 'forbidden')
    if (c.req.method !== 'GET' && !validWrite(c, config, actor.token)) return fail(c, 'csrf_denied')
    await next()
  })
  routes.get('/', async c => {
    const key = readCandidateKey(config.candidateKeyFile)
    if (!binding || !key) return c.json(await status('unavailable', null))
    try {
      const row = await latest()
      const previous = row ? decryptCandidate(key, binding, row.version, row.envelope) : null
      return c.json(await status('ready', previous?.metadata ?? null))
    } catch { return c.json(await status('unavailable', null)) }
    finally { key.fill(0) }
  })
  routes.post('/', async c => {
    const actor = await readSession(c, db)
    if (!actor || actor.user.role !== 'admin') return fail(c, 'forbidden')
    const key = readCandidateKey(config.candidateKeyFile)
    if (!binding || !key) return fail(c, 'payment_candidate_unavailable')
    try {
      const parsed = merchantCandidateInputSchema.safeParse(await jsonInput(c))
      if (!parsed.success) return invalidInput(c, parsed.error.issues)
      const row = await latest()
      const input = parsed.data
      if ((row?.version ?? null) !== input.baseVersion) return fail(c, 'conflict')
      let previous: ReturnType<typeof validateCandidate> | null
      try { previous = row ? decryptCandidate(key, binding, row.version, row.envelope) : null }
      catch { return fail(c, 'payment_candidate_unavailable') }
      const id = randomUUID(), now = Date.now()
      const candidate = validateCandidate(input, previous, id, now)
      const envelope = encryptCandidate(key, binding, candidate)
      const [result] = await db.batch([
        db.run(sql`insert into payment_candidates (version,envelope,created_at)
          select ${id},${envelope},${now} where ${actorGuard(actor)}
          and ((select version from payment_candidates order by sequence desc limit 1) is ${input.baseVersion})`),
        auditSuccess(db, c, actor, { action: 'payment_channel.save_candidate', resourceType: 'payment_channel', resourceId: id }),
      ])
      if (!result.rowsAffected) return fail(c, 'conflict')
      return c.json(await status('ready', candidate.metadata), 201)
    } catch (error) {
      if (error instanceof CandidateFieldError) return fail(c, 'invalid_input', [{ field: error.field, message: error.message }])
      throw error
    } finally { key.fill(0) }
  })
  return routes
}
