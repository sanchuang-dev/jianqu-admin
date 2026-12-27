import { voiceUsageQuerySchema, type VoiceUsageQuery } from '@starter/contracts'
import type { DateRangeValue, PanelQuery } from '../../shared/components/DataPanel'
import { dateBoundary } from '../../shared/panel-dates'

export type UsageFilters = Pick<VoiceUsageQuery, 'search'> & { dates?: DateRangeValue }

export function readUsageQuery(params: URLSearchParams) {
  const start = params.get('start') || undefined
  const end = params.get('end') || undefined
  const parsed = voiceUsageQuerySchema.safeParse({
    page: params.get('page') ?? undefined,
    pageSize: params.get('pageSize') ?? undefined,
    search: params.get('search')?.trim() || undefined,
    from: dateBoundary(start, false),
    to: dateBoundary(end, true),
  })
  if (!parsed.success) return null
  const { page, pageSize, search } = parsed.data
  const filters: UsageFilters = { search, dates: start || end ? { start, end } : undefined }
  return { request: parsed.data, query: { page, pageSize, filters } }
}

export function usageParams({ page, pageSize, filters }: PanelQuery<UsageFilters, never>) {
  const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) })
  if (filters.search?.trim()) params.set('search', filters.search.trim())
  if (filters.dates?.start) params.set('start', filters.dates.start)
  if (filters.dates?.end) params.set('end', filters.dates.end)
  return readUsageQuery(params) ? params : null
}
