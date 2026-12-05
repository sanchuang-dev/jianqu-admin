import { useMutation, useQuery } from '@tanstack/react-query'
import { useNavigate, useSearchParams } from 'react-router'
import { Tag, Typography } from 'antd'
import type { RentalLease, Session } from '@starter/contracts'
import { DataPanel, type PanelColumn, type PanelFilter } from '../../shared/components/DataPanel'
import { PageHeader } from '../../components/PageHeader'
import { api, ApiError, errorMessage, isSessionExpired } from '../../shared/api'
import { RequestPageError, requestFailureTitle, shouldPresentError, useOperationFeedback } from '../../shared/feedback'
import { dateTime, initialLeaseFilters, initialLeaseQuery, leaseSearchParams, readLeaseQuery, toLeaseRequest, type LeaseFilters } from './rental-query'

const filters: PanelFilter<LeaseFilters>[] = [
  { key: 'search', kind: 'text', label: '设备 / 订单', placeholder: '搜索设备编号、名称或订单号' },
  { key: 'state', kind: 'status', label: '租约状态', options: [{ value: 'active', label: '有效' }, { value: 'expired', label: '已到期' }] },
]
const columns: PanelColumn<RentalLease, never>[] = [
  { key: 'device', title: '设备', dataIndex: 'deviceAssetCode', width: 170, hideable: false, ellipsis: true },
  { key: 'name', title: '设备名称', dataIndex: 'deviceDisplayName', width: 180, ellipsis: true },
  { key: 'state', title: '状态', dataIndex: 'state', width: 90, render: (value: string) => <Tag color={value === 'active' ? 'success' : 'default'}>{value === 'active' ? '有效' : '已到期'}</Tag> },
  { key: 'starts', title: '开始', dataIndex: 'startsAt', width: 180, render: dateTime },
  { key: 'ends', title: '到期', dataIndex: 'endsAt', width: 180, render: dateTime },
  { key: 'policy', title: '租期策略', dataIndex: 'termPolicy', width: 180, render: (value: string) => value === 'fixed_30_day_month' ? '固定 30 天/月' : '固定 30 天/月（测试）' },
  { key: 'order', title: '订单号', dataIndex: 'orderId', width: 140, ellipsis: true, render: (value: string) => <Typography.Text copyable={{ text: value }}>{value.slice(0, 8)}</Typography.Text> },
]

export function LeasesPage({ session }: { session: Session }) {
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const parsed = readLeaseQuery(params)
  const query = parsed ?? initialLeaseQuery
  const request = toLeaseRequest(query)
  const feedback = useOperationFeedback()
  const key = ['account', session.user.id, 'rental-leases'] as const
  const list = useQuery({
    queryKey: [...key, 'list', request.success ? request.data : null],
    enabled: parsed !== null && request.success,
    queryFn: ({ signal }) => {
      if (!request.success) throw new Error('Invalid lease query')
      return api.listRentalLeases(request.data, signal)
    },
  })
  const refresh = useMutation({ mutationFn: () => list.refetch(), onError: feedback.failure })
  if (list.isError && isSessionExpired(list.error)) return null
  if (list.error instanceof ApiError && list.error.code === 'forbidden') return <RequestPageError error={list.error} onBack={() => navigate('/')} />
  return <div className="page">
    <PageHeader title="设备租约" description="租约由可信支付确认后的唯一履约事务生成；自然到期不延长租约。" />
    {!parsed ? <RequestPageError title="筛选条件无效" error={new ApiError(400, 'invalid_input')} onRetry={() => setParams({}, { replace: true })} /> :
      <DataPanel<RentalLease, LeaseFilters, never> id="rental-leases" label="设备租约" rowKey={row => row.leaseId}
        query={query} initialFilters={initialLeaseFilters} filters={filters}
        onQueryChange={next => { const search = leaseSearchParams(next); if (!search) return false; setParams(search, { replace: true }) }}
        columns={columns}
        data={{ rows: list.data?.rows ?? [], total: list.data?.total ?? 0, loading: list.isFetching || refresh.isPending, error: list.isError && shouldPresentError(list.error) ? new Error(errorMessage(list.error)) : undefined }}
        errorTitle={requestFailureTitle(list.error)} onRefresh={() => refresh.mutate()}
        pageSizeOptions={[10, 20, 50, 100]}
        renderCard={row => <div><Typography.Text strong>{row.deviceAssetCode}</Typography.Text><Tag style={{ marginLeft: 8 }} color={row.state === 'active' ? 'success' : 'default'}>{row.state === 'active' ? '有效' : '已到期'}</Tag><div><Typography.Text type="secondary">至 {dateTime(row.endsAt)}</Typography.Text></div></div>}
        rowActions={row => [{ key: 'order', label: '订单', onClick: () => navigate('/rental/orders?search=' + encodeURIComponent(row.orderId)) }]} />}
  </div>
}
