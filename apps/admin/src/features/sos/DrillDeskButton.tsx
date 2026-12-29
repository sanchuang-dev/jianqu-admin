import { useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Alert, Button, Descriptions, Divider, Drawer, Flex, Form, Modal, Popconfirm, Select, Space, Tag, Typography } from 'antd'
import { drillElders, type DrillAction, type DrillBinding, type DrillRow, type Session } from '@starter/contracts'
import { api } from '../../shared/api'
import { RequestAlert } from '../../shared/feedback'

const stamp = (t: number) => new Date(t).toLocaleString('zh-CN', { hour12: false })
const stages = { received: '等待接警', accepted: '已接警', closed: '已办结' }
const actions = { accept: '确认接警', confirmed: '演练完成', cancelled: '演练取消' }

function Position({ row }: { row: DrillRow }) {
  const p = row.position
  if (row.closedAt) return <>已办结，位置已清除</>
  if (!p) return <>无可用位置</>
  const stale = Date.now() - p.sampledAt > 60000
  return <Space orientation="vertical" size={2}>
    <strong>{p.source === 'phone' ? '手机位置 · 仅供参考' : '模拟坐标'}</strong>
    <span>纬度 {p.latitude.toFixed(5)}　经度 {p.longitude.toFixed(5)}</span>
    <span>精度约 {Math.ceil(p.accuracyM)} 米 · {stamp(p.sampledAt)}</span>
    {stale && <Tag color="warning">超过 1 分钟，位置可能已变化</Tag>}
  </Space>
}

function Desk({ session }: { session: Session }) {
  const [access, setAccess] = useState<string>()
  const desk = useQuery({ queryKey: ['account', session.user.id, 'drill-desk'], retry: false,
    queryFn: ({ signal }) => api.drillDesk(signal), refetchInterval: 3000, gcTime: 0 })
  const data = desk.data
  const mutation = useMutation({
    mutationFn: async (task: { bind: DrillBinding } | { revoke: string } | { id: string, action: DrillAction }) => {
      if ('bind' in task) {
        const result = await api.bindDrill(task.bind, session.csrfToken)
        setAccess(result.code)
      } else if ('revoke' in task) {
        await api.revokeDrill(task.revoke, session.csrfToken)
        setAccess(undefined)
      } else {
        await api.handleDrill(task.id, task.action, session.csrfToken)
      }
    },
    onSuccess: async () => { await desk.refetch() },
  })
  if (desk.error) return <RequestAlert error={desk.error} />
  if (!data) return <Typography.Text>正在读取演练席位…</Typography.Text>
  const pending = mutation.isPending
  const openCount = data.rows.filter(row => !row.closedAt).length
  const action = (row: DrillRow, name: DrillAction) =>
    <Popconfirm title={actions[name] + ' · ' + row.receiptId.slice(0, 8)}
      description={name === 'accept' ? '由当前账号接手本次演练。' : '确认结果后清除位置，并将结果返回手机。'}
      onConfirm={() => mutation.mutateAsync({ id: row.receiptId, action: name })}
      okButtonProps={{ loading: pending }}>
      <Button disabled={pending} type={name === 'cancelled' ? 'default' : 'primary'}>{actions[name]}</Button>
    </Popconfirm>
  return <Flex vertical gap={14}>
    <Alert type="warning" showIcon title="仅限 TEST 演练，不会对外呼叫或派单" description="手机位置不能证明老人所在位置。实测坐标仅临时显示，办结、服务重启或 10 分钟后清除。" />
    <RequestAlert error={mutation.error} />
    <Flex wrap gap={8} align="center">
      <strong>{data.assetCode}</strong>
      {data.binding ? <>
        <Tag color="blue">{drillElders[data.binding.elderId]}</Tag>
        <span>授权至 {stamp(data.binding.expiresAt)}</span>
        <Popconfirm title="撤销后手机将无法再中继或查询" onConfirm={() => mutation.mutate({ revoke: data.deviceId })}>
          <Button disabled={pending}>撤销绑定</Button>
        </Popconfirm>
      </> : <Tag>{data.available ? '未授权' : '设备授权不可用'}</Tag>}
    </Flex>
    {data.available && !data.binding && !openCount &&
      <Form layout="inline" initialValues={{ elderId: 'demo-01' }} onFinish={({ elderId }) =>
        mutation.mutate({ bind: { elderId, deviceId: data.deviceId } })}>
        <Form.Item name="elderId" label="演练档案">
          <Select options={Object.entries(drillElders).map(([value, label]) => ({ value, label }))} />
        </Form.Item>
        <Button htmlType="submit" type="primary" loading={pending}>绑定并授权手机</Button>
      </Form>}
    <Modal title="本次中继码 · 仅显示一次" open={!!access} onCancel={() => setAccess(undefined)}
      footer={<Button onClick={() => setAccess(undefined)}>已保存</Button>}>
      <Typography.Paragraph>在「小暖 · 演练」中输入，仅供这台工牌使用。不要发送到聊天或工单。</Typography.Paragraph>
      {access && <Typography.Text code copyable>{access}</Typography.Text>}
    </Modal>
    <Flex justify="space-between" align="center">
      <Typography.Title level={5}>演练记录 · {openCount} 条待办</Typography.Title>
      <Button onClick={() => void desk.refetch()} loading={desk.isFetching}>刷新</Button>
    </Flex>
    {!data.rows.length && <Typography.Text type="secondary">等待手机中继。收到后每 3 秒自动刷新。</Typography.Text>}
    {data.rows.map(row => <section key={row.receiptId}>
      <Divider style={{ marginTop: 0 }} />
      <Descriptions column={1} size="small" title={<Space wrap>
        <Tag color={row.closedAt ? 'default' : row.acceptedAt ? 'processing' : 'warning'}>{stages[row.stage]}</Tag>
        {drillElders[row.elderId]} · {row.receiptId.slice(0, 8)}
      </Space>}>
        <Descriptions.Item label="系统收件">{stamp(row.receivedAt)} · 手机蜂窝中继</Descriptions.Item>
        <Descriptions.Item label="定位"><Position row={row} /></Descriptions.Item>
        {row.acceptedAt && <Descriptions.Item label="接警">{row.acceptedBy} · {stamp(row.acceptedAt)}</Descriptions.Item>}
        {row.closedAt && row.outcome && <Descriptions.Item label="处置">{actions[row.outcome]} · {row.closedBy} · {stamp(row.closedAt)}</Descriptions.Item>}
      </Descriptions>
      {!row.closedAt && <Space wrap style={{ marginTop: 12 }}>
        {!row.acceptedAt ? action(row, 'accept') : row.acceptedBy === session.user.username ?
          <>{action(row, 'confirmed')}{action(row, 'cancelled')}</> : '由接警人办结'}
      </Space>}
    </section>)}
  </Flex>
}

export function DrillDeskButton({ session }: { session: Session }) {
  const [open, setOpen] = useState(false)
  return <>
    <Button onClick={() => setOpen(true)}>TEST 演练席</Button>
    <Drawer title="小暖 Mini · 演练接警" size={600} open={open} onClose={() => setOpen(false)} destroyOnHidden>
      {open && <Desk session={session} />}
    </Drawer>
  </>
}
