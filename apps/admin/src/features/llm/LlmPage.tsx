import { useState } from 'react'
import { Alert, Button, Spin, Tag, Typography } from 'antd'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router'
import type { LlmEntry, Session } from '@starter/contracts'
import { PageHeader } from '../../components/PageHeader'
import { api } from '../../shared/api'
import { SnapshotList } from '../../shared/components/SnapshotList'
import { RequestPageError, useDangerConfirm, useOperationFeedback } from '../../shared/feedback'
import { NewModel, Trial } from './LlmDialogs'

function status(model: LlmEntry) {
  if (model.inUse) return <Tag color="success">使用中</Tag>
  if (model.verifiedAt) return <Tag color="processing">可选用</Tag>
  return <Tag>待试聊</Tag>
}

export function LlmPage({ session }: { session: Session }) {
  const [dialog, setDialog] = useState<LlmEntry | 'new' | null>(null)
  const feedback = useOperationFeedback()
  const confirm = useDangerConfirm()
  const client = useQueryClient()
  const queryKey = ['account', session.user.id, 'llms']
  const list = useQuery({ queryKey, queryFn: ({ signal }) => api.listLlms(signal), gcTime: 0, retry: false })
  const refresh = () => {
    void client.invalidateQueries({ queryKey })
    void client.invalidateQueries({ queryKey: ['account', session.user.id, 'voice-settings'] })
  }
  const close = () => setDialog(null)
  if (list.isPending) return <div className="page-loading"><Spin /></div>
  if (list.isError) return <RequestPageError error={list.error} onRetry={refresh} />
  const { enabled, models } = list.data
  return <div className="page">
    <PageHeader title="大模型管理" description="管理 OpenAI 兼容接口。试聊通过后，在语音服务里为不同终端选择模型。"
      extra={<Link to="/xiaonuan/settings">前往语音服务</Link>} />
    {!enabled ? <Alert showIcon type="info" title="当前环境尚未配置模型密钥保护"
      description="请由部署管理员配置独立密钥后启用。已有对话服务不受影响。" /> :
      <SnapshotList<LlmEntry> id="llm-models" label="对话模型" rows={models} rowKey={row => row.id}
        searchText={row => [row.label, row.model, row.baseUrl].join(' ')} refresh={refresh}
        extra={<Button type="primary" disabled={models.length >= 32} onClick={() => setDialog('new')}>新增模型</Button>}
        columns={[
          { key: 'label', title: '显示名称', dataIndex: 'label', hideable: false, width: 190, ellipsis: true },
          { key: 'status', title: '状态', width: 108, render: (_, row) => status(row) },
          { key: 'model', title: '模型 ID', dataIndex: 'model', ellipsis: true },
          { key: 'base', title: 'Base URL', dataIndex: 'baseUrl', ellipsis: true },
          { key: 'time', title: '最近试聊通过', width: 186, render: (_, row) =>
            row.verifiedAt ? new Date(row.verifiedAt).toLocaleString('zh-CN', { hour12: false }) : '尚未通过' },
        ]}
        summary={row => <div style={{ overflowWrap: 'anywhere' }}>
          <strong>{row.label}</strong> {status(row)}<div>{row.model}</div>
          <Typography.Text type="secondary">{row.baseUrl}</Typography.Text>
        </div>}
        actions={row => [
          { key: 'trial', label: '试聊', onClick: () => setDialog(row) },
          { key: 'delete', label: '删除', danger: true, disabled: row.inUse,
            onClick: () => confirm('删除对话模型？', '将删除「' + row.label + '」及加密密钥，历史用量保留。', async () => {
              try { await api.deleteLlm(row.id, session.csrfToken); feedback.success('模型已删除') }
              catch (error) { feedback.failure(error); throw error }
              finally { refresh() }
            }) },
        ]} />}
    {dialog === 'new' && <NewModel csrf={session.csrfToken} close={close}
      saved={() => { refresh(); feedback.success('已保存，请先试聊验证') }} />}
    {dialog && dialog !== 'new' && <Trial csrf={session.csrfToken} entry={dialog} close={close} saved={refresh} />}
  </div>
}
