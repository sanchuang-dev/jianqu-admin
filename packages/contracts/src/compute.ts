import { z } from 'zod'

// V1 deliberately exposes fixed sample operations, never executable or file names.
export const computeSample = {
  thumbnail: '/v1/services/image.thumbnail.v1/invoke',
  frames: '/v1/services/sample.frames.v1/stream',
  jobs: '/v1/jobs',
  probe: '/v1/probe',
  maxImageBytes: 2 * 1024 * 1024,
} as const

export const computeSubmission = z.strictObject({
  serviceId: z.literal('video.transcode.v1'),
  profile: z.literal('h264-cpu'),
})
export const computeKey = z.uuid()
export const computeDelivery = z.strictObject({ jobId: computeKey, dispatchSeq: z.int().positive() })
export const computeProbe = z.strictObject({
  nodeId: z.union([z.literal('windows-v2'), computeKey]),
  activeStreams: z.int().min(0).max(1),
})
export const computeFrame = z.strictObject({ seq: z.int().nonnegative(), type: z.enum(['start', 'data', 'end']) })
export const computeAttempt = z.union([
  z.strictObject({ state: z.enum(['running', 'failed', 'cancelled', 'expired', 'uncertain']) }),
  z.strictObject({ state: z.literal('succeeded'), bytes: z.int().positive(), sha256: z.string().regex(/^[0-9a-f]{64}$/) }),
])
