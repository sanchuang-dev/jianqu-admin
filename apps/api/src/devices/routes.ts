import { Hono } from 'hono'
import { randomUUID } from 'node:crypto'
import { and, count, desc, eq, or, sql, getTableColumns } from 'drizzle-orm'
import { z } from 'zod'
import { deviceSchema, deviceCreateSchema, deviceEditSchema, deviceStatusInputSchema, deviceListQuerySchema, deviceListSchema, devicePairingSchema } from '@starter/contracts'
import { miniPairingInputSchema, miniPairingSchema, miniPairingStatusSchema } from '@starter/contracts'
import { actorGuard, readSession, validWrite } from '../auth/session.js'
import { devices } from '../db/schema.js'
import type { Database } from '../db/client.js'
import type { Config } from '../config.js'
import { fail, invalidInput, jsonInput, type Env } from '../http.js'
import { auditFailures, auditSuccess } from '../audit/service.js'
import { enrollLimit, issuePairing, miniPairingStatus, revokePairing } from './identity-service.js'

const projection = {
  ...getTableColumns(devices),
  pairedAt: sql<number|null>`(select issued_at from device_credentials where device_id=devices.id and revoked_at is null)`,
  lastPairedAt: sql<number|null>`(select max(issued_at) from device_credentials where device_id=devices.id)`,
  lastRevokedAt: sql<number|null>`(select max(t) from (select revoked_at as t from device_credentials where device_id=devices.id union all select invalidated_at as t from device_pairing_codes where device_id=devices.id and invalidation_reason in ('revoked','disabled','restore')))`,
  pairingCodeExpiresAt: sql<number|null>`(select expires_at from device_pairing_codes where device_id=devices.id and consumed_at is null and invalidated_at is null and expires_at>cast(unixepoch('subsec')*1000 as integer))`,
}
type ProjectedDevice = typeof devices.$inferSelect & {pairedAt:number|null;lastPairedAt:number|null;lastRevokedAt:number|null;pairingCodeExpiresAt:number|null}
const uuid = z.uuid()
function duplicateCode(error: unknown) {
  for (let e = error, i = 0; e instanceof Error && i < 5; e = e.cause, i++) {
    if (e.message.includes('UNIQUE constraint failed: devices.asset_code')) return true
  }
  return false
}

