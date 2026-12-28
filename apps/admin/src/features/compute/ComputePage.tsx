import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Alert, App, Button, Descriptions, Modal, Space, Spin, Tabs, Tag, Typography } from 'antd'
import { useSearchParams } from 'react-router'
import type { ComputeAction, ComputeJob, ComputeNode, Session } from '@starter/contracts'
import { PageHeader } from '../../components/PageHeader'
import { api } from '../../shared/api'
import type { PanelAction } from '../../shared/components/DataPanel'
import { RequestPageError, useOperationFeedback } from '../../shared/feedback'
import { SnapshotList } from '../../shared/components/SnapshotList'
import { EnrollNode } from './EnrollNode'

const nodeStates = { pending: '待接入', approval: '待审批', active: '已批准', paused: '已暂停', revoked: '已撤销' }
const taskStates = new Map(Object.entries({ queued: '排队中', running: '执行中', succeeded: '已完成', failed: '失败', cancelled: '已取消' }))
const actionLabels = { approve: '批准', pause: '暂停', resume: '恢复', revoke: '撤销' }
const tabs = [{ key: 'nodes', label: '计算节点' }, { key: 'services', label: '服务绑定' }, { key: 'jobs', label: '近期任务' }]
const date = (ms: number | null) => ms === null ? '暂无心跳' : new Date(ms).toLocaleString('zh-CN', { hour12: false })
const bytes = (job: ComputeJob) => job.bytes === null ? '—' : job.bytes.toLocaleString('zh-CN') + ' B'
const state = (job: ComputeJob) => taskStates.get(job.state) ?? job.state

function NodeStatus({ node }: { node: ComputeNode }) {
  if (node.state === 'active') return node.ready ? <Tag color="success">已就绪</Tag> : <Tag color="warning">已批准 · 未就绪</Tag>
  return <Tag color={node.state === 'approval' ? 'processing' : 'default'}>{nodeStates[node.state]}</Tag>
}

function Identity({ node }: { node: ComputeNode }) {
  return <div style={{ overflowWrap: 'anywhere' }}>
    <Typography.Paragraph strong>{node.name}</Typography.Paragraph>
    <Descriptions size="small" column={1} items={[
      { key: 'id', label: '节点 ID', children: node.id },
      { key: 'fingerprint', label: '证书指纹', children: node.fingerprint ?? '尚未提交' },
      { key: 'revision', label: '修订版本', children: node.revision },
      { key: 'generation', label: '凭证代次', children: node.generation },
    ]} />
  </div>
}

type Command = { id: string; body: ComputeAction }

