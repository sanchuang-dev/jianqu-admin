import { useRef, useState } from 'react'
import { App, Button, Descriptions, Modal, Space, Spin, Tag, Typography } from 'antd'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useSearchParams } from 'react-router'
import type { RentalOrder, Session } from '@starter/contracts'
import { DataPanel, type PanelColumn, type PanelFilter } from '../../shared/components/DataPanel'
import { PageHeader } from '../../components/PageHeader'
import { api, ApiError, errorMessage, isSessionExpired } from '../../shared/api'
import { RequestAlert, RequestPageError, requestFailureTitle, shouldPresentError, useOperationFeedback } from '../../shared/feedback'
import { dateTime, initialOrderFilters, initialOrderQuery, orderSearchParams, readOrderQuery, toOrderRequest, yuan, type OrderFilters } from './rental-query'

const orderLabels = { open: '待支付', cancelled: '已取消', closed: '已关闭' } as const
const paymentLabels = { pending: '未收款', paid: '已收款' } as const
const channelLabel = (row: RentalOrder) => row.payment?.channel === 'wechat_native' ? '微信 Native' : row.payment?.channel === 'simulated_test' ? 'TEST 模拟' : '—'
const providerLabels = { prepared: '待提交', uncertain: '渠道结果待确认', payable: '二维码已生成', closed: '渠道已关闭', paid: '渠道已确认收款' } as const
const fulfillmentLabels = { pending: '未履约', fulfilled: '已履约', failed: '履约异常' } as const
const filters: PanelFilter<OrderFilters>[] = [
  { key: 'search', kind: 'text', label: '订单 / 设备 / 套餐', placeholder: '搜索订单、设备编号或套餐' },
  { key: 'orderState', kind: 'status', label: '订单状态', options: Object.entries(orderLabels).map(([value, label]) => ({ value, label })) },
  { key: 'paymentState', kind: 'status', label: '支付状态', options: Object.entries(paymentLabels).map(([value, label]) => ({ value, label })) },
  { key: 'fulfillmentState', kind: 'status', label: '履约状态', options: Object.entries(fulfillmentLabels).map(([value, label]) => ({ value, label })) },
]
const stateColor = (value: string) => value === 'paid' || value === 'fulfilled' ? 'success' : value === 'failed' ? 'error' : value === 'open' ? 'processing' : 'default'
const columns: PanelColumn<RentalOrder, never>[] = [
  { key: 'orderId', title: '订单号', dataIndex: 'orderId', width: 150, hideable: false, ellipsis: true, render: (value: string) => <Typography.Text copyable={{ text: value }}>{value.slice(0, 8)}</Typography.Text> },
  { key: 'device', title: '设备', dataIndex: 'deviceAssetCode', width: 160, ellipsis: true },
  { key: 'plan', title: '套餐', dataIndex: 'planName', width: 160, ellipsis: true },
  { key: 'amount', title: '金额', dataIndex: 'amountCents', width: 110, render: yuan },
  { key: 'orderState', title: '订单', dataIndex: 'orderState', width: 100, render: (value: string) => <Tag color={stateColor(value)}>{orderLabels[value as keyof typeof orderLabels]}</Tag> },
  { key: 'channel', title: '渠道', width: 130, render: (_value, row) => channelLabel(row) },
  { key: 'paymentState', title: '支付', dataIndex: 'paymentState', width: 100, render: (value: string) => <Tag color={stateColor(value)}>{paymentLabels[value as keyof typeof paymentLabels]}</Tag> },
  { key: 'fulfillmentState', title: '履约', dataIndex: 'fulfillmentState', width: 100, render: (value: string) => <Tag color={stateColor(value)}>{fulfillmentLabels[value as keyof typeof fulfillmentLabels]}</Tag> },
  { key: 'createdAt', title: '创建时间', dataIndex: 'createdAt', width: 180, render: dateTime },
]

