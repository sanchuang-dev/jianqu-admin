import { z } from 'zod'

export const deviceStatusSchema = z.enum(['enabled', 'disabled'])
export const deviceAssetCodeSchema = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/).transform(value => value.toUpperCase())
const displayName = z.string().trim().min(1).max(160)
export const deviceCreateSchema = z.object({ assetCode: deviceAssetCodeSchema, displayName }).strict()
export const deviceEditSchema = z.object({ displayName }).strict()
export const deviceStatusInputSchema = z.object({ status: deviceStatusSchema }).strict()
const epoch = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
export const deviceEnvironmentSchema = z.enum(['TEST','PROD'])
const pairingCode = z.string().max(64).transform(s=>s.replace(/[\s-]/g,'').toUpperCase()).pipe(z.string().regex(/^[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{12}$/))
export const deviceTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
export const deviceEnrollInputSchema = z.object({pairingCode,installationId:z.uuidv4()}).strict()
export const deviceEnrollSchema = z.object({deviceId:z.uuid(),deviceToken:deviceTokenSchema,environment:deviceEnvironmentSchema,serverTime:epoch}).strict()
export const deviceAdmissionSchema = z.object({deviceId:z.uuid(),environment:deviceEnvironmentSchema,accessState:z.enum(['NOT_RENTED','ACTIVE','EXPIRED']),serverTime:epoch,leaseExpiresAt:epoch.nullable(),revision:epoch}).strict().refine(v=>v.accessState==='NOT_RENTED'?v.leaseExpiresAt===null:v.leaseExpiresAt!==null&&(v.accessState==='ACTIVE'?v.leaseExpiresAt>v.serverTime:v.leaseExpiresAt<=v.serverTime))
export const devicePairingSchema = z.object({pairingCode:z.string().regex(/^[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{4}(?:-[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{4}){2}$/),expiresAt:epoch}).strict()
export const deviceSchema = z.object({
  deviceId: z.uuid(), assetCode: z.string().regex(/^[A-Z0-9][A-Z0-9._-]{0,63}$/), displayName,
  status: deviceStatusSchema, revision: epoch.positive(),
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