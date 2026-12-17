import { z } from 'zod'

const epoch = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const packageName = z.string().max(255).regex(/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/)
const displayName = z.string().trim().min(1).max(160)
const longText = z.string().trim().min(1).max(1000)
const iconPath = z.string().max(500).regex(/^\/(?:[A-Za-z0-9._~!$&'()*+,;=:@%-]+\/?)*$/).nullable()
const safeInteger = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)

export const appOpsPackageNameSchema = packageName
export const appOpsKindSchema = z.enum(['LAUNCHER', 'THIRD_PARTY'])
// Legacy operational placement, separate from the functional classification.
export const appOpsCategorySchema = z.enum(['LIFE_BENEFITS'])
export const appOpsColumnSchema = z.enum(['CONTENT_AV','CONTENT_NEWS','STOREFRONT','SERVICES','CONTENT_HEALTH'])
export const appOpsFunctionalCategoryInputSchema = z.object({name:z.string().trim().min(1).max(80),column:appOpsColumnSchema.nullable(),sortOrder:safeInteger}).strict()
export const appOpsFunctionalCategorySchema = appOpsFunctionalCategoryInputSchema.extend({categoryId:z.uuid()})
export const appOpsFunctionalCategoryListSchema = z.object({rows:z.array(appOpsFunctionalCategorySchema)}).strict()
export type AppOpsFunctionalCategory = z.infer<typeof appOpsFunctionalCategorySchema>
export type AppOpsFunctionalCategoryInput = z.infer<typeof appOpsFunctionalCategoryInputSchema>
export const appOpsVersionStatusSchema = z.enum(['STAGED', 'APPROVED', 'WITHDRAWN'])

export const appOpsAppCreateSchema = z.object({
  packageName,
  kind: appOpsKindSchema,
  displayName,
  iconUrl: iconPath.default(null),
  description: z.string().max(1000).default(''),
  category: appOpsCategorySchema.nullable().default(null),
  functionalCategoryId:z.uuid().nullable().default(null),
  sortOrder: safeInteger.default(0),
  source: longText,
  distributionAuthorization: longText,
}).strict()

export const appOpsAppEditSchema = z.object({
  displayName: displayName.optional(),
  iconUrl: iconPath.optional(),
  description: z.string().max(1000).optional(),
  category: appOpsCategorySchema.nullable().optional(),
  functionalCategoryId:z.uuid().nullable().optional(),
  sortOrder: safeInteger.optional(),
  source: longText.optional(),
  distributionAuthorization: longText.optional(),
}).strict().refine(value => Object.keys(value).length > 0, { message: 'No fields to update' })

export const appOpsAppSchema = z.object({
  appId: z.uuid(),
  packageName,
  kind: appOpsKindSchema,
  displayName,
  iconUrl: iconPath,
  description: z.string().max(1000),
  category: appOpsCategorySchema.nullable(),
  functionalCategoryId:z.uuid().nullable().default(null),
  sortOrder: safeInteger,
  source: longText,
  distributionAuthorization: longText,
  listed: z.boolean(),
  currentVersionId: z.uuid().nullable(),
  createdAt: epoch,
  updatedAt: epoch,
}).strict()

export const appOpsAppListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(160).optional(),
  functionalCategoryId:z.union([z.uuid(),z.literal('UNCLASSIFIED')]).optional(),
}).strict()

export const appOpsAppListSchema = z.object({
  rows: z.array(appOpsAppSchema),
  total: z.number().int().nonnegative(),
}).strict()

export const appOpsVersionSchema = z.object({
  versionId: z.uuid(),
  appId: z.uuid(),
  packageName,
  versionCode: z.number().int().positive().max(2100000000),
  versionName: z.string().min(1).max(160),
  sizeBytes: z.number().int().positive().max(268435456),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  signerSha256: z.string().regex(/^[a-f0-9]{64}$/),
  minSdk: z.number().int().positive(),
  abis: z.array(z.string().regex(/^[A-Za-z0-9_-]{1,32}$/)).max(16),
  status: appOpsVersionStatusSchema,
  createdAt: epoch,
  approvedAt: epoch.nullable(),
}).strict()

export const appOpsVersionListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
}).strict()

export const appOpsVersionListSchema = z.object({
  rows: z.array(appOpsVersionSchema),
  total: z.number().int().nonnegative(),
}).strict()

export const appOpsVersionStatusInputSchema = z.object({
  status: z.enum(['APPROVED', 'WITHDRAWN']),
}).strict()

export const appOpsListingCandidatesSchema = z.object({
  rows: z.array(z.object({
    appId: z.uuid(), displayName: z.string(), packageName: appOpsPackageNameSchema,
    versionId: z.uuid(), versionName: z.string(), versionCode: z.number().int().positive(),
  }).strict()),
  total: z.number().int().nonnegative(),
}).strict()

export const appOpsDistributionInputSchema = z.object({
  listed: z.boolean(),
  currentVersionId: z.uuid().nullable(),
  requireUnlisted: z.literal(true).optional(),
}).strict()

export type AppOpsApp = z.infer<typeof appOpsAppSchema>
export type AppOpsAppCreate = z.input<typeof appOpsAppCreateSchema>
export type AppOpsAppEdit = z.infer<typeof appOpsAppEditSchema>
export type AppOpsAppListQuery = z.infer<typeof appOpsAppListQuerySchema>
export type AppOpsVersion = z.infer<typeof appOpsVersionSchema>
export type AppOpsVersionListQuery = z.infer<typeof appOpsVersionListQuerySchema>
export type AppOpsVersionStatus = z.infer<typeof appOpsVersionStatusSchema>
