import { DrillDeskButton } from './DrillDeskButton'
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button, Descriptions, Modal, Space, Tag, Typography } from 'antd'
import { useNavigate, useSearchParams } from 'react-router'
import type { Session, SosRecord } from '@starter/contracts'
import { PageHeader } from '../../components/PageHeader'
import { api, ApiError, errorMessage, isSessionExpired } from '../../shared/api'
import { DataPanel, type PanelColumn, type PanelFilter } from '../../shared/components/DataPanel'
import { RequestAlert, RequestPageError, requestFailureTitle, shouldPresentError, useOperationFeedback, useSubmitGuard } from '../../shared/feedback'
import { readSosQuery, sosSearchParams, type SosFilters } from './sos-query'

const sources = { screen: '屏幕', button: '按键', voice: '语音' }
const states = { pending: '待处理', handled: '后台已处理' }
const date = (time: number) => new Date(time).toLocaleString('zh-CN', { hour12: false })
const filters: PanelFilter<SosFilters>[] = [
  { key: 'search', label: '设备 / 求助', kind: 'text', placeholder: '设备名称、编号、事件号或回执号', width: 248 },
  { key: 'status', label: '处理状态', kind: 'status', width: 128, options: Object.entries(states).map(([value, label]) => ({ value, label })) },
  { key: 'source', label: '求助来源', kind: 'select', width: 102, options: Object.entries(sources).map(([value, label]) => ({ value, label })) },
  { key: 'dates', label: '接收日期（本地时区）', kind: 'dateRange', advanced: true },
]

function Status({ value }: { value: SosRecord['status'] }) {
  return <Tag color={value === 'pending' ? 'warning' : 'default'}>{states[value]}</Tag>
}

const columns: PanelColumn<SosRecord, never>[] = [
  { key: 'asset', title: '设备编号', dataIndex: 'assetCode', width: 150, ellipsis: true, hideable: false },
  { key: 'name', title: '设备名称', dataIndex: 'displayName', width: 160, ellipsis: true },
  { key: 'status', title: '处理状态', width: 116, hideable: false, render: (_, row) => <Status value={row.status} /> },
  { key: 'received', title: '接收时间', dataIndex: 'receivedAt', width: 178, render: date },
  { key: 'source', title: '来源', width: 72, render: (_, row) => sources[row.source] },
  { key: 'receipt', title: '回执号', width: 136, render: (_, row) =>
    <Typography.Text copyable={{ text: row.receiptId }}>{row.receiptId.slice(0, 8)}…</Typography.Text> },
  { key: 'handler', title: '处理人', width: 120, ellipsis: true, render: (_, row) => row.handledBy ?? '—' },
  { key: 'handled', title: '处理时间', width: 178, render: (_, row) => row.handledAt ? date(row.handledAt) : '—' },
]

type Dialog = { row: SosRecord; mode: 'detail' | 'handle' }

export function SosPage({ session }: { session: Session }) {
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const parsed = readSosQuery(params)
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const client = useQueryClient()
  const feedback = useOperationFeedback()
  const guard = useSubmitGuard()
  const key = ['account', session.user.id, 'sos'] as const
  const list = useQuery({
    queryKey: [...key, parsed?.request], enabled: parsed !== null,
    queryFn: ({ signal }) => {
      if (!parsed) throw new Error('Invalid SOS query')
      return api.listSosEvents(parsed.request, signal)
    },
  })
  const handle = useMutation({
    mutationFn: (receiptId: string) => api.handleSosEvent(receiptId, session.csrfToken),
    onSuccess: async result => {
      await client.invalidateQueries({ queryKey: key })
      setDialog(null)
      feedback.success('后台已处理，处理人 ' + result.handledBy)
    },
  })
  const row = dialog?.row
  const confirming = dialog?.mode === 'handle' && session.user.role === 'admin' && row?.status === 'pending'
  const close = () => {
    if (guard.pending) return
    setDialog(null)
    handle.reset()
  }
  if (list.isError && isSessionExpired(list.error)) return null
  if (list.error instanceof ApiError && list.error.code === 'forbidden') return <RequestPageError error={list.error} onBack={() => navigate('/')} />
  return <div className="page">
    <PageHeader title="SOS 求助" extra={session.user.role === 'admin' && list.data?.drillDesk ? <DrillDeskButton session={session} /> : null} description="回执表示系统已接收。后台处理不代表已通知联系人或救援已到达。时间按本地时区显示。" />
    {!parsed ? <RequestPageError error={new ApiError(400, 'invalid_input')} title="筛选条件无效" onRetry={() => setParams({}, { replace: true })} /> :
      <DataPanel<SosRecord, SosFilters, never> id="xiaonuan-sos" label="求助记录" rowKey={record => record.receiptId}
        query={parsed.query} initialFilters={{}} filters={filters} columns={columns}
        onQueryChange={next => {
          const search = sosSearchParams(next)
          if (!search) return false
          setParams(search, { replace: true })
        }}
        data={{ rows: list.data?.rows ?? [], total: list.data?.total ?? 0, loading: list.isFetching,
          error: list.isError && shouldPresentError(list.error) ? new Error(errorMessage(list.error)) : undefined }}
        errorTitle={requestFailureTitle(list.error)} onRefresh={() => void list.refetch()} pageSizeOptions={[10, 20, 50, 100]}
        renderCard={record => <Space orientation="vertical" size={4}>
          <Space wrap><Typography.Text strong>{record.assetCode}</Typography.Text><Status value={record.status} /></Space>
          <Typography.Text>{record.displayName}</Typography.Text>
          <Typography.Text type="secondary">{sources[record.source]} · {date(record.receivedAt)}</Typography.Text>
        </Space>}
        rowActions={record => [
          { key: 'detail', label: '详情', onClick: () => setDialog({ row: record, mode: 'detail' }) },
          ...(session.user.role === 'admin' && record.status === 'pending'
            ? [{ key: 'handle', label: '标记已处理', onClick: () => setDialog({ row: record, mode: 'handle' }) }] : []),
        ]} />}
    <Modal open={!!row} title={confirming ? '标记后台已处理' : '求助详情'} onCancel={close}
      footer={confirming ? undefined : <Button onClick={close}>关闭</Button>}
      cancelText="取消" okText="确认标记" confirmLoading={guard.pending} cancelButtonProps={{ disabled: guard.pending }}
      onOk={() => {
        if (confirming) void guard.run(() => handle.mutateAsync(row.receiptId).catch(() => undefined))
      }}>
      {row && <Descriptions column={1} size="small" items={[
        { key: 'device', label: '设备', children: row.displayName + ' · ' + row.assetCode },
        { key: 'deviceId', label: '设备 ID', children: <Typography.Text copyable>{row.deviceId}</Typography.Text> },
        { key: 'source', label: '求助来源', children: sources[row.source] },
        { key: 'time', label: '接收时间', children: date(row.receivedAt) },
        { key: 'event', label: '事件号', children: <Typography.Text copyable>{row.eventId}</Typography.Text> },
        { key: 'receipt', label: '回执号', children: <Typography.Text copyable>{row.receiptId}</Typography.Text> },
        { key: 'status', label: '处理状态', children: <Status value={row.status} /> },
        { key: 'handler', label: '处理人', children: row.handledBy ?? '—' },
        { key: 'handled', label: '处理时间', children: row.handledAt ? date(row.handledAt) : '—' },
      ]} />}
      {confirming && <Typography.Paragraph>请核对设备和回执号。确认后只登记后台处理人和时间，不会通知联系人或派出救援。</Typography.Paragraph>}
      <RequestAlert error={handle.error} />
    </Modal>
  </div>
}