export function ComputePage({ session }: { session: Session }) {
  const [params, setParams] = useSearchParams()
  const tab = tabs.find(item => item.key === params.get('view'))?.key ?? 'nodes'
  const [enrolling, setEnrolling] = useState(false)
  const [detailId, setDetailId] = useState<string>()
  const { modal } = App.useApp()
  const confirmation = useRef<{ destroy: () => void } | null>(null)
  useEffect(() => () => confirmation.current?.destroy(), [])
  const feedback = useOperationFeedback()
  const client = useQueryClient()
  const queryKey = ['account', session.user.id, 'compute']
  const overview = useQuery({
    queryKey, queryFn: ({ signal }) => api.computeOverview(signal),
    refetchInterval: query => query.state.data?.enabled && !query.state.error ? 5000 : false,
  })
  const refresh = () => { void client.invalidateQueries({ queryKey }) }
  const change = useMutation({
    mutationFn: ({ id, body }: Command) => api.changeComputeNode(id, body, session.csrfToken),
    onSuccess: (_, { body }) => feedback.success('节点已' + actionLabels[body.action]),
    onError: feedback.failure,
    onSettled: refresh,
  })

  function actions(node: ComputeNode): PanelAction<ComputeNode>[] {
    const disabled = change.isPending
    const command = (action: ComputeAction['action']) => ({ id: node.id, body: { action, revision: node.revision } })
    const result: PanelAction<ComputeNode>[] = [{ key: 'detail', label: '诊断', onClick: () => setDetailId(node.id) }]
    if (node.state === 'approval') {
      result.push({
        key: 'approve', label: '审批', disabled: disabled || !node.fingerprint,
        onClick: () => {
          confirmation.current = modal.confirm({
            title: '请与工作机核对证书指纹', content: <Identity node={node} />,
            okText: '确认批准', cancelText: '取消', onOk: () => change.mutateAsync(command('approve')),
          })
        },
      })
    }
    if (node.state === 'active' || node.state === 'paused') {
      const action = node.state === 'active' ? 'pause' : 'resume'
      result.push({ key: action, label: actionLabels[action], disabled, onClick: () => change.mutate(command(action)) })
    }
    if (node.state !== 'revoked') result.push({
      key: 'revoke', label: '撤销', danger: true, disabled,
      onClick: () => {
        confirmation.current = modal.confirm({
          title: '确认撤销节点？', content: '撤销「' + node.name + '」后，原凭证将失效。再次使用需重新接入。',
          okText: '确认撤销', cancelText: '取消', okButtonProps: { danger: true },
          onOk: () => change.mutateAsync(command('revoke')),
        })
      },
    })
    return result
  }

  if (overview.isPending) return <div className="page-loading"><Spin /></div>
  if (overview.isError) return <RequestPageError error={overview.error} onRetry={() => void overview.refetch()} />
  const { enabled, nodes, jobs, runtime } = overview.data
  const detail = nodes.find(node => node.id === detailId)
  const bindings = nodes.flatMap(node => node.services.map(service => ({ node, service })))
  return <div className="page">
    <PageHeader title="计算资源" description={enabled
      ? '共 ' + nodes.length + ' 个节点，' + nodes.filter(n => n.state === 'active' && n.ready).length + ' 个就绪 · 每 5 秒刷新 · 本地时区'
      : '节点接入与任务查询'}
      subnav={enabled && <Tabs items={tabs} activeKey={tab} onChange={view => setParams({ view })} />} />
    {runtime && <Space wrap style={{ marginBottom: 12 }}>
      <Tag color={runtime.queueReady ? 'success' : 'warning'}>{runtime.queueReady ? '异步队列在线' : '异步队列断开'}</Tag>
      <Typography.Text type="secondary">控制端证书有效至 {date(runtime.certificateUntil)}</Typography.Text>
    </Space>}
    {!enabled ? <Alert showIcon type="info" title="当前环境未启用计算资源"
      action={<Button onClick={refresh}>刷新</Button>} /> :
    tab === 'jobs' ? <SnapshotList<ComputeJob> key="jobs" id="compute-jobs" label="近期任务" rows={jobs}
      rowKey={job => job.jobId} searchText={job => job.jobId + ' ' + job.state + ' ' + state(job)} refresh={refresh}
      columns={[
        { key: 'jobId', title: '任务 ID', dataIndex: 'jobId', hideable: false },
        { key: 'state', title: '状态', render: (_, job) => state(job) },
        { key: 'attempt', title: '尝试次数', dataIndex: 'attempt' },
        { key: 'bytes', title: '结果大小', render: (_, job) => bytes(job) },
        { key: 'created', title: '创建时间', render: (_, job) => date(job.createdAt) },
      ]}
      summary={job => <div style={{ overflowWrap: 'anywhere' }}>
        <strong>{state(job)}</strong> · 尝试 {job.attempt} 次 · {bytes(job)}
        <div>{job.jobId}</div>{date(job.createdAt)}
      </div>} /> :
    tab === 'services' ? <SnapshotList key="services" id="compute-services" label="服务绑定" rows={bindings}
      rowKey={({ node, service }) => node.id + '/' + service} searchText={({ node, service }) => service + ' ' + node.name}
      refresh={refresh}
      columns={[
        { key: 'service', title: '服务 ID', dataIndex: 'service', hideable: false },
        { key: 'node', title: '绑定节点', render: (_, row) => row.node.name },
        { key: 'status', title: '节点状态', render: (_, row) => <NodeStatus node={row.node} /> },
      ]}
      summary={({ node, service }) => <div style={{ overflowWrap: 'anywhere' }}>
        <strong>{service}</strong><div>{node.name} <NodeStatus node={node} /></div>
      </div>} /> :
    <SnapshotList<ComputeNode> key="nodes" id="compute-nodes" label="计算节点" rows={nodes} rowKey={node => node.id}
      refresh={refresh} actions={actions} searchText={node => [node.name, node.id, ...node.services].join(' ')}
      extra={<Button type="primary" onClick={() => setEnrolling(true)}>接入节点</Button>}
      columns={[
        { key: 'name', title: '节点名称', dataIndex: 'name', hideable: false, width: 190, ellipsis: true },
        { key: 'state', title: '节点状态', hideable: false, render: (_, node) => <NodeStatus node={node} /> },
        { key: 'services', title: '绑定服务数', render: (_, node) => node.services.length },
        { key: 'port', title: '隧道端口', dataIndex: 'port' },
        { key: 'heartbeat', title: '最近心跳', render: (_, node) => date(node.lastSeenAt) },
      ]}
      summary={node => <div style={{ overflowWrap: 'anywhere' }}>
        <strong>{node.name}</strong><div><NodeStatus node={node} />{node.services.length} 个服务</div>
        <Typography.Text type="secondary">{date(node.lastSeenAt)}</Typography.Text>
      </div>} />}
    {enabled && enrolling && <EnrollNode csrf={session.csrfToken} close={() => setEnrolling(false)} refresh={refresh} />}
    {enabled && detail && <Modal open title="节点诊断" onCancel={() => setDetailId(undefined)} footer={null}>
      <Space orientation="vertical" style={{ width: '100%', overflowWrap: 'anywhere' }}>
        <Identity node={detail} />
        <NodeStatus node={detail} />
        {detail.certificateUntil && <div>节点证书有效至 {date(detail.certificateUntil)}</div>}
        <div>隧道端口 {detail.port} · 最近心跳（本地时区） {date(detail.lastSeenAt)}</div>
        <div>绑定服务 {detail.services.join('、') || '无'}</div>
      </Space>
    </Modal>}
  </div>
}
