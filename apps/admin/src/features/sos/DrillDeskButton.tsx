import { useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Alert, Button, Drawer, Flex, Form, Modal, Popconfirm, Select, Tag, Typography } from 'antd'
import { drillElders, type DrillBinding, type Session } from '@starter/contracts'
import { api } from '../../shared/api'
import { RequestAlert } from '../../shared/feedback'
import { DrillCase, type CaseTask } from './DrillCase'

const stamp = (t: number) => new Date(t).toLocaleString('zh-CN', { hour12: false })

function Desk({ session }: { session: Session }) {
  const [access, setAccess] = useState<string>()
  const desk = useQuery({ queryKey: ['account', session.user.id, 'drill-desk'], retry: false,
    queryFn: ({ signal }) => api.drillDesk(signal), refetchInterval: 3000, gcTime: 0 })
  const data = desk.data
  const mutation = useMutation({
    mutationFn: async (task: { bind: DrillBinding } | { revoke: string } | CaseTask) => {
      if ('bind' in task) {
        const result = await api.bindDrill(task.bind, session.csrfToken)
        setAccess(result.code)
      } else if ('revoke' in task) {
        await api.revokeDrill(task.revoke, session.csrfToken)
        setAccess(undefined)
      } else if ('step' in task) {
        await api.progressDrill(task.id, task.step, session.csrfToken)
      } else {
        await api.handleDrill(task.id, task.action, task.version, session.csrfToken)
      }
    },
    onSettled: async () => { await desk.refetch() },
  })
  if (desk.error) return <RequestAlert error={desk.error} onRetry={() => void desk.refetch()} />
  if (!data) return <Typography.Text>正在读取演练席位…</Typography.Text>
  const pending = mutation.isPending
  const openCount = data.rows.filter(row => !row.closedAt).length
  return <Flex vertical gap={14}>
    <Alert type="warning" showIcon title="仅限 TEST 演练，不会对外呼叫或派单" description="手机位置不能证明老人所在位置。实测坐标仅临时显示，办结、服务重启或 10 分钟后清除。" />
    <RequestAlert error={mutation.error} />
    {openCount > 0 && !data.binding && <Alert type="warning" title="授权已失效，原工单仍须跟进。办结后才可重新绑定。" />}
    <Flex wrap gap={8} align="center">
      <strong>{data.assetCode}</strong>
      {data.binding ? <>
        <Tag color="blue">{drillElders[data.binding.elderId]}</Tag>
        <span>授权至 {stamp(data.binding.expiresAt)}</span>
        <Popconfirm title="撤销后工牌和手机都无法再上报，手机也无法查询" onConfirm={() => mutation.mutateAsync({ revoke: data.deviceId })}>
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
    {!data.rows.length && <Typography.Text type="secondary">等待工牌直达或手机中继。收到后每 3 秒自动刷新。</Typography.Text>}
    {data.rows.map(row => <DrillCase key={row.receiptId} row={row} username={session.user.username}
      pending={pending} submit={task => mutation.mutateAsync(task)} />)}
  </Flex>
}

export function DrillDeskButton({ session }: { session: Session }) {
  const [open, setOpen] = useState(false)
  return <>
    <Button onClick={() => setOpen(true)}>TEST 演练席</Button>
    <Drawer title="小暖 Mini · 演练接警" size={720} open={open} onClose={() => setOpen(false)} destroyOnHidden>
      {open && <Desk session={session} />}
    </Drawer>
  </>
}
