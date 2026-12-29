import { randomBytes, randomUUID } from 'node:crypto'
import { Hono, type Context, type Handler } from 'hono'
import { and, desc, eq, isNull, sql } from 'drizzle-orm'
import { z } from 'zod'
import { drillAccessSchema, drillBindingSchema, drillDeskSchema, drillOutcome, drillRelaySchema, drillRowSchema } from '@starter/contracts'
import type { Config } from '../config.js'
import type { Database } from '../db/client.js'
import { deviceCredentials, devices, miniDrillBindings as bindings, miniDrills as cases } from '../db/schema.js'
import { auditFailures, auditSuccess } from '../audit/service.js'
import { actorGuard, readSession, validWrite, type VerifiedSession } from '../auth/session.js'
import { fail, jsonInput, type Env } from '../http.js'
import { activeBinding, allowedDevice, deskRow, forgetFix, hashAccess, readDrillGrant, relay, type Grant } from './drill-service.js'

export function drillDeviceRoutes(db: Database, config: Config) {
  const routes = new Hono<Env>()
  routes.post('/sos', async (c, next) => {
    const authorization = c.req.header('Authorization') ?? ''
    if (!authorization.startsWith('MiniDrill ')) return next()
    if (config.deviceBinding?.environment !== 'TEST') return fail(c, 'not_found')
    const code = drillAccessSchema.shape.code.safeParse(authorization.slice(10))
    if (!code.success) return fail(c, 'device_credential_invalid')
    const input = drillRelaySchema.safeParse(await jsonInput(c))
    if (!input.success) return fail(c, 'invalid_input')
    const grant = await readDrillGrant(config.computeHome)
    if (!grant) return fail(c, 'not_found')
    const result = await relay(db, grant, code.data, input.data)
    if (!result) return fail(c, 'device_credential_invalid')
    return c.json(result.reply, result.created ? 201 : 200)
  })
  return routes
}

