import { describe, expect, it } from 'vitest'
import dayjs from 'dayjs'
import { auditSearchParams, readAuditQuery, toAuditRequest, initialAuditQuery } from './audit-query'

describe('audit query boundary', () => {
  it('roundtrips applied filters and translates inclusive local calendar dates', () => {
    const query = { page: 2, pageSize: 10, filters: { actorUsername: 'admin', outcome: 'success' as const, dates: { start: '2026-03-08', end: '2026-03-08' } } }
    const params = auditSearchParams(query)!
    expect(readAuditQuery(params)).toEqual(query)
    const result = toAuditRequest(query)
    expect(result.success && result.data).toMatchObject({
      actorUsername: 'admin', outcome: 'success',
      from: dayjs('2026-03-08').startOf('day').valueOf(), to: dayjs('2026-03-08').endOf('day').valueOf(),
    })
  })
  it('rejects invalid IDs, dates, ranges and pagination before issuing a request', () => {
    for (const value of ['resourceId=bad', 'start=2026-02-30', 'start=2026-12-02&end=2026-12-01', 'outcome=other', 'pageSize=101']) {
      expect(readAuditQuery(new URLSearchParams(value))).toBeNull()
    }
    expect(auditSearchParams({ ...initialAuditQuery, filters: { requestId: 'invalid' } })).toBeNull()
  })
  it('normalizes cleared fields and defaults without sending empty ID parameters', () => {
    expect(readAuditQuery(new URLSearchParams())).toEqual(initialAuditQuery)
    const params = auditSearchParams({ ...initialAuditQuery, filters: { actorUsername: ' ADMIN ', resourceId: '', requestId: '', dates: {} } })!
    expect(params.toString()).toBe('page=1&pageSize=20&actorUsername=admin')
  })
})
