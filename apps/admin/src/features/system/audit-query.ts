import dayjs from 'dayjs'
import { auditListQuerySchema, type AuditListQuery } from '@starter/contracts'
import type { DateRangeValue, PanelQuery } from '../../shared/components/DataPanel'

export type AuditFilters = Pick<AuditListQuery, 'action' | 'outcome' | 'actorUsername' | 'resourceId' | 'requestId'> & { dates?: DateRangeValue }
export type AuditQuery = PanelQuery<AuditFilters, never>
export const initialAuditFilters: AuditFilters = {}
export const initialAuditQuery: AuditQuery = { filters: initialAuditFilters, page: 1, pageSize: 20 }

function dateBoundary(value: string | undefined, end: boolean) {
  if (!value) return undefined
  const day = dayjs(value)
  if (!day.isValid() || day.format('YYYY-MM-DD') !== value) return NaN
  return (end ? day.endOf('day') : day.startOf('day')).valueOf()
}

export function toAuditRequest(query: AuditQuery) {
  const { dates, actorUsername, resourceId, requestId, ...filters } = query.filters
  return auditListQuerySchema.safeParse({
    ...filters, actorUsername: actorUsername?.trim() || undefined,
    resourceId: resourceId?.trim() || undefined, requestId: requestId?.trim() || undefined,
    from: dateBoundary(dates?.start, false), to: dateBoundary(dates?.end, true),
    page: query.page, pageSize: query.pageSize,
  })
}

// Store applied filter intent in URL, never results or credentials. Dates stay
// calendar dates, so they remain meaningful in the browser's local timezone.
export function auditSearchParams(query: AuditQuery): URLSearchParams | null {
  const parsed = toAuditRequest(query)
  if (!parsed.success) return null
  const { from: _from, to: _to, ...values } = parsed.data
  void _from; void _to
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(values)) if (value !== undefined) params.set(key, String(value))
  if (query.filters.dates?.start) params.set('start', query.filters.dates.start)
  if (query.filters.dates?.end) params.set('end', query.filters.dates.end)
  return params
}

export function readAuditQuery(params: URLSearchParams): AuditQuery | null {
  const keys = ['action', 'outcome', 'actorUsername', 'resourceId', 'requestId'] as const
  const raw = Object.fromEntries(keys.flatMap(key => params.has(key) ? [[key, params.get(key)]] : []))
  const start = params.get('start') || undefined
  const end = params.get('end') || undefined
  const parsed = auditListQuerySchema.safeParse({ ...raw, page: params.get('page') ?? '1', pageSize: params.get('pageSize') ?? '20' })
  if (!parsed.success) return null
  const { page, pageSize, from: _from, to: _to, ...rest } = parsed.data
  void _from; void _to
  const filters = Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined && value !== '')) as AuditFilters
  if (start || end) filters.dates = { start, end }
  const query = { page, pageSize, filters }
  return toAuditRequest(query).success ? query : null
}
