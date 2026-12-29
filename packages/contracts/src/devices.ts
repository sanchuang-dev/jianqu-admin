import { z } from 'zod'

export const deviceStatusSchema = z.enum(['enabled', 'disabled'])
export const deviceAssetCodeSchema = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/).transform(value => value.toUpperCase())
const displayName = z.string().trim().min(1).max(160)
export const terminalTypeSchema = z.enum(['esp32', 'android'])
export type TerminalType = z.infer<typeof terminalTypeSchema>
export const terminalTypeLabels = { esp32: '实体小暖', android: '闺蜜机' } as const satisfies Record<TerminalType, string>
const terminalType = terminalTypeSchema.nullable()
export const deviceCreateSchema = z.strictObject({ assetCode: deviceAssetCodeSchema, displayName, terminalType: terminalType.optional() })
export const deviceEditSchema = z.strictObject({
  displayName, terminalType: terminalType.optional(), revision: z.int().positive().optional(),
}).refine(v => v.terminalType === undefined || v.revision !== undefined, { path: ['revision'] })
export const deviceStatusInputSchema = z.object({ status: deviceStatusSchema }).strict()
const epoch = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
export const deviceEnvironmentSchema = z.enum(['TEST','PROD'])
const pairingCode = z.string().max(64).transform(s=>s.replace(/[\s-]/g,'').toUpperCase()).pipe(z.string().regex(/^[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{12}$/))
export const deviceTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
export const deviceEnrollInputSchema = z.object({pairingCode,installationId:z.uuidv4()}).strict()
// Mini QR fragments carry the UTC deadline in seconds. API response times stay in milliseconds.
const miniHex = z.string().regex(/^[0-9a-f]{64}$/)
const miniDeadline = z.int().min(1_000_000_000).max(9_999_999_999)
export const miniPairingInputSchema = z.strictObject({ challenge: miniHex, expires: miniDeadline })
export const miniPairingSchema = z.strictObject({ expiresAt: epoch })
export const miniPairingStatusSchema = z.strictObject({ state: z.enum(['waiting', 'paired', 'expired', 'replaced']) })
export const miniCheckInputSchema = z.strictObject({ miniCheck: miniHex, expires: miniDeadline })
export const miniCheckSchema = z.strictObject({ ready: z.boolean() })
export const miniEnrollInputSchema = z.strictObject({ miniProof: miniHex, expires: miniDeadline, installationId: z.uuidv4() })
export type MiniPairingInput = z.infer<typeof miniPairingInputSchema>
export type MiniPairing = z.infer<typeof miniPairingSchema>
export type MiniPairingStatus = z.infer<typeof miniPairingStatusSchema>
export type MiniEnrollInput = z.infer<typeof miniEnrollInputSchema>
export type DeviceEnrollInput = z.infer<typeof deviceEnrollInputSchema>
export const deviceEnrollSchema = z.object({deviceId:z.uuid(),deviceToken:deviceTokenSchema,environment:deviceEnvironmentSchema,serverTime:epoch}).strict()
export const xiaonuanVoicePath = '/api/device/v1/xiaonuan/ws'
export const xiaonuanConfigSchema = deviceEnrollSchema.omit({ deviceToken: true }).extend({
  revision: epoch,
  voice: z.strictObject({ enabled: z.boolean(), path: z.literal(xiaonuanVoicePath) }),
})
export type XiaonuanConfig = z.infer<typeof xiaonuanConfigSchema>
export const deviceAdmissionSchema = z.object({deviceId:z.uuid(),environment:deviceEnvironmentSchema,accessState:z.enum(['NOT_RENTED','ACTIVE','EXPIRED']),serverTime:epoch,leaseExpiresAt:epoch.nullable(),revision:epoch}).strict().refine(v=>v.accessState==='NOT_RENTED'?v.leaseExpiresAt===null:v.leaseExpiresAt!==null&&(v.accessState==='ACTIVE'?v.leaseExpiresAt>v.serverTime:v.leaseExpiresAt<=v.serverTime))
export const devicePairingSchema = z.object({pairingCode:z.string().regex(/^[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{4}(?:-[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{4}){2}$/),expiresAt:epoch}).strict()
export const deviceSchema = z.object({
  deviceId: z.uuid(), assetCode: z.string().regex(/^[A-Z0-9][A-Z0-9._-]{0,63}$/), displayName,
  terminalType, status: deviceStatusSchema, revision: epoch.positive(),
  paired:z.boolean(), pairedAt:epoch.nullable(), lastPairedAt:epoch.nullable(), lastRevokedAt:epoch.nullable(), pairingCodeExpiresAt:epoch.nullable(), pairingAvailable:z.boolean(),
  createdAt: z.number().int().nonnegative(), updatedAt: z.number().int().nonnegative(),
}).strict()
export const deviceListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(160).optional(), status: deviceStatusSchema.optional(),
}).strict()
export const deviceListSchema = z.object({ rows: z.array(deviceSchema), total: z.number().int().nonnegative() }).strict()
export type Device = z.infer<typeof deviceSchema>
export type DeviceCreate = z.input<typeof deviceCreateSchema>
export type DeviceEdit = z.infer<typeof deviceEditSchema>
export type DeviceStatus = z.infer<typeof deviceStatusSchema>
export type DeviceListQuery = z.infer<typeof deviceListQuerySchema>

export const deviceLicenseNonceSchema = z.uuidv4()
export const deviceLicenseMaxAgeMs = 86_400_000
export const deviceLicenseIssuer = 'jianqu-bcm'
export const deviceLicenseAudience = 'jianqu-home'
export const deviceLicenseType = 'jianqu-lease+jwt'
export const deviceLicenseClaimsSchema = z.object({
  iss: z.literal(deviceLicenseIssuer), aud: z.literal(deviceLicenseAudience),
  sub: z.uuid(), installationId: z.uuidv4(), environment: deviceEnvironmentSchema,
  credentialBinding: z.string().regex(/^[a-f0-9]{64}$/),
  nonce: deviceLicenseNonceSchema, revision: epoch,
  serverTime: epoch, leaseExpiresAt: epoch,
  iat: epoch, exp: epoch,
}).strict().refine(v => v.iat === Math.floor(v.serverTime / 1000)
  && v.exp === Math.floor(Math.min(v.serverTime + deviceLicenseMaxAgeMs, v.leaseExpiresAt) / 1000)
  && v.exp * 1000 > v.serverTime)
export const deviceLicenseSchema = z.object({
  admission: deviceAdmissionSchema,
  nonce: deviceLicenseNonceSchema,
  license: z.string().min(1).max(8192).regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/).nullable(),
}).strict().refine(v => (v.admission.accessState === 'ACTIVE') === (v.license !== null))
