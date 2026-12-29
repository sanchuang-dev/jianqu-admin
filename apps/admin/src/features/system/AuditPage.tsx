import { useState } from 'react'
import { Button, Descriptions, Modal, Space, Tag, Typography } from 'antd'
import { useQuery } from '@tanstack/react-query'
import { useNavigate, useSearchParams } from 'react-router'
import { voiceGrantLabels, auditActionLabels, auditOutcomeLabels, roleLabels, terminalTypeLabels, errorLabel, type AuditEvent, type Session } from '@starter/contracts'
import { PageHeader } from '../../components/PageHeader'
import { PageInfoAlert } from '../../components/PageInfoHelp'
import { DataPanel, type PanelColumn, type PanelFilter } from '../../shared/components/DataPanel'
import { api, ApiError, errorMessage, isSessionExpired } from '../../shared/api'
import { RequestPageError, requestFailureTitle, shouldPresentError } from '../../shared/feedback'
import { auditSearchParams, initialAuditFilters, initialAuditQuery, readAuditQuery, toAuditRequest, type AuditFilters } from './audit-query'

const filters: PanelFilter<AuditFilters>[] = [
  { key: 'actorUsername', label: '操作人', kind: 'text', placeholder: '完整账号', width: 148 },
  { key: 'action', label: '动作', kind: 'select', width: 148, options: Object.entries(auditActionLabels).map(([value, label]) => ({ value, label })) },
  { key: 'outcome', label: '结果', kind: 'status', width: 100, options: Object.entries(auditOutcomeLabels).map(([value, label]) => ({ value, label })) },
  { key: 'dates', label: '操作日期（本地时区）', kind: 'dateRange', advanced: true },
  { key: 'resourceId', label: '资源 ID', kind: 'text', placeholder: '完整 UUID', advanced: true },
  { key: 'requestId', label: '请求编号', kind: 'text', placeholder: '完整 UUID', advanced: true },
]
const resourceLabels = { account: '账户', record: '记录', device: '设备', rental_plan: '租赁套餐', rental_order: '租赁订单', lease: '设备租约', payment_channel: '支付渠道', app: '应用档案', sos: '求助事件', voice_settings: '语音服务', compute_node: '计算节点' } as const
const outcomeColors = { success: 'success', denied: 'warning', failed: 'error' } as const
const date = (value: number) => new Date(value).toLocaleString('zh-CN', { hour12: false })
function Outcome({ value }: { value: AuditEvent['outcome'] }) {
  return <Tag color={outcomeColors[value]}>{auditOutcomeLabels[value]}</Tag>
}
function summary(row: AuditEvent) {
  const { kind, reachable, revision } = row.details
  if (row.details.voiceAction) {
    const end = row.details.voiceExpiresAt
    return voiceGrantLabels[row.details.voiceAction] + (end ? ' · 至 ' + date(end) : '')
  }
  if (row.action === 'voice.probe' && kind && reachable !== undefined) {
    return ({ chat: '对话模型', speech: '语音合成', transcription: '语音识别' }[kind]) + (reachable ? ' TLS 探测通过' : ' TLS 探测未通过')
  }
  if (row.resourceType === 'compute_node' && revision !== undefined) return '节点修订版本 ' + revision
  if (row.action === 'voice.settings_save' && revision !== undefined) return '服务配置版本 ' + revision
  return [
    row.details.terminalType === undefined ? null : '终端类型：' + (row.details.terminalType === null ? '未分类' : terminalTypeLabels[row.details.terminalType]),
    row.details.role === undefined ? null : '角色：' + roleLabels[row.details.role],
    row.details.enabled === undefined ? null : '状态：' + (row.details.enabled ? '启用' : '停用'),
  ].filter(Boolean).join('；') || '—'
}
const columns: PanelColumn<AuditEvent, never>[] = [
  { key: 'occurredAt', title: '操作时间', dataIndex: 'occurredAt', width: 178, render: date },
  { key: 'actorUsername', title: '操作人', width: 160, render: (_, row) => <Space orientation="vertical" size={0}><Typography.Text>{row.actorUsername ?? (row.actorRole ? '—' : '设备')}</Typography.Text><Typography.Text type="secondary">{row.actorRole ? roleLabels[row.actorRole] : '—'}</Typography.Text></Space> },
  { key: 'action', title: '动作', width: 140, hideable: false, render: (_, row) => auditActionLabels[row.action] },
  { key: 'resource', title: '资源', width: 180, render: (_, row) => <Space orientation="vertical" size={0}><Typography.Text>{resourceLabels[row.resourceType]}</Typography.Text><Typography.Text type="secondary" ellipsis={{ tooltip: row.resourceId }} style={{ maxWidth: 156 }}>{row.resourceId ?? '—'}</Typography.Text></Space> },
  { key: 'outcome', title: '结果', width: 88, hideable: false, render: (_, row) => <Outcome value={row.outcome} /> },
  { key: 'summary', title: '摘要', width: 180, ellipsis: true, render: (_, row) => row.errorCode ? errorLabel(row.errorCode) : summary(row) },
]

