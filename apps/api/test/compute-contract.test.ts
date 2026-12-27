import { expect, it } from 'vitest'
import { computeSubmission, computeDelivery, computeFrame, computeAttempt } from '@starter/contracts'

it('only accepts the fixed V1 transcode and a versioned delivery', () => {
  const input = { serviceId: 'video.transcode.v1', profile: 'h264-cpu' }
  expect(computeSubmission.parse(input)).toEqual(input)
  expect(computeSubmission.safeParse({ ...input, path: 'unexpected' }).success).toBe(false)
  expect(computeDelivery.safeParse({ jobId: 'not-a-uuid', dispatchSeq: 0 }).success).toBe(false)
})

it('requires complete results and rejects unknown stream events', () => {
  expect(computeFrame.parse({ seq: 0, type: 'start' }).seq).toBe(0)
  expect(computeFrame.safeParse({ seq: 1, type: 'shell' }).success).toBe(false)
  expect(computeAttempt.safeParse({ state: 'succeeded' }).success).toBe(false)
  expect(computeAttempt.safeParse({ state: 'succeeded', bytes: 100, sha256: 'a'.repeat(64) }).success).toBe(true)
})