export function deviceRoutes(db: Database, config: Config) {
  const routes = new Hono<Env>()
  const pairingAvailable = Boolean(config.deviceBinding && config.devicePairingKey)
  const publicDevice = ({id,assetCode,displayName,terminalType,status,revision,createdAt,updatedAt,pairedAt,lastPairedAt,lastRevokedAt,pairingCodeExpiresAt}:ProjectedDevice)=>deviceSchema.parse({deviceId:id,assetCode,displayName,terminalType,status,revision,createdAt,updatedAt,pairedAt,lastPairedAt,lastRevokedAt,pairingCodeExpiresAt,paired:pairedAt!==null,pairingAvailable})
  const readDevice = async(id:string)=> (await db.select(projection).from(devices).where(eq(devices.id,id)).limit(1))[0]
  const requireDevice = async(id:string)=>{const row=await readDevice(id);if(!row)throw new Error('Device missing after successful mutation');return publicDevice(row)}
  routes.post('/', auditFailures(db, 'device.create', 'device', 'none'))
  routes.put('/:id', auditFailures(db, 'device.edit', 'device', 'param'))
  routes.put('/:id/status', auditFailures(db, 'device.status', 'device', 'param'))
  routes.post('/:id/pairing-code', auditFailures(db,'device.pairing_code','device','param'))
  routes.post('/:id/mini-pairing', auditFailures(db,'device.pairing_code','device','param'))
  routes.post('/:id/revoke', auditFailures(db,'device.revoke','device','param'))
  routes.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    const actor = await readSession(c, db)
    if (!actor) return fail(c, 'unauthenticated')
    if (c.req.method !== 'GET' && !validWrite(c, config, actor.token)) return fail(c, 'csrf_denied')
    await next()
  })
  routes.get('/', async c => {
    const parsed = deviceListQuerySchema.safeParse(c.req.query())
    if (!parsed.success) return invalidInput(c, parsed.error.issues)
    const { page, pageSize, search, status } = parsed.data
    const pattern = '%' + (search ?? '').replace(/[\\%_]/g, char => '\\' + char) + '%'
    const where = and(search ? or(sql`${devices.assetCode} like ${pattern} escape '\\'`, sql`${devices.displayName} like ${pattern} escape '\\'`) : undefined, status ? eq(devices.status, status) : undefined)
    const [[total], rows] = await db.batch([
      db.select({ total: count() }).from(devices).where(where),
      db.select(projection).from(devices).where(where).orderBy(desc(devices.createdAt), desc(devices.id)).limit(pageSize).offset((page - 1) * pageSize),
    ])
    return c.json(deviceListSchema.parse({ total: total?.total ?? 0, rows: rows.map(publicDevice) }))
  })
  routes.get('/:id', async c => {
    const id = uuid.safeParse(c.req.param('id'))
    if (!id.success) return fail(c, 'invalid_input')
    const row = await readDevice(id.data)
    return row ? c.json(publicDevice(row)) : fail(c, 'not_found')
  })
  routes.post('/', async c => {
    const parsed = deviceCreateSchema.safeParse(await jsonInput(c))
    if (!parsed.success) return invalidInput(c, parsed.error.issues)
    const actor = await readSession(c, db)
    if (!actor) return fail(c, 'unauthenticated')
    if (parsed.data.terminalType !== undefined && actor.user.role !== 'admin') return fail(c, 'forbidden')
    const id = randomUUID(), now = Date.now()
    const row = { id, ...parsed.data, status: 'enabled' as const, revision: 1, createdAt: now, updatedAt: now }
    try {
      const [result] = await db.batch([
        db.run(sql`insert into devices (id,asset_code,display_name,terminal_type,status,revision,created_at,updated_at) select ${id},${row.assetCode},${row.displayName},${row.terminalType ?? null},${row.status},1,${now},${now} where ${actorGuard(actor)}`),
        auditSuccess(db, c, actor, { action: 'device.create', resourceType: 'device', resourceId: id }, { enabled: true, terminalType: row.terminalType }),
      ])
      return result.rowsAffected ? c.json(await requireDevice(id), 201) : fail(c, 'forbidden')
    } catch (error) { if (duplicateCode(error)) return fail(c, 'conflict'); throw error }
  })
  routes.put('/:id', async c => {
    const id = uuid.safeParse(c.req.param('id'))
    if (!id.success) return fail(c, 'invalid_input')
    const parsed = deviceEditSchema.safeParse(await jsonInput(c))
    if (!parsed.success) return invalidInput(c, parsed.error.issues)
    const actor = await readSession(c, db)
    if (!actor) return fail(c, 'unauthenticated')
    const { displayName, terminalType, revision } = parsed.data
    if (terminalType !== undefined && actor.user.role !== 'admin') return fail(c, 'forbidden')
    const [[row]] = await db.batch([
      db.update(devices).set({ displayName, terminalType, revision: sql`${devices.revision} + 1`, updatedAt: Date.now() })
        .where(and(eq(devices.id, id.data), actorGuard(actor), sql`${devices.revision}<9007199254740991`,
          revision === undefined ? undefined : eq(devices.revision, revision))).returning(),
      auditSuccess(db, c, actor, { action: 'device.edit', resourceType: 'device', resourceId: id.data }, { terminalType }),
    ])
    if (!row && !await readSession(c, db)) return fail(c, 'unauthenticated')
    if (!row && await readDevice(id.data)) return fail(c,'conflict')
    return row ? c.json(await requireDevice(id.data)) : fail(c, 'not_found')
  })
  routes.put('/:id/status', async c => {
    const actor = await readSession(c, db)
    if (!actor) return fail(c, 'unauthenticated')
    if (actor.user.role !== 'admin') return fail(c, 'forbidden')
    const id = uuid.safeParse(c.req.param('id'))
    if (!id.success) return fail(c, 'invalid_input')
    const parsed = deviceStatusInputSchema.safeParse(await jsonInput(c))
    if (!parsed.success) return invalidInput(c, parsed.error.issues)
    // The database disable trigger revokes credentials and pending codes in this same audited transaction.
    const [[row]] = await db.batch([
      db.update(devices).set({ status: parsed.data.status, revision: sql`${devices.revision} + 1`, updatedAt: Date.now() }).where(and(eq(devices.id, id.data), actorGuard(actor), sql`${devices.revision}<9007199254740991`)).returning(),
      auditSuccess(db, c, actor, { action: 'device.status', resourceType: 'device', resourceId: id.data }, { enabled: parsed.data.status === 'enabled' }),
    ])
    if (!row && !await readSession(c, db)) return fail(c, 'unauthenticated')
    if (!row && await readDevice(id.data)) return fail(c,'conflict')
    return row ? c.json(await requireDevice(id.data)) : fail(c, 'not_found')
  })
  routes.post('/:id/pairing-code',async c=>{
    const actor=await readSession(c,db)
    if(!actor)return fail(c,'unauthenticated')
    if(actor.user.role!=='admin')return fail(c,'forbidden')
    if(!pairingAvailable||!config.devicePairingKey)return fail(c,'not_found')
    const id=uuid.safeParse(c.req.param('id'))
    if(!id.success)return fail(c,'invalid_input')
    const result=await issuePairing(db,config.devicePairingKey,actor,id.data,c.get('requestId'))
    return result.ok?c.json(devicePairingSchema.parse(result.value),201):fail(c,result.code)
  })
  routes.post('/:id/mini-pairing', async c => {
    const actor = await readSession(c, db)
    if (!actor) return fail(c, 'unauthenticated')
    if (actor.user.role !== 'admin') return fail(c, 'forbidden')
    if (config.deviceBinding?.environment !== 'TEST' || !config.devicePairingKey) return fail(c, 'not_found')
    const id = uuid.safeParse(c.req.param('id'))
    if (!id.success) return fail(c, 'invalid_input')
    const input = miniPairingInputSchema.safeParse(await jsonInput(c))
    if (!input.success) return invalidInput(c, input.error.issues)
    const result = await issuePairing(db, config.devicePairingKey, actor, id.data, c.get('requestId'), input.data)
    return result.ok ? c.json(miniPairingSchema.parse(result.value), 201) : fail(c, result.code)
  })
  routes.post('/:id/mini-pairing/status', async c => {
    const actor = await readSession(c, db)
    if (!actor) return fail(c, 'unauthenticated')
    if (actor.user.role !== 'admin') return fail(c, 'forbidden')
    if (config.deviceBinding?.environment !== 'TEST' || !config.devicePairingKey) return fail(c, 'not_found')
    const id = uuid.safeParse(c.req.param('id'))
    if (!id.success) return fail(c, 'invalid_input')
    const retry = await enrollLimit(db, actor.user.id, 'mini-status')
    if (retry !== null) {
      c.header('Retry-After', String(retry))
      return fail(c, 'rate_limited')
    }
    const input = miniPairingInputSchema.safeParse(await jsonInput(c))
    if (!input.success) return invalidInput(c, input.error.issues)
    const result = await miniPairingStatus(db, config.devicePairingKey, input.data, id.data)
    return result ? c.json(miniPairingStatusSchema.parse(result)) : fail(c, 'not_found')
  })
  routes.post('/:id/revoke',async c=>{
    const actor=await readSession(c,db)
    if(!actor)return fail(c,'unauthenticated')
    if(actor.user.role!=='admin')return fail(c,'forbidden')
    if(!config.deviceBinding)return fail(c,'not_found')
    const id=uuid.safeParse(c.req.param('id'))
    if(!id.success)return fail(c,'invalid_input')
    const result=await revokePairing(db,actor,id.data,c.get('requestId'))
    return result.ok?c.body(null,204):fail(c,result.code)
  })
  return routes
}
