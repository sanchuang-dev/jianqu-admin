import { dateBoundary } from '../../shared/panel-dates'
import { sosListQuerySchema, type SosListQuery } from '@starter/contracts'
import type { DateRangeValue, PanelQuery } from '../../shared/components/DataPanel'

export type SosFilters = Pick<SosListQuery, 'search' | 'source' | 'status'> & { dates?: DateRangeValue }

export function readSosQuery(params: URLSearchParams) {
  const start = params.get('start') || undefined
  const end = params.get('end') || undefined
  const parsed = sosListQuerySchema.safeParse({
    page: params.get('page') ?? undefined,
    pageSize: params.get('pageSize') ?? undefined,
    search: params.get('search')?.trim() || undefined,
    source: params.get('source') || undefined,
    status: params.get('status') || undefined,
    from: dateBoundary(start, false),
    to: dateBoundary(end, true),
  })
  if (!parsed.success) return null
  const { page, pageSize, search, status, source } = parsed.data
  const filters: SosFilters = { search, status, source, dates: start || end ? { start, end } : undefined }
  return { request: parsed.data, query: { page, pageSize, filters } }
}

export function sosSearchParams({ page, pageSize, filters }: PanelQuery<SosFilters, never>) {
  const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) })
  const { search, source, status, dates } = filters
  if (search?.trim()) params.set('search', search.trim())
  if (source) params.set('source', source)
  if (status) params.set('status', status)
  if (dates?.start) params.set('start', dates.start)
  if (dates?.end) params.set('end', dates.end)
  return readSosQuery(params) ? params : null
}
