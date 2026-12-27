import { randomUUID } from 'node:crypto'
import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import type { Context, MiddlewareHandler } from 'hono'
import { auditEventSchema, isServerErrorCode, type AuditAction, type AuditEvent, type AuditDetails, type Identity, type ServerErrorCode } from '@starter/contracts'
import type { connectionGate } from '../db/connection-gate.js'
import type { Database } from '../db/client.js'
import { auditEvents } from '../db/schema.js'
import type { Env } from '../http.js'
import { actorGuard, readSession, type VerifiedSession } from '../auth/session.js'

type Subject = Pick<AuditEvent, 'action' | 'resourceType' | 'resourceId'>
function safeId(value: string | undefined | null) {
  const result = z.uuid().safeParse(value)
  return result.success ? result.data : null
}
function event(c: Context<Env>, subject: Subject, actor: Identity, outcome: 'success' | 'denied' | 'failed', errorCode: ServerErrorCode | null, details: AuditDetails = {}) {
  return auditEventSchema.parse({
    id: randomUUID(), occurredAt: Date.now(),
    actorId: actor.id, actorUsername: actor.username, actorRole: actor.role,
    ...subject, resourceId: safeId(subject.resourceId), outcome, errorCode, requestId: c.get('requestId'), details,
  })
}

/** Immediately follow a single-row mutation inside db.batch. changes() refers
 * to that statement, excluding triggers. A failed insert rolls back the write. */
export function auditSuccess(db: Database, c: Context<Env>, actor: VerifiedSession, subject: Subject, details: AuditDetails = {}) {
  return successWhen(db, c, actor, subject, details, sql`changes() = 1`)
}

/** For an external check with no preceding business mutation. Re-check the session after network I/O. */
export function auditCheck(db: Database, c: Context<Env>, actor: VerifiedSession, subject: Subject, details: AuditDetails) {
  return successWhen(db, c, actor, subject, details, actorGuard(actor))
}

function successWhen(db: Database, c: Context<Env>, actor: VerifiedSession, subject: Subject, details: AuditDetails, condition: SQL) {
  const e = event(c, subject, actor.user, 'success', null, details)
  return db.run(sql`insert into audit_events (id,occurred_at,actor_id,actor_username,actor_role,action,resource_type,resource_id,outcome,error_code,request_id,details)
    select ${e.id},${e.occurredAt},${e.actorId},${e.actorUsername},${e.actorRole},${e.action},${e.resourceType},${e.resourceId},${e.outcome},${e.errorCode},${e.requestId},${JSON.stringify(e.details)} where ${condition}`)
}

/** Observe failures of opted-in write routes. Never persist raw request data
 * or anonymous traffic. Success is recorded only by the atomic write batch. */
export function auditFailures(db: Database, action: AuditAction, resourceType: Subject['resourceType'], resource: 'none' | 'param' | 'self', run?: ReturnType<typeof connectionGate>): MiddlewareHandler<Env> {
  return async (c, next) => {
    const actor = run ? await run(false, () => readSession(c, db)) : await readSession(c, db)
    const subject = { action, resourceType, resourceId: resource === 'self' ? actor?.user.id ?? null : resource === 'param' ? safeId(c.req.param('id')) : null }
    await next()
    if (c.res.status < 400 || !actor) return
    let code: ServerErrorCode = 'internal_error'
    try {
      const body = await c.res.clone().json() as { error?: { code?: unknown } }
      if (typeof body.error?.code === 'string' && isServerErrorCode(body.error.code)) code = body.error.code
    } catch { /* No arbitrary response content in audit. */ }
    const outcome = c.res.status === 401 || c.res.status === 403 ? 'denied' : 'failed'
    try {
      const row = event(c, subject, actor.user, outcome, code)
      const write = async () => { await db.insert(auditEvents).values({ ...row, details: JSON.stringify(row.details) }) }
      if (run) await run(false, write); else await write()
    } catch {
      // Preserve the original error; failed audit storage has its own diagnostic.
      process.stderr.write(JSON.stringify({ event: 'audit.failure_record_failed', requestId: c.get('requestId') }) + '\n')
    }
  }
}
