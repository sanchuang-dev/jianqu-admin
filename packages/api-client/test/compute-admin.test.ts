import { describe, expect, it, vi } from 'vitest'
import { computeActionSchema, computeCreateSchema } from '@starter/contracts'
import { createApiClient, type Transport } from '../src/index.js'

const node = {
  id: '10000000-0000-4000-8000-000000000001', name: '工作机', state: 'pending', revision: 1,
  generation: 1, port: 19201, fingerprint: null, lastSeenAt: null, ready: false, services: [],
}

describe('compute administration contract', () => {
  it('normalizes names and rejects missing revisions, unsupported actions and extra fields', () => {
    expect(computeCreateSchema.parse({ name: ' 工作机 ' })).toEqual({ name: '工作机' })
    for (const name of [' ', 'a'.repeat(41)]) expect(computeCreateSchema.safeParse({ name }).success).toBe(false)
    for (const action of [{ action: 'pause' }, { action: 'execute', revision: 1 }, { action: 'approve', revision: 1, port: 10 }]) {
      expect(computeActionSchema.safeParse(action).success).toBe(false)
    }
  })

  it('uses the staff transport and accepts the enrollment code only on create', async () => {
    const transport = vi.fn<Transport>()
      .mockResolvedValueOnce({ status: 201, body: { node, code: 'sample' } })
      .mockResolvedValueOnce({ status: 200, body: { ...node, state: 'revoked', revision: 2 } })
      .mockResolvedValueOnce({ status: 200, body: { enabled: true, nodes: [{ ...node, code: 'sample' }], jobs: [] } })
    const client = createApiClient(transport)
    await expect(client.createComputeNode({ name: node.name }, 'csrf')).resolves.toMatchObject({ code: 'sample' })
    await expect(client.changeComputeNode(node.id, { action: 'revoke', revision: 1 }, 'csrf')).resolves.toMatchObject({ state: 'revoked' })
    await expect(client.computeOverview()).rejects.toMatchObject({ code: 'invalid_response' })
    const headers = { 'Content-Type': 'application/json', 'X-CSRF-Token': 'csrf' }
    expect(transport.mock.calls[0]?.[0]).toMatchObject({ url: '/api/compute/nodes', method: 'POST', headers, body: '{"name":"工作机"}' })
    expect(transport.mock.calls[1]?.[0]).toMatchObject({
      url: '/api/compute/nodes/' + node.id + '/action', method: 'POST', headers, body: '{"action":"revoke","revision":1}',
    })
    expect(transport.mock.calls[2]?.[0]).toMatchObject({ url: '/api/compute', method: 'GET' })
  })

  it('cancels in-flight overview requests without retrying', async () => {
    const controller = new AbortController()
    const transport = vi.fn<Transport>(() => new Promise(() => {}))
    const pending = createApiClient(transport).computeOverview(controller.signal)
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(transport.mock.calls[0]?.[0].signal.aborted).toBe(true)
    expect(transport).toHaveBeenCalledTimes(1)
  })
})
