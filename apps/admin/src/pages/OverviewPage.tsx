import { Alert, Button, Card, Descriptions, Space } from 'antd'
import { useNavigate } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { roleLabels, type Session } from '@starter/contracts'
import { api } from '../shared/api'
import { PageHeader } from '../components/PageHeader'
import { RequestAlert } from '../shared/feedback'
export function OverviewPage({ session }: { session: Session }) {
  const navigate = useNavigate()
  const health = useQuery({ queryKey: ['account', session.user.id, 'health'], queryFn: ({ signal }) => api.health(signal) })
  return <div className="page"><PageHeader title="工作台" description="当前工作身份与服务状态" /><div className="page-stack"><Space orientation="vertical" size="large" style={{ display: 'flex' }}>
    <Card title="当前账户"><Descriptions column={1} items={[{ key: 'username', label: '账户', children: session.user.username }, { key: 'role', label: '角色', children: roleLabels[session.user.role] }]} /></Card>
    <Card title="服务状态" loading={health.isPending} extra={<Button onClick={() => void health.refetch()}>刷新</Button>}>
      {health.isError ? <RequestAlert error={health.error} /> : health.data && <Alert type="success" title="API 和数据库正常" showIcon />}
    </Card>
    <Card title="开始工作"><Button type="primary" onClick={() => navigate('/devices')}>进入设备管理</Button></Card>
  </Space></div></div>
}
