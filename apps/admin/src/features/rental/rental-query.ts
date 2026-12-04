import {
  rentalLeaseListQuerySchema, rentalOrderListQuerySchema, rentalPlanListQuerySchema,
  type RentalLeaseListQuery, type RentalOrderListQuery, type RentalPlanListQuery,
} from '@starter/contracts'
import type { PanelQuery } from '../../shared/components/DataPanel'

export type PlanFilters = Pick<RentalPlanListQuery, 'search' | 'status'>
export type PlanQuery = PanelQuery<PlanFilters, never>
export const initialPlanFilters: PlanFilters = {}
export const initialPlanQuery: PlanQuery = { filters: initialPlanFilters, page: 1, pageSize: 20 }
export function toPlanRequest(query: PlanQuery) {
  return rentalPlanListQuerySchema.safeParse({ search: query.filters.search?.trim() || undefined, status: query.filters.status || undefined, page: query.page, pageSize: query.pageSize })
}
export function planSearchParams(query: PlanQuery): URLSearchParams | null {
  const parsed = toPlanRequest(query)
  return parsed.success ? new URLSearchParams(Object.entries(parsed.data).filter(([, value]) => value !== undefined).map(([key, value]) => [key, String(value)])) : null
}
export function readPlanQuery(params: URLSearchParams): PlanQuery | null {
  const parsed = rentalPlanListQuerySchema.safeParse({ search: params.get('search') || undefined, status: params.get('status') || undefined, page: params.get('page') ?? '1', pageSize: params.get('pageSize') ?? '20' })
  if (!parsed.success) return null
  const { page, pageSize, ...filters } = parsed.data
  return { filters, page, pageSize }
}

export type OrderFilters = Pick<RentalOrderListQuery, 'search' | 'orderState' | 'paymentState' | 'fulfillmentState'>
export type OrderQuery = PanelQuery<OrderFilters, never>
export const initialOrderFilters: OrderFilters = {}
export const initialOrderQuery: OrderQuery = { filters: initialOrderFilters, page: 1, pageSize: 20 }
export function toOrderRequest(query: OrderQuery) {
  return rentalOrderListQuerySchema.safeParse({
    search: query.filters.search?.trim() || undefined, orderState: query.filters.orderState || undefined,
    paymentState: query.filters.paymentState || undefined, fulfillmentState: query.filters.fulfillmentState || undefined,
    page: query.page, pageSize: query.pageSize,
  })
}
export function orderSearchParams(query: OrderQuery): URLSearchParams | null {
  const parsed = toOrderRequest(query)
  return parsed.success ? new URLSearchParams(Object.entries(parsed.data).filter(([, value]) => value !== undefined).map(([key, value]) => [key, String(value)])) : null
}
export function readOrderQuery(params: URLSearchParams): OrderQuery | null {
  const parsed = rentalOrderListQuerySchema.safeParse({
    search: params.get('search') || undefined, orderState: params.get('orderState') || undefined,
    paymentState: params.get('paymentState') || undefined, fulfillmentState: params.get('fulfillmentState') || undefined,
    page: params.get('page') ?? '1', pageSize: params.get('pageSize') ?? '20',
  })
  if (!parsed.success) return null
  const { page, pageSize, ...filters } = parsed.data
  return { filters, page, pageSize }
}

export type LeaseFilters = Pick<RentalLeaseListQuery, 'search' | 'state'>
export type LeaseQuery = PanelQuery<LeaseFilters, never>
export const initialLeaseFilters: LeaseFilters = {}
export const initialLeaseQuery: LeaseQuery = { filters: initialLeaseFilters, page: 1, pageSize: 20 }
export function toLeaseRequest(query: LeaseQuery) {
  return rentalLeaseListQuerySchema.safeParse({ search: query.filters.search?.trim() || undefined, state: query.filters.state || undefined, page: query.page, pageSize: query.pageSize })
}
export function leaseSearchParams(query: LeaseQuery): URLSearchParams | null {
  const parsed = toLeaseRequest(query)
  return parsed.success ? new URLSearchParams(Object.entries(parsed.data).filter(([, value]) => value !== undefined).map(([key, value]) => [key, String(value)])) : null
}
export function readLeaseQuery(params: URLSearchParams): LeaseQuery | null {
  const parsed = rentalLeaseListQuerySchema.safeParse({ search: params.get('search') || undefined, state: params.get('state') || undefined, page: params.get('page') ?? '1', pageSize: params.get('pageSize') ?? '20' })
  if (!parsed.success) return null
  const { page, pageSize, ...filters } = parsed.data
  return { filters, page, pageSize }
}

export function yuan(cents: number) { return '¥' + (cents / 100).toFixed(2) }
export function centsFromYuan(value: string): number | null {
  const match = /^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(value.trim())
  if (!match) return null
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'))
}
export const dateTime = (value: number) => new Date(value).toLocaleString('zh-CN', { hour12: false })
