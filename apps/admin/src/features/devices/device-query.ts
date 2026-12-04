import { deviceListQuerySchema, type DeviceListQuery } from '@starter/contracts'
import type { PanelQuery } from '../../shared/components/DataPanel'

export type DeviceFilters = Pick<DeviceListQuery, 'search' | 'status'>
export type DeviceQuery = PanelQuery<DeviceFilters, never>
export const initialDeviceFilters: DeviceFilters = {}
export const initialDeviceQuery: DeviceQuery = { filters: initialDeviceFilters, page: 1, pageSize: 20 }

export function toDeviceRequest(query: DeviceQuery) {
  return deviceListQuerySchema.safeParse({ search: query.filters.search?.trim() || undefined, status: query.filters.status || undefined, page: query.page, pageSize: query.pageSize })
}
export function deviceSearchParams(query: DeviceQuery): URLSearchParams | null {
  const parsed = toDeviceRequest(query)
  if (!parsed.success) return null
  return new URLSearchParams(Object.entries(parsed.data).filter(([, value]) => value !== undefined).map(([key, value]) => [key, String(value)]))
}
export function readDeviceQuery(params: URLSearchParams): DeviceQuery | null {
  const parsed = deviceListQuerySchema.safeParse({ search: params.get('search') || undefined, status: params.get('status') || undefined, page: params.get('page') ?? '1', pageSize: params.get('pageSize') ?? '20' })
  if (!parsed.success) return null
  const { page, pageSize, ...filters } = parsed.data
  return { filters, page, pageSize }
}
