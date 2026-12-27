import { mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { computeSample } from '@starter/contracts'
import { openLedger, type Ledger } from '../src/compute/ledger.js'
import { privateCompute, type NodeChannel } from '../src/compute/transport.js'

const token = randomBytes(32).toString('hex')
const headers = { Authorization: 'Bearer ' + token }
let ledger: Ledger

beforeEach(async () => {
  const dir = process.env.STARTER_TEST_DIR
  if (!dir) throw new Error('Use scripts/test.mjs')
  ledger = await openLedger(join(await mkdtemp(join(dir, 'compute-entry-')), 'entry.db'))
})
afterEach(() => { ledger?.close() })

it('enforces credentials, operation and payload bounds before forwarding', async () => {
  let calls = 0
  const reject = async (): Promise<never> => { calls++; throw new Error('unexpected node call') }
  const app = privateCompute({ call: reject, attempt: reject }, ledger, token, () => true)
  expect((await app.request('/v1/probe')).status).toBe(401)
  expect((await app.request('/v1/probe', { headers: { Authorization: 'Bearer ' + '0'.repeat(64) } })).status).toBe(401)
  expect((await app.request('/v1/services/unknown/invoke', { method: 'POST', headers })).status).toBe(404)
  expect((await app.request(computeSample.thumbnail, {
    method: 'POST', headers: { ...headers, 'Content-Type': 'image/png' },
    body: new Uint8Array(computeSample.maxImageBytes + 1),
  })).status).toBe(413)
  expect((await app.request(computeSample.jobs, {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
    body: JSON.stringify({ serviceId: 'video.transcode.v1', profile: 'h264-cpu', path: 'no' }),
  })).status).toBe(400)
  expect(calls).toBe(0)
  expect(await ledger.pending()).toEqual([])
})

it('does not claim that a still running transcode has stopped', async () => {
  const { jobId } = await ledger.submit(randomUUID(), 'transcode')
  await ledger.claim(jobId, 1, 'windows-v2', 30000)
  const node: NodeChannel = {
    call: async () => { throw new Error('unexpected call') },
    attempt: async () => ({ state: 'running' }),
  }
  const app = privateCompute(node, ledger, token, () => true)
  const response = await app.request('/v1/jobs/' + jobId + '/cancel', { method: 'POST', headers })
  expect(response.status).toBe(202)
  expect(await response.json()).toMatchObject({ state: 'cancelled', stopConfirmed: false })
  expect(await ledger.finish(jobId, 1, 'windows-v2', { bytes: 9, sha256: 'b'.repeat(64) })).toBe(false)
})
