import { Typography } from 'antd'
import { useQuery } from '@tanstack/react-query'
import { useSearchParams } from 'react-router'
import type { Session, VoiceUsageRow } from '@starter/contracts'
import { DataPanel, type PanelColumn, type PanelFilter } from '../../shared/components/DataPanel'
import { PageHeader } from '../../components/PageHeader'
import { api, ApiError, errorMessage, isSessionExpired } from '../../shared/api'
import { RequestPageError, requestFailureTitle, shouldPresentError } from '../../shared/feedback'
import { readUsageQuery, usageParams, type UsageFilters } from './usage-query'

const filters: PanelFilter<UsageFilters>[] = [
  { key: 'search', label: '设备', kind: 'text', placeholder: '设备编号或名称' },
  { key: 'dates', label: '发起日期（本地时区）', kind: 'dateRange' },
]

function failureRate(row: VoiceUsageRow) {
  const finished = row.completed + row.failed
  return finished ? (row.failed * 100 / finished).toFixed(1) + '%' : '—'
}

function duration(pcmBytes: number) {
  return (pcmBytes / (44100 * 2)).toFixed(2) + ' 秒'
}

function Recognition({ row, card = false }: { row: VoiceUsageRow; card?: boolean }) {
  if (!row.sttCalls) return <Typography.Text type="secondary">{card ? '识别时长未采集' : '未采集'}</Typography.Text>
  const seconds = row.sttBytes / 32_000
  const time = seconds < 0.01 ? '不足 0.01 秒' : seconds.toFixed(2) + ' 秒'
  return <div>
    <div>{card && '识别输入 '}{time}</div>
    <Typography.Text type="secondary">{card && '识别'}调用 {row.sttCalls}，失败 {row.sttFailed}，取消 {row.sttCancelled}</Typography.Text>
  </div>
}

const date = (ms: number) => new Date(ms).toLocaleString('zh-CN', { hour12: false })

function tokens(row: VoiceUsageRow) {
  if (!row.tokens) return '未上报'
  return <div>{row.tokens.input.toLocaleString()} / {row.tokens.output.toLocaleString()}
    <div><Typography.Text type="secondary">已上报 {row.tokens.reportedTurns} / {row.turns} 轮</Typography.Text></div>
  </div>
}

const columns: PanelColumn<VoiceUsageRow, never>[] = [
  { key: 'device', title: '设备', width: 196, hideable: false, render: (_, row) =>
    <div>{row.displayName}<div><Typography.Text type="secondary" copyable>{row.assetCode}</Typography.Text></div></div> },
  { key: 'recognition', title: '识别输入', width: 208, render: (_, row) => <Recognition row={row} /> },
  { key: 'turns', title: '对话轮数', dataIndex: 'turns', width: 104 },
  { key: 'tokens', title: '输入 / 输出 Token', width: 172, render: (_, row) => tokens(row) },
  { key: 'completed', title: '完成', dataIndex: 'completed', width: 78 },
  { key: 'failed', title: '失败', dataIndex: 'failed', width: 78 },
  { key: 'cancelled', title: '取消', dataIndex: 'cancelled', width: 78 },
  { key: 'failure', title: '失败率', width: 90, render: (_, row) => failureRate(row) },
  { key: 'calls', title: '合成成功 / 调用', width: 144, render: (_, row) => row.ttsCompleted + ' / ' + row.ttsCalls },
  { key: 'chars', title: '请求字符', dataIndex: 'ttsChars', width: 106 },
  { key: 'audio', title: '生成时长', dataIndex: 'pcmBytes', width: 124, render: duration },
  { key: 'last', title: '最近发起', dataIndex: 'lastAt', width: 186, render: date },
]

const emptyFilters: UsageFilters = {}

export function VoiceUsagePage({ session }: { session: Session }) {
  const [params, setParams] = useSearchParams()
  const parsed = readUsageQuery(params)
  const list = useQuery({
    queryKey: ['account', session.user.id, 'voice-usage', parsed?.request],
    enabled: !!parsed,
    queryFn: ({ signal }) => {
      if (!parsed) throw new Error('Invalid usage query')
      return api.listVoiceUsage(parsed.request, signal)
    },
  })
  if (list.isError && isSessionExpired(list.error)) return null
  return <div className="page">
    <PageHeader title="语音用量" description="识别输入包含受理后失败或取消的音频。对话失败率按完成和失败的轮数计算，取消单列。用量写入可能延迟或遗漏。" />
    {!parsed ? <RequestPageError title="筛选条件无效" error={new ApiError(400, 'invalid_input')} onRetry={() => setParams({}, { replace: true })} /> :
      <DataPanel<VoiceUsageRow, UsageFilters, never> id="voice-usage" label="语音用量" rowKey={row => row.deviceId}
        query={parsed.query} initialFilters={emptyFilters} filters={filters} columns={columns}
        onQueryChange={next => {
          const search = usageParams(next)
          if (!search) return false
          setParams(search, { replace: true })
        }}
        data={{ rows: list.data?.rows ?? [], total: list.data?.total ?? 0, loading: list.isFetching,
          error: list.isError && shouldPresentError(list.error) ? new Error(errorMessage(list.error)) : undefined }}
        errorTitle={requestFailureTitle(list.error)} onRefresh={() => void list.refetch()}
        pageSizeOptions={[10, 20, 50, 100]}
        renderCard={row => <div>
          <Typography.Text strong>{row.displayName}</Typography.Text>
          <div>{row.assetCode}</div>
          <Recognition row={row} card />
          <div>对话 {row.turns} 轮，完成 {row.completed}，失败 {row.failed}，取消 {row.cancelled}</div>
          <div>输入 / 输出 Token {tokens(row)}</div>
          <div>失败率 {failureRate(row)}，合成成功 {row.ttsCompleted} / {row.ttsCalls}</div>
          <div>请求 {row.ttsChars} 字符，生成 {duration(row.pcmBytes)}</div>
          <Typography.Text type="secondary">最近发起 {date(row.lastAt)}</Typography.Text>
        </div>} />}
  </div>
}
