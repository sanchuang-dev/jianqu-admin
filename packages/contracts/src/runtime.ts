import { z } from 'zod'
const bytes = z.number().int().nonnegative()
const percent = z.number().min(0).max(100)
export const runtimeSchema = z.object({
  sampledAt: z.number().int().nonnegative(),
  sampleWindowMs: z.number().nonnegative().nullable(),
  environment: z.enum(['development', 'test', 'production']),
  deploymentEnvironment: z.enum(['TEST', 'PROD']).nullable().optional(),
  rentalTestSimulation: z.enum(['enabled', 'disabled', 'not_applicable']),
  runtime: z.object({ platform: z.string(), architecture: z.string(), osRelease: z.string(), nodeVersion: z.string(), appVersion: z.string(), buildId: z.string().nullable(), appId: z.string() }),
  system: z.object({
    scope: z.literal('os-reported'),
    logicalCpus: z.number().int().nonnegative(),
    cpuPercent: percent.nullable(),
    memoryTotalBytes: bytes,
    memoryAvailableBytes: bytes,
    disk: z.object({ totalBytes: bytes, availableBytes: bytes }).nullable(),
  }),
  process: z.object({
    cpuPercent: z.number().nonnegative().nullable(),
    rssBytes: bytes,
    heapUsedBytes: bytes,
    heapTotalBytes: bytes,
    uptimeSeconds: z.number().nonnegative(),
    memoryLimitBytes: bytes.nullable(),
    availableParallelism: z.number().int().positive(),
  }),
  database: z.object({ engine: z.literal('sqlite'), ready: z.boolean(), queryMs: z.number().nonnegative().nullable(), mainFileBytes: bytes.nullable(), walFileBytes: bytes.nullable() }),
})
export type RuntimeSnapshot = z.infer<typeof runtimeSchema>
