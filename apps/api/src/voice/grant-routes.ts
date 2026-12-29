import { and, eq, isNull, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import { voiceGrantInputSchema, voiceGrantSchema } from '@starter/contracts'
import { auditFailures, auditSuccess } from '../audit/service.js'
import { actorGuard, readSession, validWrite } from '../auth/session.js'
import type { Config } from '../config.js'
import type { Database } from '../db/client.js'
import { deviceCredentials, devices, voiceGrants } from '../db/schema.js'
import { fail, invalidInput, jsonInput, type Env } from '../http.js'
import { changeGrant, followLease, servicesConfigured, voiceDeadline } from './grant.js'
import { voicePolicy, type MiniVoice } from './mini.js'

async function readGrant(db: Database, deviceId: string) {
  const [row] = await db.select({
    deviceRevision: devices.revision, status: devices.status,
    credentialId: deviceCredentials.pairingCodeId, installationId: deviceCredentials.installationId,
    credentialIssuedAt: deviceCredentials.issuedAt, grant: voiceGrants,
    leaseExpiresAt: sql<number | null>`(select max(ends_at) from rental_leases where device_id=devices.id)`,
    serverTime: sql<number>`cast(unixepoch('subsec')*1000 as integer)`,
  }).from(devices)
    .leftJoin(deviceCredentials, and(eq(deviceCredentials.deviceId, devices.id), isNull(deviceCredentials.revokedAt)))
    .leftJoin(voiceGrants, eq(voiceGrants.credentialId, deviceCredentials.pairingCodeId))
    .where(eq(devices.id, deviceId)).limit(1)
  return row
}

export function voiceGrantRoutes(db: Database, config: Config, runtime?: MiniVoice) {
  const routes = new Hono<Env>()
  const path = '/:id/voice-grant'
  routes.put(path, auditFailures(db, 'device.voice_grant', 'device', 'param'))
  routes.on(['GET', 'PUT'], path, async c => {
    c.header('Cache-Control', 'no-store')
    const actor = await readSession(c, db)
    if (!actor) return fail(c, 'unauthenticated')
    if (actor.user.role !== 'admin') return fail(c, 'forbidden')
    const write = c.req.method === 'PUT'
    if (write && !validWrite(c, config, actor.token)) return fail(c, 'csrf_denied')
    const id = z.uuid().safeParse(c.req.param('id'))
    if (!id.success) return fail(c, 'invalid_input')
    const deviceId = id.data
    const parsed = write ? voiceGrantInputSchema.safeParse(await jsonInput(c)) : null
    if (parsed && !parsed.success) return invalidInput(c, parsed.error.issues)
    const input = parsed?.data
    if (input && input.deviceId !== deviceId) return fail(c, 'invalid_input')
    const row = await readGrant(db, deviceId)
    if (!row || !config.deviceBinding) return fail(c, 'not_found')
    const { credentialId, installationId, credentialIssuedAt, deviceRevision, leaseExpiresAt, serverTime } = row
    if (row.status !== 'enabled' || !credentialId || !installationId || !credentialIssuedAt) return fail(c, 'conflict')
    const current = row.grant ?? followLease
    if (input && (deviceRevision !== input.deviceRevision || current.revision !== input.revision)) return fail(c, 'conflict')
    const policy = await voicePolicy(db, {
      snapshot: { deviceId, environment: config.deviceBinding.environment }, installationId, credentialIssuedAt,
    }, runtime)
    const configured = await servicesConfigured(db, config, policy)
    let result = current
    if (input) {
      const next = changeGrant(current, input, serverTime)
      if (!next) return fail(c, 'conflict')
      // Compare both the pairing and the grant again in the same statement that earns the audit.
      const [saved] = await db.batch([
        db.run(sql`insert into voice_grants (credential_id,mode,paused,expires_at,revision)
          select c.pairing_code_id,${next.mode},${Number(next.paused)},${next.expiresAt},${next.revision}
          from device_credentials c join devices d on d.id=c.device_id
          where d.id=${deviceId} and d.status='enabled' and d.revision=${deviceRevision}
            and c.pairing_code_id=${credentialId} and c.revoked_at is null and ${actorGuard(actor)}
          on conflict(credential_id) do update set mode=excluded.mode, paused=excluded.paused,
            expires_at=excluded.expires_at, revision=excluded.revision
          where voice_grants.revision=${input.revision}`),
        auditSuccess(db, c, actor, { action: 'device.voice_grant', resourceType: 'device', resourceId: deviceId },
          { voiceAction: input.action, voiceExpiresAt: next.expiresAt ?? undefined, revision: next.revision }),
      ])
      if (!saved.rowsAffected) return fail(c, 'conflict')
      result = next
    }
    const { mode, revision, paused, expiresAt } = result
    return c.json(voiceGrantSchema.parse({
      deviceId, deviceRevision, serverTime, leaseExpiresAt, mode, revision, paused, expiresAt,
      authorized: voiceDeadline(result, leaseExpiresAt) > serverTime,
      servicesConfigured: configured,
    }))
  })
  return routes
}
