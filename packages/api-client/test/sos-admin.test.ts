import { expect, it, vi } from 'vitest'
import { createApiClient, type Transport } from '../src/index.js'

it('validates staff SOS queries, handled responses and CSRF writes independently of device acknowledgements', async () => {
  const transport = vi.fn<Transport>()
  const api = createApiClient(transport)
  const receiptId = '10000000-0000-4000-8000-000000000001'
  const pending = {
    receiptId, eventId: '20000000-0000-4000-8000-000000000002', deviceId: '30000000-0000-4000-8000-000000000003',
    assetCode: 'DEV-01', displayName: '小暖', source: 'screen', receivedAt: 1,
    status: 'pending', handledAt: null, handledBy: null,
  }
  const query = { page: 1, pageSize: 20, search: 'DEV-01', status: 'pending' } as const
  transport.mockResolvedValueOnce({ status: 200, body: { rows: [pending], total: 1 } })
  await expect(api.listSosEvents(query)).resolves.toEqual({ rows: [pending], total: 1 })
  expect(transport).toHaveBeenCalledWith(expect.objectContaining({ method: 'GET', url: '/api/sos?page=1&pageSize=20&search=DEV-01&status=pending' }))
  transport.mockResolvedValueOnce({ status: 200, body: pending })
  await expect(api.handleSosEvent(receiptId, 'csrf')).rejects.toMatchObject({ code: 'invalid_response' })
  const handled = { ...pending, status: 'handled', handledAt: 2, handledBy: 'admin' }
  transport.mockResolvedValueOnce({ status: 200, body: handled })
  await expect(api.handleSosEvent(receiptId, 'csrf')).resolves.toEqual(handled)
  expect(transport).toHaveBeenLastCalledWith(expect.objectContaining({
    method: 'POST', url: '/api/sos/' + receiptId + '/handle', headers: expect.objectContaining({ 'X-CSRF-Token': 'csrf' }),
  }))
})

it('posts only typed, versioned drill actions and rejects an unverified response', async () => {
  const transport = vi.fn<Transport>()
  const api = createApiClient(transport)
  const id = '10000000-0000-4000-8000-000000000001'
  expect(() => api.progressDrill(id, { action: 'handoff', version: -1 }, 'csrf')).toThrow()
  expect(transport).not.toHaveBeenCalled()
  transport.mockResolvedValueOnce({ status: 200, body: {} })
  await expect(api.progressDrill(id, { action: 'handoff', version: 3 }, 'csrf')).rejects.toMatchObject({ code: 'invalid_response' })
  expect(transport).toHaveBeenCalledWith(expect.objectContaining({ method: 'POST', url: '/api/sos/drill/' + id + '/progress',
    headers: expect.objectContaining({ 'X-CSRF-Token': 'csrf' }) }))
})
