import { expect, it, vi } from 'vitest'
import { createApiClient, type Transport } from '../src/index.js'

it('sends only the Mini public challenge and CSRF in the request, validates the paired receipt and never retries authorization', async () => {
  const scan = { challenge: 'c'.repeat(64), expires: 1_850_000_000 }
  const response = { expiresAt: scan.expires * 1000 }
  const transport = vi.fn<Transport>()
    .mockResolvedValueOnce({ status: 201, body: response })
    .mockResolvedValueOnce({ status: 200, body: { state: 'paired' } })
    .mockResolvedValueOnce({ status: 200, body: { state: 'unverified' } })
    .mockResolvedValueOnce({ status: 201, body: { ...response, pairingCode: 'forbidden' } })
  const api = createApiClient(transport)
  const input = { body: JSON.stringify(scan), method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': 'csrf' } }
  await expect(api.approveMiniPairing('id', scan, 'csrf')).resolves.toEqual(response)
  expect(transport).toHaveBeenNthCalledWith(1, expect.objectContaining({ ...input, url: '/api/devices/id/mini-pairing' }))
  await expect(api.getMiniPairingStatus('id', scan, 'csrf')).resolves.toEqual({ state: 'paired' })
  expect(transport).toHaveBeenNthCalledWith(2, expect.objectContaining({ ...input, url: '/api/devices/id/mini-pairing/status' }))
  await expect(api.getMiniPairingStatus('id', scan, 'csrf')).rejects.toMatchObject({ code: 'invalid_response' })
  await expect(api.approveMiniPairing('id', scan, 'csrf')).rejects.toMatchObject({ code: 'invalid_response' })
  expect(transport).toHaveBeenCalledTimes(4)
})