export function OrdersPage({ session }: { session: Session }) {
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const parsed = readOrderQuery(params)
  const query = parsed ?? initialOrderQuery
  const request = toOrderRequest(query)
  const client = useQueryClient()
  const feedback = useOperationFeedback()
  const { modal } = App.useApp()
  const confirmOpen = useRef(false)
  const [detailId, setDetailId] = useState<string | null>(null)
  const key = ['account', session.user.id, 'rental-orders'] as const
  const list = useQuery({
    queryKey: [...key, 'list', request.success ? request.data : null],
    enabled: parsed !== null && request.success,
    queryFn: ({ signal }) => {
      if (!request.success) throw new Error('Invalid order query')
      return api.listRentalOrders(request.data, signal)
    },
  })
  const detail = useQuery({
    queryKey: [...key, 'detail', detailId],
    enabled: detailId !== null,
    queryFn: ({ signal }) => {
      if (!detailId) throw new Error('Missing order ID')
      return api.getRentalOrder(detailId, signal)
    },
  })
  const reconcile = useMutation({
    mutationFn: ({ id, close }: { id: string; close: boolean }) => api.reconcileNativeOrder(id, close, session.csrfToken),
    onSuccess: async (row, variables) => { feedback.success(row.paymentState === 'paid' ? '已核查：确认收款，请查看履约状态' : row.orderState === 'closed' ? '已核查：订单关闭' : variables.close ? '关单结果尚未确认，请勿重复付款' : '渠道核查完成，请查看订单状态'); await client.invalidateQueries({ queryKey: key }) },
    onError: feedback.failure,
  })
  const close = useMutation({
    mutationFn: (id: string) => api.closeRentalOrder(id, session.csrfToken),
    onSuccess: async () => { feedback.success('订单已关闭'); await client.invalidateQueries({ queryKey: key }) },
    onError: feedback.failure,
  })
  const admin = session.user.role === 'admin'
  function closeOrder(row: RentalOrder) {
    if (!admin || confirmOpen.current || close.isPending || row.payment?.channel === 'wechat_native') return
    confirmOpen.current = true
    modal.confirm({
      title: '关闭未支付订单？',
      content: `${row.deviceAssetCode} · ${row.planName}。关闭后不可继续支付；已收款订单不可关闭。`,
      okText: '关闭订单', cancelText: '取消', okButtonProps: { danger: true },
      onOk: () => close.mutateAsync(row.orderId),
      afterClose: () => { confirmOpen.current = false },
    })
  }
  if (list.isError && isSessionExpired(list.error)) return null
  if (list.error instanceof ApiError && list.error.code === 'forbidden') return <RequestPageError error={list.error} onBack={() => navigate('/')} />
  return <div className="page">
    <PageHeader title="租赁订单" description="订单、支付与履约状态独立记录；后台不提供手工伪造收款。" />
    {!parsed ? <RequestPageError title="筛选条件无效" error={new ApiError(400, 'invalid_input')} onRetry={() => setParams({}, { replace: true })} /> :
      <DataPanel<RentalOrder, OrderFilters, never> id="rental-orders" label="租赁订单" rowKey={row => row.orderId}
        query={query} initialFilters={initialOrderFilters} filters={filters}
        onQueryChange={next => { const search = orderSearchParams(next); if (!search) return false; setParams(search, { replace: true }) }}
        columns={columns}
        data={{ rows: list.data?.rows ?? [], total: list.data?.total ?? 0, loading: list.isFetching, error: list.isError && shouldPresentError(list.error) ? new Error(errorMessage(list.error)) : undefined }}
        errorTitle={requestFailureTitle(list.error)} onRefresh={() => void list.refetch()}
        pageSizeOptions={[10, 20, 50, 100]}
        renderCard={row => <Space orientation="vertical" size={4}><Space><Typography.Text strong>{row.deviceAssetCode}</Typography.Text><Tag color={stateColor(row.orderState)}>{orderLabels[row.orderState]}</Tag><Tag color={stateColor(row.paymentState)}>{paymentLabels[row.paymentState]}</Tag></Space><Typography.Text type="secondary">{row.planName} · {yuan(row.amountCents)}</Typography.Text><Typography.Text type="secondary">{dateTime(row.createdAt)}</Typography.Text></Space>}
        rowActions={row => [
          { key: 'detail', label: '详情', onClick: () => setDetailId(row.orderId) },
          ...(admin && row.orderState === 'open' && row.paymentState === 'pending' && row.payment?.channel !== 'wechat_native' ? [{ key: 'close', label: '关闭', danger: true, disabled: close.isPending, onClick: () => closeOrder(row) }] : []),
        ]} />}
    <Modal title="租赁订单详情" open={detailId !== null} onCancel={() => setDetailId(null)} width={760} footer={<Space>
      {admin && detail.data?.payment?.channel === 'wechat_native' && detail.data.payment.state === 'pending' && <Button loading={reconcile.isPending} onClick={() => reconcile.mutate({ id: detail.data!.orderId, close: false })}>微信查单</Button>}
      {admin && detail.data?.payment?.channel === 'wechat_native' && detail.data.payment.state === 'pending' && <Button danger disabled={reconcile.isPending} onClick={() => { const id = detail.data!.orderId; modal.confirm({ title: '请求微信关单？', content: '仅在渠道确认后关闭订单，已付款订单不会被强制关闭。', onOk: () => reconcile.mutateAsync({ id, close: true }) }) }}>请求微信关单</Button>}
      {admin && detail.data && detail.data.orderState === 'open' && detail.data.paymentState === 'pending' && detail.data.payment?.channel !== 'wechat_native' && <Button danger onClick={() => closeOrder(detail.data)}>关闭订单</Button>}
      {detail.data && <Button onClick={() => { setDetailId(null); navigate('/system/audit?resourceId=' + encodeURIComponent(detail.data.orderId)) }}>查看操作日志</Button>}
      <Button onClick={() => setDetailId(null)}>关闭</Button>
    </Space>}>
      {detail.isFetching ? <Spin /> : detail.isError ? <RequestAlert error={detail.error} onRetry={() => void detail.refetch()} /> : detail.data && <Space orientation="vertical" size={16} style={{ width: '100%' }}>
        <Descriptions column={2} size="small" items={[
          { key: 'id', label: '订单号', children: <Typography.Text copyable style={{ overflowWrap: 'anywhere' }}>{detail.data.orderId}</Typography.Text>, span: 2 },
          { key: 'device', label: '设备', children: detail.data.deviceAssetCode + ' · ' + detail.data.deviceDisplayName },
          { key: 'deviceId', label: '设备 ID', children: <Typography.Text copyable>{detail.data.deviceId}</Typography.Text> },
          { key: 'plan', label: '套餐', children: detail.data.planName + ' · 第 ' + detail.data.planVersion + ' 版' },
          { key: 'amount', label: '金额', children: yuan(detail.data.amountCents) + ' · ' + detail.data.currency },
          { key: 'term', label: '租期', children: detail.data.termMonths + ' 个月' },
          { key: 'order', label: '订单状态', children: <Tag>{orderLabels[detail.data.orderState]}</Tag> },
          { key: 'payment', label: '支付状态', children: <Tag color={stateColor(detail.data.paymentState)}>{paymentLabels[detail.data.paymentState]}</Tag> },
          { key: 'fulfillment', label: '履约状态', children: <Tag color={stateColor(detail.data.fulfillmentState)}>{fulfillmentLabels[detail.data.fulfillmentState]}</Tag> },
          { key: 'expires', label: '支付截止', children: dateTime(detail.data.expiresAt) },
          { key: 'created', label: '创建时间', children: dateTime(detail.data.createdAt) },
        ]} />
        <Descriptions title="支付" column={2} size="small" items={detail.data.payment ? [
          { key: 'intent', label: '支付意图', children: <Typography.Text copyable>{detail.data.payment.intentId}</Typography.Text> },
          { key: 'channel', label: '渠道', children: channelLabel(detail.data) },
          { key: 'state', label: '支付事实', children: detail.data.payment.state },
          ...(detail.data.payment.channel === 'wechat_native' ? [{ key: 'provider', label: '微信渠道状态', children: providerLabels[detail.data.payment.providerState] }] : []),
          { key: 'expires', label: '支付期限', children: dateTime(detail.data.payment.expiresAt) },
          { key: 'succeeded', label: '确认时间', children: detail.data.payment.succeededAt === null ? '—' : dateTime(detail.data.payment.succeededAt) },
        ] : [{ key: 'none', label: '支付', children: '无支付意图' }]} />
        <Descriptions title="租约" column={2} size="small" items={detail.data.lease ? [
          { key: 'lease', label: '租约号', children: <Typography.Text copyable>{detail.data.lease.leaseId}</Typography.Text> },
          { key: 'policy', label: '租期策略', children: detail.data.lease.termPolicy === 'fixed_30_day_month' ? '固定 30 天/月' : '固定 30 天/月（测试）' },
          { key: 'start', label: '开始', children: dateTime(detail.data.lease.startsAt) },
          { key: 'end', label: '结束', children: dateTime(detail.data.lease.endsAt) },
        ] : [{ key: 'none', label: '租约', children: detail.data.paymentState === 'paid' && detail.data.fulfillmentState === 'failed' ? '已收款但未生成租约，需人工处置，不得要求再次付款。' : '尚未履约' }]} />
      </Space>}
    </Modal>
  </div>
}
