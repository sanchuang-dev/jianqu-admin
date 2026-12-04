import { z } from 'zod'

export const deviceStatusSchema = z.enum(['enabled', 'disabled'])
export const deviceAssetCodeSchema = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/).transform(value => value.toUpperCase())
const displayName = z.string().trim().min(1).max(160)
export const deviceCreateSchema = z.object({ assetCode: deviceAssetCodeSchema, displayName }).strict()
export const deviceEditSchema = z.object({ displayName }).strict()
export const deviceStatusInputSchema = z.object({ status: deviceStatusSchema }).strict()
export const deviceSchema = z.object({
  deviceId: z.uuid(), assetCode: z.string().regex(/^[A-Z0-9][A-Z0-9._-]{0,63}$/), displayName,
  status: deviceStatusSchema, revision: z.number().int().positive(),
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