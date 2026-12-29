import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { and, eq, gt, isNull } from 'drizzle-orm'
import { z } from 'zod'
import { drillPositionSchema, drillReplySchema, type drillRelaySchema, type drillWifiSchema, type DrillRow } from '@starter/contracts'
import { authenticatedDevice } from '../devices/identity-service.js'
import type { Database } from '../db/client.js'
import { deviceCredentials, devices, miniDrillBindings as bindings, miniDrills as cases, miniDrillSteps as steps } from '../db/schema.js'

const grantSchema = z.strictObject({
  deviceId: z.uuid(), installationId: z.uuidv4(), credentialIssuedAt: z.int().positive(),
  key: z.string().regex(/^[0-9a-f]{64}$/), expiresAt: z.int().positive(),
})
export type Grant = z.infer<typeof grantSchema>
export async function readDrillGrant(home?: string) {
  if (!home) return null
  try {
    const file = await open(join(home, 'mini-drill.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = await file.stat()
      if (!stat.isFile() || stat.size > 1024 || (process.platform !== 'win32' &&
          ((stat.mode & 0o027) !== 0 || (stat.uid !== 0 && stat.uid !== process.getuid?.())))) return null
      const bytes = Buffer.alloc(1025)
      const { bytesRead } = await file.read(bytes)
      if (bytesRead !== stat.size) return null
      return grantSchema.parse(JSON.parse(bytes.toString('utf8', 0, bytesRead)))
    } finally { await file.close() }
  } catch { return null } // A missing or invalid opt-in disables the entire relay.
}

export function allowedDevice(grant: Grant) {
  return and(eq(devices.id, grant.deviceId), eq(devices.terminalType, 'esp32'), eq(devices.status, 'enabled'),
    eq(deviceCredentials.deviceId, devices.id), isNull(deviceCredentials.revokedAt),
    eq(deviceCredentials.installationId, grant.installationId), eq(deviceCredentials.issuedAt, grant.credentialIssuedAt))
}
export function activeBinding(grant: Grant, now: number) {
  return and(eq(bindings.deviceId, grant.deviceId), eq(bindings.installationId, grant.installationId),
    eq(bindings.issuedAt, grant.credentialIssuedAt), gt(bindings.expiresAt, now))
}
export function hashAccess(code: string) {
  return createHash('sha256').update(code).digest('hex')
}

type Row = typeof cases.$inferSelect
export function stage(row: Row) {
  return row.closedAt ? 'closed' : row.acceptedAt ? 'accepted' : 'received'
}
// No phone coordinates in SQLite, backups, receipts or audit. A restart discards fixes.
type Point = z.infer<typeof drillPositionSchema>
type Fix = { point: Point, timer: NodeJS.Timeout }
const fixes = new WeakMap<Database, Map<string, Fix>>()
export function forgetFix(db: Database, id: string) {
  const store = fixes.get(db)
  const fix = store?.get(id)
  if (fix) clearTimeout(fix.timer)
  store?.delete(id)
}
function rememberFix(db: Database, id: string, point: Point) {
  const store = fixes.get(db) ?? new Map<string, Fix>()
  if (store.size >= 32) forgetFix(db, store.keys().next().value!)
  const timer = setTimeout(() => forgetFix(db, id), 10 * 60_000)
  timer.unref()
  store.set(id, { point, timer })
  fixes.set(db, store)
}

export function deskRow(db: Database, row: Row, stepsForRow: (typeof steps.$inferSelect)[]): DrillRow {
  const { receiptId, elderId, receivedAt, wifiAt, cellularAt, acceptedBy, acceptedAt,
    handoffPending, version, closedBy, closedAt, outcome, simulatedAt } = row
  const history = stepsForRow.map(step => ({ action: step.action, by: step.actorUsername, at: step.occurredAt }))
  const owner = history.reduce((name, step) => step.action === 'takeover' ? step.by : name, acceptedBy)
  return { receiptId, elderId, receivedAt, wifiAt, cellularAt, acceptedBy, acceptedAt, owner,
    handoffPending, version, history, closedBy, closedAt, outcome, stage: stage(row),
    position: closedAt ? null : simulatedAt ? { source: 'simulation', latitude: 23.13, longitude: 113.26, accuracyM: 50, sampledAt: simulatedAt }
      : fixes.get(db)?.get(receiptId)?.point ?? null }
}

function tag(grant: Grant, body: Buffer) {
  return createHmac('sha256', Buffer.from(grant.key, 'hex')).update(body).digest().subarray(0, 10)
}
type Submission =
  | { code: string, input: z.infer<typeof drillRelaySchema> }
  | { token: string, input: z.infer<typeof drillWifiSchema> }

export async function relay(db: Database, grant: Grant, submission: Submission) {
  const { input } = submission
  const result = await db.transaction(async tx => {
    const now = Date.now()
    if (grant.expiresAt <= now) return null
    if ('token' in submission) {
      const device = await authenticatedDevice(tx, submission.token)
      if (!device.ok || device.value.deviceId !== grant.deviceId) return null
    }
    const [binding] = await tx.select({ id: bindings.bindingId, elder: bindings.elderId }).from(bindings)
      .innerJoin(devices, eq(devices.id, bindings.deviceId)).innerJoin(deviceCredentials, allowedDevice(grant))
      .where(and(activeBinding(grant, now),
        'code' in submission ? eq(bindings.tokenHash, hashAccess(submission.code)) : undefined)).limit(1)
    if (!binding) return null
    const scope = and(eq(cases.deviceId, grant.deviceId), eq(cases.bindingId, binding.id))
    if (input.action === 'status') {
      const [row] = await tx.select().from(cases).where(and(scope, eq(cases.receiptId, input.receiptId)))
      return row ? { row, created: false, body: null, fix: null } : null
    }
    const frame = Buffer.from(input.frame, 'hex')
    const body = frame.subarray(0, 10)
    if (!timingSafeEqual(tag(grant, body), frame.subarray(10))) return null
    const eventId = body.subarray(2).toString('hex')
    const wifi = input.transport === 'wifi'
    const point = !wifi && drillPositionSchema.safeParse(input.position)
    const fix = point && point.success && point.data.sampledAt <= now + 5000 && point.data.sampledAt >= now - 60000
      ? point.data : null
    const channel = wifi ? { wifiAt: now } : { cellularAt: now, simulatedAt: fix?.source === 'simulation' ? fix.sampledAt : null }
    const [fresh] = await tx.insert(cases).values({
      receiptId: randomUUID(), deviceId: grant.deviceId, bindingId: binding.id, elderId: binding.elder,
      eventId, receivedAt: now, ...channel,
    }).onConflictDoNothing({ target: [cases.deviceId, cases.eventId] }).returning()
    if (fresh) return { row: fresh, body, fix, created: true }

    // One arrival per channel. A retry cannot replace a fix or restart its lifetime.
    // A previous binding's event can never be claimed under a new elder's identity.
    const sameEvent = and(scope, eq(cases.eventId, eventId))
    const [row] = await tx.select().from(cases).where(sameEvent)
    if (!row) return null
    const attach = !wifi && row.cellularAt === null && !row.closedAt && now <= row.receivedAt + 60000
    if (!row.closedAt && (wifi ? row.wifiAt : row.cellularAt) === null) {
      await tx.update(cases).set(wifi || attach ? channel : { cellularAt: now }).where(sameEvent)
    }
    return { row, body, fix: attach ? fix : null, created: false }
  })
  if (!result) return null
  // No signed device acknowledgement until the transaction has committed.
  const { row, body, created } = result
  if (result.fix?.source === 'phone') rememberFix(db, row.receiptId, result.fix)
  if (body) body[0] = 0x41
  return { created, reply: drillReplySchema.parse({
    environment: 'TEST', drill: true, receiptId: row.receiptId, stage: stage(row),
    receivedAt: row.receivedAt, outcome: row.outcome,
    ...(body ? { ack: Buffer.concat([body, tag(grant, body)]).toString('hex') } : {}),
  }) }
}
