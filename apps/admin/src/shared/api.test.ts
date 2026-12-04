import { afterEach, describe, expect, it, vi } from 'vitest'
import { healthSchema } from '@starter/contracts'
import { ApiError, errorMessage, request } from './api'

afterEach(() => vi.unstubAllGlobals())

describe('API client response contract', () => {
  it('parses valid JSON and preserves the request options', async () => {
    const mock = vi.fn().mockResolvedValue(Response.json({ status: 'ok', database: 'ready' }))
    vi.stubGlobal('fetch', mock)
    await expect(request('/healthz', healthSchema)).resolves.toEqual({ status: 'ok', database: 'ready' })
    expect(mock).toHaveBeenCalledWith('/api/healthz', expect.objectContaining({ credentials: 'same-origin', method: 'GET' }))
  })

  it('rejects malformed success responses with the request ID', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html/>', { headers: { 'x-request-id': 'trace' } })))
    await expect(request('/healthz', healthSchema)).rejects.toMatchObject({ code: 'invalid_response', requestId: 'trace' })
  })

  it('does not interpret an HTML fallback as a successful logout/delete', async () => {
    const mock = vi.fn().mockResolvedValueOnce(new Response('<html/>')).mockResolvedValueOnce(new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', mock)
    await expect(request('/auth/logout', null, { method: 'POST' })).rejects.toMatchObject({ code: 'invalid_response' })
    await expect(request('/auth/logout', null, { method: 'POST' })).resolves.toBeUndefined()
  })

  it('uses a safe fallback for unknown error codes', () => {
    expect(errorMessage(new ApiError(500, 'constructor', 'trace'))).toBe('服务请求失败（请求编号：trace）')
  })
})