export function AuditPage({ session }: { session: Session }) {
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const parsed = readAuditQuery(params)
  const query = parsed ?? initialAuditQuery
  const input = toAuditRequest(query)
  const [detail, setDetail] = useState<AuditEvent | null>(null)
  const list = useQuery({
    queryKey: ['account', session.user.id, 'audit', input.success ? input.data : null],
    enabled: parsed !== null && input.success,
    queryFn: ({ signal }) => {
      if (!input.success) throw new Error('Invalid audit query')
      return api.listAuditEvents(input.data, signal)
    },
  })
  if (list.isError && isSessionExpired(list.error)) return null
  if (list.error instanceof ApiError && list.error.code === 'forbidden') return <RequestPageError error={list.error} onBack={() => navigate('/')} />
  return <div className="page">
    <PageHeader title="操作日志" description="追溯已接入审计的业务操作与执行结果（本地时区）" />
    <PageInfoAlert title="审计范围" description="计算节点接入、审批、暂停、恢复和撤销，设备登记、编辑、启停、签码、注册和撤销，求助事件人工处理、语音服务检测与保存，账户管理、记录增删改、个人资料与密码修改；不包含登录尝试、匿名请求或完整运行日志。摘要仅记录允许的目标状态，不是完整前后差异。" />
    {!parsed ? <RequestPageError error={new ApiError(400, 'invalid_input')} title="筛选条件无效" onRetry={() => setParams({}, { replace: true })} /> :
    <DataPanel<AuditEvent, AuditFilters, never> id="operation-audit" label="操作日志列表" rowKey={row => row.id}
      query={query} initialFilters={initialAuditFilters} filters={filters}
      onQueryChange={next => {
        const search = auditSearchParams(next)
        if (!search) return false
        setParams(search, { replace: true })
      }}
      columns={columns} data={{ rows: list.data?.rows ?? [], total: list.data?.total ?? 0, loading: list.isFetching, error: list.isError && shouldPresentError(list.error) ? new Error(errorMessage(list.error)) : undefined }}
      errorTitle={requestFailureTitle(list.error)} onRefresh={() => void list.refetch()} pageSizeOptions={[10, 20, 50, 100]}
      renderCard={row => <Space orientation="vertical" size={4}><Space><Typography.Text strong>{auditActionLabels[row.action]}</Typography.Text><Outcome value={row.outcome} /></Space><Typography.Text>{row.actorUsername ?? (row.actorRole ? '—' : '设备')} · {resourceLabels[row.resourceType]}</Typography.Text><Typography.Text type="secondary">{date(row.occurredAt)}</Typography.Text></Space>}
      rowActions={row => [{ key: 'detail', label: '详情', onClick: () => setDetail(row) }]} />}
    <Modal title="操作详情" open={detail !== null} onCancel={() => setDetail(null)} footer={<Button onClick={() => setDetail(null)}>关闭</Button>}>
      {detail && <Descriptions column={1} size="small" items={[
        { key: 'time', label: '操作时间', children: date(detail.occurredAt) },
        { key: 'actor', label: '操作人', children: detail.actorUsername ?? (detail.action === 'device.enroll' ? '设备' : '—') },
        { key: 'role', label: '当时角色', children: detail.actorRole ? roleLabels[detail.actorRole] : '—' },
        { key: 'action', label: '动作', children: auditActionLabels[detail.action] },
        { key: 'result', label: '结果', children: <Outcome value={detail.outcome} /> },
        { key: 'resource', label: '资源类型', children: resourceLabels[detail.resourceType] },
        { key: 'resourceId', label: '资源 ID', children: detail.resourceId ? <Typography.Text copyable>{detail.resourceId}</Typography.Text> : '—' },
        { key: 'requestId', label: '请求编号', children: <Typography.Text copyable>{detail.requestId}</Typography.Text> },
        { key: 'summary', label: '目标状态摘要', children: summary(detail) },
        ...(detail.errorCode ? [{ key: 'error', label: '错误', children: errorLabel(detail.errorCode) + '（' + detail.errorCode + '）' }] : []),
      ]} />}
    </Modal>
  </div>
}
