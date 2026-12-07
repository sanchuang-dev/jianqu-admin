import { Hono } from 'hono'
import { randomUUID } from 'node:crypto'
import { desc, eq, sql } from 'drizzle-orm'
import { diagnosisRequestSchema, paymentDiagnosisSchema, remoteDiagnosisSchema } from '@starter/contracts'
import { actorGuard, readSession, validWrite } from '../auth/session.js'
import { auditFailures, auditSuccess } from '../audit/service.js'
import type { Database } from '../db/client.js'
import type { connectionGate } from '../db/connection-gate.js'
import { paymentCandidates, paymentDiagnosis } from '../db/schema.js'
import type { Config } from '../config.js'
import { fail, invalidInput, jsonInput, type Env } from '../http.js'
import { decryptCandidate, readCandidateKey, type StoredCandidate } from './candidate-credentials.js'
import { diagnosticCooldown, diagnoseCandidate, localDiagnosis } from './candidate-diagnosis.js'

export function diagnosisRoutes(db: Database, config: Config, run: ReturnType<typeof connectionGate>, fetcher: typeof fetch) {
  const routes = new Hono<Env>()
  const binding = config.deviceBinding
  const latest = async () => (await db.select().from(paymentCandidates).orderBy(desc(paymentCandidates.sequence)).limit(1))[0]
  const attempt = async () => (await db.select().from(paymentDiagnosis).where(eq(paymentDiagnosis.singleton, 1)).limit(1))[0]
  async function loadCandidate() {
    const key = readCandidateKey(config.candidateKeyFile)
    if (!binding || !key) return { kind: 'unavailable' as const }
    try {
      const row = await latest()
      return row ? { kind: 'ready' as const, candidate: decryptCandidate(key, binding, row.version, row.envelope) } : { kind: 'missing' as const }
    } catch { return { kind: 'unavailable' as const } }
    finally { key.fill(0) }
  }
  async function snapshot(candidate: StoredCandidate) {
    const row = await attempt(), now = Date.now(), version = candidate.metadata.version
    const current = row?.version === version ? row : undefined
    let stored: unknown
    try { stored = current?.result ? JSON.parse(current.result) : null } catch { stored = null }
    const parsed = remoteDiagnosisSchema.safeParse(stored)
    return paymentDiagnosisSchema.parse({
      version, localCheckedAt: now, local: localDiagnosis(candidate, now),
      remoteAllowed: config.diagnosticsEnabled,
      nextAllowedAt: row && row.startedAt + diagnosticCooldown > now ? row.startedAt + diagnosticCooldown : null,
      running: Boolean(current && !current.result && current.startedAt + diagnosticCooldown > now),
      remote: parsed.success && parsed.data.version === version ? parsed.data : null,
    })
  }
  routes.use('*', async (c, next) => { c.header('Cache-Control','no-store'); await next() })
  routes.post('/', auditFailures(db, 'payment_channel.diagnose', 'payment_channel', 'none', run))
  routes.get('/', c => run(false, async () => {
    const actor = await readSession(c, db)
    if (!actor) return fail(c, 'unauthenticated')
    if (actor.user.role !== 'admin') return fail(c, 'forbidden')
    const loaded = await loadCandidate()
    if (loaded.kind !== 'ready') return fail(c, loaded.kind === 'missing' ? 'not_found' : 'payment_candidate_unavailable')
    return c.json(await snapshot(loaded.candidate))
  }))
  routes.post('/', async c => {
    const prepared = await run(true, async () => {
      const actor = await readSession(c, db)
      if (!actor) return { error: fail(c, 'unauthenticated') }
      if (actor.user.role !== 'admin' || !config.diagnosticsEnabled || !binding) return { error: fail(c, 'forbidden') }
      if (!validWrite(c, config, actor.token)) return { error: fail(c, 'csrf_denied') }
      const parsed = diagnosisRequestSchema.safeParse(await jsonInput(c))
      if (!parsed.success) return { error: invalidInput(c, parsed.error.issues) }
      const loaded = await loadCandidate()
      if (loaded.kind !== 'ready') return { error: fail(c, loaded.kind === 'missing' ? 'not_found' : 'payment_candidate_unavailable') }
      const candidate = loaded.candidate, now = Date.now(), id = randomUUID(), version = candidate.metadata.version
      if (version !== parsed.data.version) return { error: fail(c, 'conflict') }
      if (!localDiagnosis(candidate, now).valid) return { error: fail(c, 'invalid_input') }
      // Persist the reservation before I/O; globally rate-limited across versions and restarts.
      const [result] = await db.batch([
        db.run(sql`insert into payment_diagnosis (singleton,version,attempt_id,started_at,result)
          select 1,${version},${id},${now},null where ${actorGuard(actor)}
          and (select version from payment_candidates order by sequence desc limit 1)=${version}
          on conflict(singleton) do update set version=excluded.version,attempt_id=excluded.attempt_id,started_at=excluded.started_at,result=null
          where payment_diagnosis.started_at <= ${now - diagnosticCooldown}`),
        auditSuccess(db, c, actor, { action:'payment_channel.diagnose', resourceType:'payment_channel', resourceId:version }),
      ])
      if (!result.rowsAffected) return { error: fail(c, 'rate_limited') }
      return { candidate, actor, id, environment: binding.environment }
    })
    if ('error' in prepared) return prepared.error
    // Never hold the SQLite gate/transaction while awaiting a provider.
    const result = remoteDiagnosisSchema.parse(await diagnoseCandidate(prepared.candidate, prepared.environment, fetcher, c.req.raw.signal))
    return run(true, async () => {
      const version = prepared.candidate.metadata.version
      const saved = await db.run(sql`update payment_diagnosis set result=${JSON.stringify(result)}
        where singleton=1 and attempt_id=${prepared.id} and version=${version} and ${actorGuard(prepared.actor)}
        and (select version from payment_candidates order by sequence desc limit 1)=${version}`)
      if (!saved.rowsAffected) return fail(c, 'conflict')
      return c.json(await snapshot(prepared.candidate))
    })
  })
  return routes
}
