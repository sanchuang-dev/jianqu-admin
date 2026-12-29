import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import { and, eq, isNull, lt, sql } from 'drizzle-orm'
import {
  auditEventSchema, type ServerErrorCode, type AuditAction, type Identity,
  type DeviceEnrollInput, type MiniEnrollInput, type MiniPairingInput, type MiniPairingStatus,
} from '@starter/contracts'
import { devices, devicePairingCodes, deviceCredentials, deviceEnrollLimits, auditEvents } from '../db/schema.js'
import type { Database } from '../db/client.js'
import type { Config } from '../config.js'
import { actorGuard, type VerifiedSession } from '../auth/session.js'

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0]
type Result<T> = { ok: true; value: T } | { ok: false; code: ServerErrorCode }
const deny = (code: ServerErrorCode) => ({ ok: false, code } as const)
const ok = <T>(value: T) => ({ ok: true, value } as const)
const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const codeHash = (key: string, code: string) => createHmac('sha256', Buffer.from(key, 'hex')).update(code).digest('hex')
// Keep the digest unique across *all* targets and deadlines. The signed-off
// deadline is matched separately, so editing it cannot reissue a used challenge.
const miniDigest = (key: string, challenge: string) => codeHash(key, 'mini:v1:' + challenge)
const generateCode = () => Array.from(randomBytes(12), b => alphabet[b & 31]).join('')
const pending = (id: string) => and(eq(devicePairingCodes.deviceId, id), isNull(devicePairingCodes.consumedAt), isNull(devicePairingCodes.invalidatedAt))
const active = (id: string) => and(eq(deviceCredentials.deviceId, id), isNull(deviceCredentials.revokedAt))

async function audit(tx: Tx, action: AuditAction, deviceId: string, requestId: string, now: number, actor: Identity | null) {
  const event = auditEventSchema.parse({ id: randomUUID(), occurredAt: now, actorId: actor?.id ?? deviceId, actorUsername: actor?.username ?? null, actorRole: actor?.role ?? null, action, resourceType: 'device', resourceId: deviceId, outcome: 'success', errorCode: null, requestId, details: {} })
  await tx.insert(auditEvents).values({ ...event, details: '{}' })
}
async function authorize(tx: Tx, actor: VerifiedSession) {
  return actor.user.role === 'admin' && (await tx.get<{ allowed: number }>(sql`select case when ${actorGuard(actor)} then 1 else 0 end as allowed`))?.allowed === 1
}
async function bump(tx: Tx, id: string, now: number) {
  const changed = await tx.update(devices).set({revision: sql`${devices.revision}+1`,updatedAt:sql`max(${devices.updatedAt},${now})`}).where(and(eq(devices.id,id),lt(devices.revision,Number.MAX_SAFE_INTEGER))).returning({id:devices.id})
  if(changed.length!==1) throw new Error('Device revision exhausted or missing')
}
export async function issuePairing(db: Database, key: string, actor: VerifiedSession, id: string, requestId: string, mini?: MiniPairingInput): Promise<Result<{pairingCode?:string;expiresAt:number}>> {
  return db.transaction(async tx => {
    if(!await authorize(tx,actor)) return deny('forbidden')
    const device=await tx.query.devices.findFirst({where:eq(devices.id,id)})
    if(!device) return deny('not_found')
    if(device.status!=='enabled'||await tx.query.deviceCredentials.findFirst({where:active(id)})) return deny('conflict')
    if (mini && device.terminalType !== 'esp32') return deny('conflict')
    const now = Date.now()
    const expiresAt = mini ? mini.expires * 1000 : now + 600000
    if (mini && (expiresAt <= now || expiresAt > now + 120000)) return deny('invalid_input')
    let code = mini ? '' : generateCode()
    let digest = mini ? miniDigest(key, mini.challenge) : codeHash(key, code)
    for(let i=0;await tx.query.devicePairingCodes.findFirst({where:eq(devicePairingCodes.codeHash,digest)});i++){
      if (mini) return deny('conflict')
      if(i>=8) throw new Error('Pairing entropy collision')
      code=generateCode();digest=codeHash(key,code)
    }
    await tx.update(devicePairingCodes).set({invalidatedAt:sql`max(${devicePairingCodes.issuedAt},${now})`,invalidationReason:'replaced'}).where(pending(id))
    await tx.insert(devicePairingCodes).values({id:randomUUID(),deviceId:id,codeHash:digest,issuedAt:now,expiresAt})
    await bump(tx,id,now)
    await audit(tx,'device.pairing_code',id,requestId,now,actor.user)
    return ok(mini ? { expiresAt } : { pairingCode: code.match(/.{4}/g)!.join('-'), expiresAt })
  }, { behavior:'immediate' })
}
export async function revokePairing(db:Database,actor:VerifiedSession,id:string,requestId:string):Promise<Result<null>> {
  return db.transaction(async tx=>{
    if(!await authorize(tx,actor)) return deny('forbidden')
    if(!await tx.query.devices.findFirst({where:eq(devices.id,id)})) return deny('not_found')
    const now=Date.now()
    const codes=await tx.update(devicePairingCodes).set({invalidatedAt:sql`max(${devicePairingCodes.issuedAt},${now})`,invalidationReason:'revoked'}).where(pending(id)).returning({id:devicePairingCodes.id})
    const tokens=await tx.update(deviceCredentials).set({revokedAt:sql`max(${deviceCredentials.issuedAt},${now})`,revocationReason:'revoked'}).where(active(id)).returning({id:deviceCredentials.deviceId})
    if(codes.length||tokens.length){await bump(tx,id,now);await audit(tx,'device.revoke',id,requestId,now,actor.user)}
    return ok(null)
  },{behavior:'immediate'})
}
// Only the credential linked to this exact approval may report success.
export async function miniPairingStatus(db: Database, key: string, input: MiniPairingInput, deviceId?: string): Promise<MiniPairingStatus | null> {
  const codes = devicePairingCodes
  const [row] = await db.select({
    issuedAt: codes.issuedAt, expiresAt: codes.expiresAt, invalidatedAt: codes.invalidatedAt,
    consumedAt: codes.consumedAt, credential: deviceCredentials.pairingCodeId,
    type: devices.terminalType, status: devices.status,
  }).from(codes)
    .innerJoin(devices, eq(devices.id, codes.deviceId))
    .leftJoin(deviceCredentials, and(eq(deviceCredentials.pairingCodeId, codes.id),
      eq(deviceCredentials.deviceId, codes.deviceId), isNull(deviceCredentials.revokedAt)))
    .where(and(eq(codes.codeHash, miniDigest(key, input.challenge)),
      eq(codes.expiresAt, input.expires * 1000), deviceId ? eq(codes.deviceId, deviceId) : undefined))
    .limit(1)
  if (!row) return null
  if (row.invalidatedAt !== null || row.status !== 'enabled' || row.type !== 'esp32') return { state: 'replaced' }
  if (row.consumedAt !== null) return { state: row.credential ? 'paired' : 'replaced' }
  const now = Date.now()
  return { state: now < row.issuedAt || now >= row.expiresAt ? 'expired' : 'waiting' }
}

