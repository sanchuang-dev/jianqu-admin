import { randomBytes, randomUUID } from 'node:crypto'
import { Hono, type Context, type Handler } from 'hono'
import { and, desc, eq, exists, inArray, isNotNull, isNull, ne, notExists, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import {
  deviceTokenSchema, drillAccessSchema, drillBindingSchema, drillCloseSchema, drillDeskSchema,
  drillProgressSchema, drillRelaySchema, drillRowSchema, drillVerificationActions, drillWifiSchema,
} from '@starter/contracts'
import type { Config } from '../config.js'
import type { Database } from '../db/client.js'
import { deviceCredentials, devices, miniDrillBindings as bindings, miniDrills as cases, miniDrillSteps as steps, users } from '../db/schema.js'
import { auditFailures, auditSuccess } from '../audit/service.js'
import { actorGuard, readSession, validWrite, type VerifiedSession } from '../auth/session.js'
import { fail, jsonInput, type Env } from '../http.js'
import { activeBinding, allowedDevice, deskRow, forgetFix, hashAccess, readDrillGrant, relay, type Grant } from './drill-service.js'

export function drillDeviceRoutes(db: Database, config: Config) {
  const routes = new Hono<Env>()
  routes.post('/sos', async (c, next) => {
    // The marker only selects a handler. It conveys no authority.
    if (c.req.query('drill') === undefined) return next()
    if (new URL(c.req.url).search !== '?drill=mini') return fail(c, 'invalid_input')
    if (config.deviceBinding?.environment !== 'TEST') return fail(c, 'not_found')
    const token = deviceTokenSchema.safeParse(/^Bearer ([A-Za-z0-9_-]+)$/i.exec(c.req.header('Authorization') ?? '')?.[1])
    if (!token.success) return fail(c, 'device_credential_invalid')
    const input = drillWifiSchema.safeParse(await jsonInput(c))
    if (!input.success) return fail(c, 'invalid_input')
    const grant = await readDrillGrant(config.computeHome)
    if (!grant) return fail(c, 'not_found')
    const result = await relay(db, grant, { token: token.data, input: input.data })
    if (!result) return fail(c, 'device_credential_invalid')
    return c.json(result.reply, result.created ? 201 : 200)
  })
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
    const result = await relay(db, grant, { code: code.data, input: input.data })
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
  routes.post('/:id/progress', auditFailures(db, 'sos.drill_progress', 'sos', 'param'))
  routes.post('/:id/close', auditFailures(db, 'sos.drill_close', 'sos', 'param'))
  // Recheck in the write predicate. A stale desk must not displace an active owner.
  const unavailable = and(isNotNull(cases.acceptedAt), isNull(cases.closedAt),
    notExists(db.select({ id: users.id }).from(users)
      .where(and(eq(users.id, cases.ownerId), eq(users.role, 'admin'), eq(users.enabled, true)))))
  routes.get('/', authorize(async (c, _actor, grant) => {
    const now = Date.now()
    const order = [desc(isNull(cases.closedAt)), desc(cases.receivedAt), desc(cases.receiptId)]
    // Never strand an open receipt behind the history limit.
    const forDevice = eq(cases.deviceId, grant.deviceId)
    const recent = db.select({ id: cases.receiptId }).from(cases).where(forDevice).orderBy(...order).limit(50)
    const visible = and(forDevice, or(isNull(cases.closedAt), inArray(cases.receiptId, recent)))
    const page = db.select({ id: cases.receiptId }).from(cases).where(visible)
    const [[device], [binding], rows, history, stranded] = await db.batch([
      db.select({ assetCode: devices.assetCode, issuedAt: deviceCredentials.issuedAt }).from(devices)
        .leftJoin(deviceCredentials, allowedDevice(grant)).where(eq(devices.id, grant.deviceId)),
      db.select({ elderId: bindings.elderId, expiresAt: bindings.expiresAt }).from(bindings).where(activeBinding(grant, now)),
      db.select().from(cases).where(visible).orderBy(...order),
      db.select().from(steps).where(inArray(steps.receiptId, page)).orderBy(steps.version),
      db.select({ id: cases.receiptId }).from(cases).where(and(forDevice, unavailable)),
    ])
    if (!device) return fail(c, 'not_found')
    const unstaffed = new Set(stranded.map(row => row.id))
    const available = !!device.issuedAt && now < grant.expiresAt
    return c.json(drillDeskSchema.parse({ deviceId: grant.deviceId, assetCode: device.assetCode,
      available, binding: available ? binding ?? null : null,
      rows: rows.map(row => ({
        ...deskRow(db, row, history.filter(step => step.receiptId === row.receiptId)),
        ...(unstaffed.has(row.receiptId) ? { ownerUnavailable: true } : {}),
      })) }))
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
  const historyFor = (id: string) => db.select().from(steps).where(eq(steps.receiptId, id)).orderBy(steps.version)
  const openCase = (grant: Grant, id: string, actor: VerifiedSession) => and(
    eq(cases.deviceId, grant.deviceId), eq(cases.receiptId, id), isNull(cases.closedAt), actorGuard(actor))
  routes.post('/:id/progress', authorize(async (c, actor, grant) => {
    const id = z.uuid().safeParse(c.req.param('id'))
    const input = drillProgressSchema.safeParse(await jsonInput(c))
    if (!id.success || !input.success) return fail(c, 'invalid_input')
    const { action, version } = input.data
    const takeover = action === 'takeover'
    const request = action === 'handoff'
    const finish = takeover || action === 'cancel_handoff'
    const [rows, , , history] = await db.batch([
      db.update(cases).set({ version: version + 1,
        ...(takeover ? { ownerId: actor.user.id } : {}),
        ...(request || finish ? { handoffPending: request } : {}),
      }).where(and(openCase(grant, id.data, actor), eq(cases.version, version), isNotNull(cases.acceptedAt),
        takeover ? or(and(ne(cases.ownerId, actor.user.id), eq(cases.handoffPending, true)), unavailable)
          : and(eq(cases.ownerId, actor.user.id), request || finish ? eq(cases.handoffPending, finish) : undefined))).returning(),
      // Both inserts depend on the preceding mutation winning its version check.
      db.run(sql`insert into mini_drill_steps(receipt_id, version, action, actor_id, actor_username, occurred_at)
        select ${id.data}, ${version + 1}, ${action}, ${actor.user.id}, ${actor.user.username}, ${Date.now()} where changes() = 1`),
      auditSuccess(db, c, actor, { action: 'sos.drill_progress', resourceType: 'sos', resourceId: id.data }),
      historyFor(id.data),
    ])
    if (!rows[0]) return fail(c, 'conflict')
    return c.json(drillRowSchema.parse(deskRow(db, rows[0], history)))
  }))
  for (const command of ['accept', 'close'] as const) {
    routes.post('/:id/' + command, authorize(async (c, actor, grant) => {
      const id = z.uuid().safeParse(c.req.param('id'))
      if (!id.success) return fail(c, 'invalid_input')
      const accept = command === 'accept'
      const input = accept ? null : drillCloseSchema.safeParse(await jsonInput(c))
      if (input && !input.success) return fail(c, 'invalid_input')
      const verified = exists(db.select({ version: steps.version }).from(steps)
        .where(and(eq(steps.receiptId, id.data), inArray(steps.action, drillVerificationActions))))
      const [rows, , history] = await db.batch([
        db.update(cases).set(input ? {
          closedAt: Date.now(), closedBy: actor.user.username, outcome: input.data.outcome,
          version: sql`${cases.version} + 1`, handoffPending: false,
        } : { acceptedAt: Date.now(), acceptedBy: actor.user.username, ownerId: actor.user.id, version: 1 })
          .where(and(openCase(grant, id.data, actor),
            input ? and(eq(cases.ownerId, actor.user.id), eq(cases.version, input.data.version), verified) : isNull(cases.acceptedAt))).returning(),
        auditSuccess(db, c, actor, { action: accept ? 'sos.drill_accept' : 'sos.drill_close', resourceType: 'sos', resourceId: id.data }),
        historyFor(id.data),
      ])
      if (!rows[0]) return fail(c, 'conflict')
      if (!accept) forgetFix(db, id.data)
      return c.json(drillRowSchema.parse(deskRow(db, rows[0], history)))
    }))
  }
  return routes
}
