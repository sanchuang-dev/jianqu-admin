import { describe, expect, it } from 'vitest'
import { deviceSearchParams, readDeviceQuery, toDeviceRequest } from './device-query'

describe('device list query', () => {
  it('restores filters and pagination from URL, normalizes empty search', () => {
    const query = readDeviceQuery(new URLSearchParams('search=AB&status=disabled&page=2&pageSize=10'))!
    expect(toDeviceRequest(query)).toMatchObject({ success: true, data: { search: 'AB', status: 'disabled', page: 2, pageSize: 10 } })
    expect(readDeviceQuery(deviceSearchParams(query)!)).toEqual(query)
    expect(toDeviceRequest({ filters: { search: '  ' }, page: 1, pageSize: 20 })).toMatchObject({ success: true, data: { search: undefined } })
  })
  it('rejects unsupported status and invalid page boundaries', () => {
    expect(readDeviceQuery(new URLSearchParams('status=paired'))).toBeNull()
    expect(readDeviceQuery(new URLSearchParams('pageSize=101'))).toBeNull()
    expect(deviceSearchParams({ filters: { search: 'a'.repeat(161) }, page: 1, pageSize: 20 })).toBeNull()
  })
})