export async function enrollLimit(db: Database, source: string, bucket: 'enroll' | 'mini-check' | 'mini-status' = 'enroll') {
  return db.transaction(async tx=>{
    const now=Date.now(),window=Math.floor(now/60000)
    await tx.delete(deviceEnrollLimits).where(lt(deviceEnrollLimits.window,window-1))
    async function attempt(key:string){
      const [row]=await tx.insert(deviceEnrollLimits).values({key,window,attempts:1}).onConflictDoUpdate({target:deviceEnrollLimits.key,set:{window,attempts:sql`case when ${deviceEnrollLimits.window}=${window} then min(${deviceEnrollLimits.attempts}+1,121) else 1 end`}}).returning({attempts:deviceEnrollLimits.attempts})
      return row?.attempts??121
    }
    const prefix = bucket === 'enroll' ? '' : bucket + ':'
    const allowed = await attempt(prefix + 'global') <= 120 &&
      await attempt(prefix + 'source:' + hash(source)) <= (bucket === 'enroll' ? 10 : 30)
    return allowed?null:Math.max(1,Math.ceil(((window+1)*60000-now)/1000))
  },{behavior:'immediate'})
}
export async function enroll(db: Database, config: NonNullable<Config['deviceBinding']>, key: string, input: DeviceEnrollInput | MiniEnrollInput, requestId: string) {
  const mini = 'miniProof' in input
  if (mini && config.environment !== 'TEST') return deny('not_found')
  const digest = mini ? miniDigest(key, hash(input.miniProof)) : codeHash(key, input.pairingCode)
  const { installationId } = input
  return db.transaction(async tx=>{
    const now=Date.now()
    const row=await tx.query.devicePairingCodes.findFirst({where:eq(devicePairingCodes.codeHash,digest)})
    if(!row||row.consumedAt!==null||row.invalidatedAt!==null||now<row.issuedAt||now>=row.expiresAt)return deny('pairing_code_invalid')
    if (mini && row.expiresAt !== input.expires * 1000) return deny('pairing_code_invalid')
    const device=await tx.query.devices.findFirst({where:eq(devices.id,row.deviceId)})
    if(!device||device.status!=='enabled'||await tx.query.deviceCredentials.findFirst({where:active(device.id)}))return deny('pairing_code_invalid')
    if (mini && device.terminalType !== 'esp32') return deny('pairing_code_invalid')
    const token=randomBytes(32).toString('base64url')
    const changed=await tx.update(devicePairingCodes).set({consumedAt:now}).where(and(eq(devicePairingCodes.id,row.id),pending(device.id))).returning({id:devicePairingCodes.id})
    if(changed.length!==1)return deny('pairing_code_invalid')
    await tx.insert(deviceCredentials).values({tokenHash:hash(token),deviceId:device.id,pairingCodeId:row.id,installationId,issuedAt:now})
    await bump(tx,device.id,now)
    await audit(tx,'device.enroll',device.id,requestId,now,null)
    return ok({deviceId:device.id,deviceToken:token,environment:config.environment,serverTime:now})
  },{behavior:'immediate'})
}
export type AuthenticatedDevice = { credentialId: string; deviceId: string; assetCode: string; displayName: string; status: 'enabled'|'disabled'; revision: number }
/** Resolve a bearer token to the device. The same statement samples serverTime
 * and the device facts so no caller can mix them with a different snapshot. */
