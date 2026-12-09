import { describe, expect, it, vi } from 'vitest'
import { createApiClient, ApiError, errorMessage, isCanceled, isSessionExpired, type Transport } from '../src/index.js'
import { serverErrors } from '@starter/contracts'

describe('shared communication client', () => {
  it('validates successful JSON and serializes the write contract', async () => {
    const transport = vi.fn<Transport>().mockResolvedValue({ status: 201, body: { id: '10000000-0000-4000-8000-000000000001', title: 'record', description: '', createdAt: 1, updatedAt: 1 } })
    const api = createApiClient(transport)
    await expect(api.saveRecord({ title: 'record', description: '' }, 'csrf')).resolves.toMatchObject({ title: 'record' })
    expect(transport).toHaveBeenCalledTimes(1)
    expect(transport).toHaveBeenCalledWith(expect.objectContaining({ url: '/api/records', method: 'POST', body: '{"title":"record","description":""}', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': 'csrf' } }))
  })

  it('serializes audit filters and validates the response contract', async () => {
    const transport = vi.fn<Transport>().mockResolvedValueOnce({ status: 200, body: { rows: [], total: 0 } })
    const api = createApiClient(transport)
    await expect(api.listAuditEvents({ page: 2, pageSize: 10, outcome: 'failed', actorUsername: 'admin' })).resolves.toEqual({ rows: [], total: 0 })
    expect(transport).toHaveBeenCalledWith(expect.objectContaining({ url: '/api/system/audit?page=2&pageSize=10&outcome=failed&actorUsername=admin', method: 'GET' }))
    transport.mockResolvedValueOnce({ status: 200, body: { rows: [{ outcome: 'unknown' }], total: 1 } })
    await expect(api.listAuditEvents({ page: 1, pageSize: 20 })).rejects.toMatchObject({ code: 'invalid_response' })
  })

  it('recognizes every server error status, ignores raw message, and retains field errors', async () => {
    for (const [code, definition] of Object.entries(serverErrors)) {
      const api = createApiClient(async () => ({ status: definition.status, body: { error: { code, message: 'internal detail', requestId: 'trace', fields: [{ field: 'title', message: '输入格式无效' }] } } }))
      await expect(api.health()).rejects.toMatchObject({ code, status: definition.status, message: definition.label, requestId: 'trace', fields: code === 'invalid_input' ? [{ field: 'title', message: '输入格式无效' }] : [] })
    }
  })

  it('does not treat wrong credentials or inconsistent status as session expiry', async () => {
    const transport = vi.fn<Transport>()
    const api = createApiClient(transport)
    transport.mockResolvedValueOnce({ status: 401, body: { error: { code: 'unauthenticated', requestId: 'trace', message: 'expired' } } })
    await expect(api.readSession()).resolves.toBeNull()
    transport.mockResolvedValueOnce({ status: 401, body: { error: { code: 'invalid_credentials', requestId: 'trace', message: 'wrong' } } })
    await expect(api.readSession()).rejects.toMatchObject({ code: 'invalid_credentials' })
    transport.mockResolvedValueOnce({ status: 500, body: { error: { code: 'unauthenticated', requestId: 'trace', message: 'wrong status' } } })
    await expect(api.readSession()).rejects.toMatchObject({ code: 'request_failed' })
    expect(isSessionExpired(new ApiError(401, 'invalid_credentials'))).toBe(false)
  })

  it('rejects unknown codes and unexpected success bodies safely', async () => {
    const transport = vi.fn<Transport>()
    const api = createApiClient(transport)
    transport.mockResolvedValueOnce({ status: 500, body: { error: { code: 'constructor', message: 'secret', requestId: 'trace' } } })
    await expect(api.health()).rejects.toMatchObject({ code: 'request_failed', requestId: 'trace' })
    transport.mockResolvedValueOnce({ status: 200, body: '<html/>' })
    await expect(api.logout('csrf')).rejects.toMatchObject({ code: 'invalid_response' })
    transport.mockResolvedValueOnce({ status: 204, body: '' })
    await expect(api.logout('csrf')).resolves.toBeUndefined()
    expect(errorMessage(new ApiError(500, 'constructor', 'trace'))).toBe('服务请求失败（请求编号：trace）')
  })

  it('aborts timed-out transport and never retries writes', async () => {
    let signal: AbortSignal | undefined
    const transport = vi.fn<Transport>(({ signal: s }) => {
      signal = s
      return new Promise(() => {})
    })
    const api = createApiClient(transport, 15)
    await expect(api.logout('csrf')).rejects.toMatchObject({ code: 'request_timeout' })
    expect(signal?.aborted).toBe(true)
    expect(transport).toHaveBeenCalledTimes(1)
  })

  it('preserves caller cancellation and classifies connection failure', async () => {
    const transport = vi.fn<Transport>(() => new Promise(() => {}))
    const api = createApiClient(transport)
    const controller = new AbortController()
    const pending = api.health(controller.signal)
    controller.abort()
    await expect(pending).rejects.toSatisfy(isCanceled)
    expect(transport.mock.calls[0]?.[0].signal.aborted).toBe(true)
    transport.mockRejectedValueOnce(new Error('offline'))
    await expect(api.health()).rejects.toMatchObject({ code: 'network_error' })
  })

  it('uploads one APK as multipart and validates the version response', async () => {
    const version = {
      versionId: '10000000-0000-4000-8000-000000000001', appId: '10000000-0000-4000-8000-000000000002',
      packageName: 'com.example.appops', versionCode: 101, versionName: '1.0.1', sizeBytes: 8536,
      sha256: 'a'.repeat(64), signerSha256: 'b'.repeat(64), minSdk: 30, abis: [],
      status: 'STAGED', createdAt: 1, approvedAt: null,
    }
    const transport = vi.fn<Transport>().mockResolvedValue({ status: 201, body: version })
    const api = createApiClient(transport)
    await expect(api.uploadAppOpsVersion(version.appId, new Blob([new Uint8Array([1, 2, 3])]), 'csrf')).resolves.toMatchObject({ versionCode: 101, status: 'STAGED' })
    const request = transport.mock.calls[0]![0]
    expect(request).toMatchObject({ url: '/api/app-ops/apps/' + version.appId + '/versions', method: 'POST', headers: { 'X-CSRF-Token': 'csrf' } })
    expect(request.body).toBeInstanceOf(FormData)
    expect((request.body as FormData).get('file')).toBeInstanceOf(Blob)
  })
})
