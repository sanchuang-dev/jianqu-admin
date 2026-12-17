import { z } from 'zod'
import { appOpsPackageNameSchema, appOpsVersionSchema, appOpsAppSchema, appOpsVersionListQuerySchema, appOpsFunctionalCategorySchema } from './app-ops.js'
import { deviceEnvironmentSchema } from './devices.js'

const integer = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const positive = integer.min(1)
const hash = z.string().regex(/^[a-f0-9]{64}$/)
export const appOpsActionSchema = z.enum(['INSTALL','UPDATE','UNINSTALL','SELF_UPDATE'])
export const appOpsTaskStatusSchema = z.enum(['QUEUED','CLAIMED','DOWNLOADING','READY','AUTHORIZED','AWAITING_USER','SUBMITTED','VERIFYING','UNKNOWN','SUCCEEDED','FAILED','CANCELLED','ABANDONED'])
export const appOpsReceiptStatusSchema = appOpsTaskStatusSchema.exclude(['QUEUED','CLAIMED','AUTHORIZED','ABANDONED'])
export const appOpsReasonSchema = z.enum(['NO_CHANGE','INVALID_APK','HASH_MISMATCH','SIGNATURE_MISMATCH','VERSION_CONFLICT','INCOMPATIBLE','INSUFFICIENT_STORAGE','PERMISSION_REQUIRED','USER_CANCELLED','NOT_MANAGED','NETWORK','STOP_REQUESTED','AUTH_REVOKED','SYSTEM_FAILURE','STATE_UNKNOWN'])
export const appOpsObservationSchema = z.object({
  packageName: appOpsPackageNameSchema, state: z.enum(['INSTALLED','ABSENT','UNKNOWN']),
  versionCode: positive.nullable(), signerSha256: hash.nullable(), observedAt: integer,
}).strict().refine(o => o.state === 'INSTALLED' ? o.versionCode !== null && o.signerSha256 !== null : o.versionCode === null && o.signerSha256 === null)
export const appOpsTargetSchema = appOpsVersionSchema.pick({versionCode:true,versionName:true,sizeBytes:true,sha256:true,signerSha256:true,minSdk:true,abis:true}).extend({forcePrompt:z.literal(true).optional()})
export const appOpsTaskCreateSchema = z.object({taskId:z.uuid(),deviceId:z.uuid(),action:appOpsActionSchema,appId:z.uuid(),versionId:z.uuid().nullable(),forcePrompt:z.boolean().optional()}).strict().refine(v => (v.action === 'UNINSTALL') === (v.versionId === null) && (v.forcePrompt === undefined || v.action === 'SELF_UPDATE'))
export const appOpsDeviceTaskSchema = z.object({
  taskId:z.uuid(),action:appOpsActionSchema,appId:z.uuid(),packageName:appOpsPackageNameSchema,versionId:z.uuid().nullable(),target:appOpsTargetSchema.nullable(),
  expectedInstalledVersionCode:positive.nullable(),expectedSignerSha256:hash.nullable(),status:appOpsTaskStatusSchema,stopRequested:z.boolean(),
  lastEventSeq:integer,createdAt:integer,updatedAt:integer,
}).strict()
export const appOpsTaskSchema = appOpsDeviceTaskSchema.extend({deviceId:z.uuid(),environment:deviceEnvironmentSchema,claimedAt:integer.nullable(),lastObserved:appOpsObservationSchema.nullable(),failureReason:appOpsReasonSchema.nullable()})
export const appOpsTaskListQuerySchema = appOpsVersionListQuerySchema.extend({deviceId:z.uuid().optional(),appId:z.uuid().optional(),status:appOpsTaskStatusSchema.optional()})
export const appOpsTaskListSchema = z.object({rows:z.array(appOpsTaskSchema),total:integer}).strict()
export const appOpsHealthSchema = z.object({launcherVersionCode:positive,owner:z.boolean(),home:z.boolean(),credentialUsable:z.boolean(),recoveredTaskId:z.uuid()}).strict()
export const appOpsReceiptSchema = z.object({
  eventId:z.uuid(),eventSeq:positive,status:appOpsReceiptStatusSchema,observation:appOpsObservationSchema.nullable(),
  sessionId:integer.max(2147483647).nullable(),systemStatus:z.number().int().min(-2147483648).max(2147483647).nullable(),
  reason:appOpsReasonSchema.nullable(),health:appOpsHealthSchema.nullable(),
}).strict().refine(r => ['FAILED','CANCELLED','UNKNOWN'].includes(r.status) ? r.reason !== null && r.reason !== 'NO_CHANGE' : r.status === 'SUCCEEDED' ? r.reason === null || r.reason === 'NO_CHANGE' : r.reason === null)
export const appOpsAuthorizeSchema = z.object({eventId:z.uuid(),expectedEventSeq:integer}).strict()
export const appOpsResolveSchema = z.object({evidenceNote:z.string().trim().min(1).max(1000)}).strict()
export const appOpsEnabledInputSchema = z.object({enabled:z.boolean()}).strict()
export const appOpsCapabilitiesSchema = z.object({launcherVersionCode:positive,androidApi:positive,abis:z.array(z.string().regex(/^[A-Za-z0-9_-]{1,32}$/)).max(16),owner:z.boolean(),home:z.boolean()}).strict()
export const appOpsPollSchema = appOpsCapabilitiesSchema.extend({observations:z.array(appOpsObservationSchema).max(100)}).refine(v => new Set(v.observations.map(o=>o.packageName)).size === v.observations.length)
const deviceState = z.object({deviceId:z.uuid(),appOpsEnabled:z.boolean(),appOpsRevision:positive}).strict()
export const appOpsDeviceStateSchema = deviceState
export const appOpsDeviceDetailSchema = deviceState.extend({lastContactAt:integer.nullable(),capabilities:appOpsCapabilitiesSchema.nullable(),observations:z.array(appOpsObservationSchema).nullable()})
const envelope = z.object({deviceId:z.uuid(),environment:deviceEnvironmentSchema,serverTime:integer}).strict()
export const appOpsPollResultSchema = envelope.extend({appOpsEnabled:z.boolean(),task:appOpsDeviceTaskSchema.nullable()})
export const appOpsDeviceTaskResultSchema = envelope.extend({task:appOpsDeviceTaskSchema})
export const appOpsAuthorizeResultSchema = envelope.extend({taskId:z.uuid(),eventId:z.uuid(),expiresAt:integer})
export const appOpsCatalogSchema = envelope.extend({apps:z.array(appOpsAppSchema.pick({appId:true,packageName:true,displayName:true,iconUrl:true,description:true,category:true,sortOrder:true}).extend({versionId:z.uuid(),versionCode:positive}))})
export const appOpsClassifiedCatalogSchema = envelope.extend({apps:appOpsCatalogSchema.shape.apps.element.extend({functionalCategory:appOpsFunctionalCategorySchema.nullable()}).array()})
export type AppOpsTaskCreate = z.infer<typeof appOpsTaskCreateSchema>
export type AppOpsTaskListQuery = z.infer<typeof appOpsTaskListQuerySchema>
export type AppOpsTaskStatus = z.infer<typeof appOpsTaskStatusSchema>
export type AppOpsReceipt = z.infer<typeof appOpsReceiptSchema>
export type AppOpsObservation = z.infer<typeof appOpsObservationSchema>
export type AppOpsPoll = z.infer<typeof appOpsPollSchema>
export type AppOpsTarget = z.infer<typeof appOpsTargetSchema>
export type AppOpsReason = z.infer<typeof appOpsReasonSchema>

