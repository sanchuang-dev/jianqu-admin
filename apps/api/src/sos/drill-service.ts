import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { and, eq, gt, isNull } from 'drizzle-orm'
import { z } from 'zod'
import { drillPositionSchema, drillReplySchema, type drillRelaySchema } from '@starter/contracts'
import type { Database } from '../db/client.js'
import { deviceCredentials, devices, miniDrillBindings as bindings, miniDrills as cases } from '../db/schema.js'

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
const fixes = new Map<string, { point: Point, timer: NodeJS.Timeout }>()
export function forgetFix(id: string) {
  const fix = fixes.get(id)
  if (fix) clearTimeout(fix.timer)
  fixes.delete(id)
}
function rememberFix(id: string, point: Point) {
  if (fixes.size >= 32) forgetFix(fixes.keys().next().value!)
  const timer = setTimeout(() => forgetFix(id), 10 * 60_000)
  timer.unref()
  fixes.set(id, { point, timer })
}
export function deskRow(row: Row) {
  const { receiptId, elderId, receivedAt, acceptedBy, acceptedAt, closedBy, closedAt, outcome, simulatedAt } = row
  return { receiptId, elderId, receivedAt, acceptedBy, acceptedAt, closedBy, closedAt, outcome, stage: stage(row),
    position: closedAt ? null : simulatedAt ? { source: 'simulation', latitude: 23.13, longitude: 113.26, accuracyM: 50, sampledAt: simulatedAt } : fixes.get(receiptId)?.point ?? null }
}

function tag(grant: Grant, body: Buffer) {
  return createHmac('sha256', Buffer.from(grant.key, 'hex')).update(body).digest().subarray(0, 10)
}
export async function relay(db: Database, grant: Grant, code: string, input: z.infer<typeof drillRelaySchema>) {
  const result = await db.transaction(async tx => {
    const now = Date.now()
    if (grant.expiresAt <= now) return null
    const [binding] = await tx.select({ id: bindings.bindingId, elder: bindings.elderId }).from(bindings)
      .innerJoin(devices, eq(devices.id, bindings.deviceId)).innerJoin(deviceCredentials, allowedDevice(grant))
      .where(and(activeBinding(grant, now), eq(bindings.tokenHash, hashAccess(code)))).limit(1)
    if (!binding) return null
    const scope = and(eq(cases.deviceId, grant.deviceId), eq(cases.bindingId, binding.id))
    if (input.action === 'status') {
      const [row] = await tx.select().from(cases).where(and(scope, eq(cases.receiptId, input.receiptId)))
      return row ? { row, created: false, body: null } : null
    }
    const frame = Buffer.from(input.frame, 'hex')
    const body = frame.subarray(0, 10)
    if (!timingSafeEqual(tag(grant, body), frame.subarray(10))) return null
    const eventId = body.subarray(2).toString('hex')
    const point = drillPositionSchema.safeParse(input.position)
    const fix = point.success && point.data.sampledAt <= now + 5000 && point.data.sampledAt >= now - 60000
      ? point.data : null
    const simulatedAt = fix?.source === 'simulation' ? fix.sampledAt : null
    const [fresh] = await tx.insert(cases).values({
      receiptId: randomUUID(), deviceId: grant.deviceId, bindingId: binding.id, elderId: binding.elder,
      eventId, receivedAt: now, simulatedAt,
    }).onConflictDoNothing({ target: [cases.deviceId, cases.eventId] }).returning()
    const row = fresh ?? (await tx.select().from(cases).where(and(scope, eq(cases.eventId, eventId))))[0]
    return row ? { row, body, fix, created: !!fresh } : null
  })
  if (!result) return null
  // No signed device acknowledgement until the transaction has committed.
  const { row, body, created } = result
  if (created && result.fix?.source === 'phone') rememberFix(row.receiptId, result.fix)
  if (body) body[0] = 0x41
  return { created, reply: drillReplySchema.parse({
    environment: 'TEST', drill: true, receiptId: row.receiptId, stage: stage(row),
    receivedAt: row.receivedAt, outcome: row.outcome,
    ...(body ? { ack: Buffer.concat([body, tag(grant, body)]).toString('hex') } : {}),
  }) }
}
