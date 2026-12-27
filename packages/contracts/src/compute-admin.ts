import { z } from 'zod'
import { computeKey } from './compute.js'

export const computeCreateSchema = z.strictObject({
  name: z.string().trim().min(1).max(40),
})
export const computeActionSchema = z.strictObject({
  action: z.enum(['approve', 'pause', 'resume', 'revoke']),
  revision: z.int().nonnegative(),
})

export const computeNodeSchema = computeCreateSchema.extend({
  id: computeKey,
  state: z.enum(['pending', 'approval', 'active', 'paused', 'revoked']),
  revision: computeActionSchema.shape.revision,
  generation: z.int().nonnegative(),
  port: z.int().min(1).max(65535),
  fingerprint: z.string().trim().min(1).nullable(),
  certificateUntil: z.int().positive().optional(),
  lastSeenAt: z.int().nonnegative().nullable(),
  ready: z.boolean(),
  services: z.array(z.string().min(1)),
})

// The enrollment secret must never be part of an overview or action response.
export const computeCreatedSchema = z.strictObject({
  node: computeNodeSchema,
  code: z.string().min(1),
})
const computeJobSchema = z.strictObject({
  jobId: z.string().min(1),
  state: z.string().min(1),
  attempt: z.int().nonnegative(),
  createdAt: z.int().nonnegative(),
  bytes: z.int().nonnegative().nullable(),
})
export const computeOverviewSchema = z.strictObject({
  enabled: z.boolean(),
  runtime: z.strictObject({ queueReady: z.boolean(), certificateUntil: z.int().positive() }).optional(),
  nodes: z.array(computeNodeSchema),
  jobs: z.array(computeJobSchema),
})

export type ComputeNode = z.infer<typeof computeNodeSchema>
export type ComputeJob = z.infer<typeof computeJobSchema>
export type ComputeCreate = z.infer<typeof computeCreateSchema>
export type ComputeAction = z.infer<typeof computeActionSchema>