const distributionItem = z.object({appId:z.uuid(),versionId:z.uuid()}).strict()
const distributionItems = z.array(distributionItem).min(1).max(50).refine(items=>new Set(items.map(i=>i.appId)).size===items.length)
export const appOpsDistributionPublishSchema = z.object({distributionId:z.uuid(),deviceId:z.uuid(),replaceDistributionId:z.uuid().nullable(),items:distributionItems}).strict()
const distributionDeviceItem = distributionItem.extend({packageName:appOpsPackageNameSchema})
export const appOpsDistributionSchema = z.object({
  distributionId:z.uuid(),deviceId:z.uuid(),environment:deviceEnvironmentSchema,replaceDistributionId:z.uuid().nullable(),
  createdAt:integer,stoppedAt:integer.nullable(),authorized:z.boolean(),
  items:z.array(distributionDeviceItem.extend({task:appOpsTaskSchema.nullable(),reason:appOpsReasonSchema.nullable()})).min(1).max(50),
}).strict()
export const appOpsDistributionHistorySchema = z.object({
  rows:z.array(appOpsDistributionSchema.pick({distributionId:true,createdAt:true,stoppedAt:true,replaceDistributionId:true})),
  total:z.number().int().nonnegative(),
}).strict()
export const appOpsCurrentDistributionSchema = z.object({distribution:appOpsDistributionSchema.nullable()}).strict()
export const appOpsDeviceDistributionSchema = envelope.extend({distribution:z.object({distributionId:z.uuid(),items:z.array(distributionDeviceItem).max(50)}).strict().nullable()})
export type AppOpsDistributionPublish = z.infer<typeof appOpsDistributionPublishSchema>
export type AppOpsDistribution = z.infer<typeof appOpsDistributionSchema>