export async function authenticatedDevice(db:Database|Tx,token:string):Promise<Result<AuthenticatedDevice&{serverTime:number}>> {
  const [row]=await db.select({credentialId:deviceCredentials.pairingCodeId,deviceId:devices.id,assetCode:devices.assetCode,displayName:devices.displayName,status:devices.status,revision:devices.revision,revokedAt:deviceCredentials.revokedAt,serverTime:sql<number>`cast(unixepoch('subsec')*1000 as integer)`}).from(deviceCredentials).innerJoin(devices,eq(devices.id,deviceCredentials.deviceId)).where(eq(deviceCredentials.tokenHash,hash(token))).limit(1)
  if(!row)return deny('device_credential_invalid')
  if(row.status==='disabled')return deny('device_disabled')
  if(row.revokedAt!==null)return deny('device_credential_revoked')
  return ok({credentialId:row.credentialId,deviceId:row.deviceId,assetCode:row.assetCode,displayName:row.displayName,status:row.status,revision:row.revision,serverTime:row.serverTime})
}
export async function admissionSnapshot(db:Database,config:NonNullable<Config['deviceBinding']>,token:string) {
  const [row]=await db.select({credentialId:deviceCredentials.pairingCodeId,deviceId:devices.id,status:devices.status,revision:devices.revision,revokedAt:deviceCredentials.revokedAt,installationId:deviceCredentials.installationId,credentialIssuedAt:deviceCredentials.issuedAt,deviceUpdatedAt:devices.updatedAt,serverTime:sql<number>`cast(unixepoch('subsec')*1000 as integer)`,leaseExpiresAt:sql<number|null>`(select max(ends_at) from rental_leases where device_id=devices.id)`}).from(deviceCredentials).innerJoin(devices,eq(devices.id,deviceCredentials.deviceId)).where(eq(deviceCredentials.tokenHash,hash(token))).limit(1)
  if(!row)return deny('device_credential_invalid')
  if(row.status==='disabled')return deny('device_disabled')
  if(row.revokedAt!==null)return deny('device_credential_revoked')
  const accessState=row.leaseExpiresAt===null?'NOT_RENTED' as const:row.leaseExpiresAt>row.serverTime?'ACTIVE' as const:'EXPIRED' as const
  return ok({credentialId:row.credentialId,snapshot:{deviceId:row.deviceId,environment:config.environment,accessState,leaseExpiresAt:row.leaseExpiresAt,revision:row.revision,serverTime:row.serverTime},installationId:row.installationId,credentialIssuedAt:row.credentialIssuedAt,deviceUpdatedAt:row.deviceUpdatedAt})
}

export async function admission(db:Database,config:NonNullable<Config['deviceBinding']>,token:string) {
  const result = await admissionSnapshot(db,config,token)
  return result.ok ? ok(result.value.snapshot) : result
}