export function drillAdminRoutes(db: Database, config: Config) {
  const routes = new Hono<Env>()
  const authorize = (handle: (c: Context<Env>, actor: VerifiedSession, grant: Grant) => Promise<Response>): Handler<Env> => async c => {
    c.header('Cache-Control', 'no-store')
    const actor = await readSession(c, db)
    if (!actor) return fail(c, 'unauthenticated')
    if (actor.user.role !== 'admin') return fail(c, 'forbidden')
    if (c.req.method === 'POST' && !validWrite(c, config, actor.token)) return fail(c, 'csrf_denied')
    const grant = config.deviceBinding?.environment === 'TEST' ? await readDrillGrant(config.computeHome) : null
    if (!grant) return fail(c, 'not_found')
    return handle(c, actor, grant)
  }
  routes.post('/bind', auditFailures(db, 'sos.drill_bind', 'sos', 'none'))
  routes.post('/revoke', auditFailures(db, 'sos.drill_revoke', 'sos', 'none'))
  routes.post('/:id/accept', auditFailures(db, 'sos.drill_accept', 'sos', 'param'))
  routes.post('/:id/close', auditFailures(db, 'sos.drill_close', 'sos', 'param'))
  routes.get('/', authorize(async (c, _actor, grant) => {
    const now = Date.now()
    const [[device], [binding], rows] = await db.batch([
      db.select({ assetCode: devices.assetCode, issuedAt: deviceCredentials.issuedAt }).from(devices)
        .leftJoin(deviceCredentials, allowedDevice(grant)).where(eq(devices.id, grant.deviceId)),
      db.select({ elderId: bindings.elderId, expiresAt: bindings.expiresAt }).from(bindings).where(activeBinding(grant, now)),
      db.select().from(cases).where(eq(cases.deviceId, grant.deviceId))
        .orderBy(desc(isNull(cases.closedAt)), desc(cases.receivedAt)).limit(50),
    ])
    if (!device) return fail(c, 'not_found')
    const available = !!device.issuedAt && now < grant.expiresAt
    return c.json(drillDeskSchema.parse({ deviceId: grant.deviceId, assetCode: device.assetCode,
      available, binding: available ? binding ?? null : null, rows: rows.map(deskRow) }))
  }))
  routes.post('/bind', authorize(async (c, actor, grant) => {
    const input = drillBindingSchema.safeParse(await jsonInput(c))
    if (!input.success || input.data.deviceId !== grant.deviceId) return fail(c, 'invalid_input')
    const code = randomBytes(12).toString('base64url')
    const now = Date.now(), expiresAt = Math.min(grant.expiresAt, now + 2 * 3600_000)
    if (expiresAt <= now) return fail(c, 'conflict')
    const bindingId = randomUUID()
    const [, , [bound]] = await db.batch([
      db.run(sql`insert into mini_drill_bindings (device_id,installation_id,issued_at,elder_id,token_hash,expires_at,binding_id)
        select ${grant.deviceId}, ${grant.installationId}, ${grant.credentialIssuedAt}, ${input.data.elderId},
        ${hashAccess(code)}, ${expiresAt}, ${bindingId} from devices inner join device_credentials on ${allowedDevice(grant)}
        where ${actorGuard(actor)} and not exists (select 1 from mini_drills where device_id=${grant.deviceId} and closed_at is null)
        on conflict(device_id) do update set installation_id=excluded.installation_id, issued_at=excluded.issued_at,
        elder_id=excluded.elder_id, token_hash=excluded.token_hash, expires_at=excluded.expires_at, binding_id=excluded.binding_id`),
      auditSuccess(db, c, actor, { action: 'sos.drill_bind', resourceType: 'sos', resourceId: grant.deviceId }),
      db.select({ id: bindings.bindingId }).from(bindings).where(eq(bindings.bindingId, bindingId)),
    ])
    if (!bound) return fail(c, 'conflict')
    return c.json(drillAccessSchema.parse({ code, expiresAt }))
  }))
  routes.post('/revoke', authorize(async (c, actor, grant) => {
    const input = drillBindingSchema.pick({ deviceId: true }).safeParse(await jsonInput(c))
    if (!input.success || input.data.deviceId !== grant.deviceId) return fail(c, 'invalid_input')
    const [deleted] = await db.batch([
      db.delete(bindings).where(and(eq(bindings.deviceId, grant.deviceId), actorGuard(actor))).returning({ id: bindings.bindingId }),
      auditSuccess(db, c, actor, { action: 'sos.drill_revoke', resourceType: 'sos', resourceId: grant.deviceId }),
    ])
    return deleted.length ? c.body(null, 204) : fail(c, 'conflict')
  }))
  for (const command of ['accept', 'close'] as const) {
    routes.post('/:id/' + command, authorize(async (c, actor, grant) => {
      const id = z.uuid().safeParse(c.req.param('id'))
      if (!id.success) return fail(c, 'invalid_input')
      const accept = command === 'accept'
      const input = accept ? null : z.strictObject({ outcome: drillOutcome }).safeParse(await jsonInput(c))
      if (input && !input.success) return fail(c, 'invalid_input')
      const [rows] = await db.batch([
        db.update(cases).set(input ? { closedAt: Date.now(), closedBy: actor.user.username, outcome: input.data.outcome }
          : { acceptedAt: Date.now(), acceptedBy: actor.user.username })
          .where(and(eq(cases.deviceId, grant.deviceId), eq(cases.receiptId, id.data), actorGuard(actor),
            isNull(cases.closedAt), accept ? isNull(cases.acceptedAt) : eq(cases.acceptedBy, actor.user.username))).returning(),
        auditSuccess(db, c, actor, { action: accept ? 'sos.drill_accept' : 'sos.drill_close', resourceType: 'sos', resourceId: id.data }),
      ])
      if (!rows[0]) return fail(c, 'conflict')
      if (!accept) forgetFix(id.data)
      return c.json(drillRowSchema.parse(deskRow(rows[0])))
    }))
  }
  return routes
}
