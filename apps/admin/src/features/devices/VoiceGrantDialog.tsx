import { useRef } from 'react'
import { Alert, App, Button, Descriptions, Divider, Flex, Form, InputNumber, Modal, Spin, Tag, Typography } from 'antd'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  voiceGrantInputSchema, voiceGrantLabels, type Device, type Session, type VoiceGrant, type VoiceGrantInput,
} from '@starter/contracts'
import { api } from '../../shared/api'
import { RequestAlert, useOperationFeedback } from '../../shared/feedback'

const date = (ms: number) => new Date(ms).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hourCycle: 'h23' })
const prompts = {
  pause: '即使租约有效，也将拒绝新语音请求。暂停期间授权期限照常计算。',
  resume: '恢复按原授权和租约判断。已过期的授权不会自动续期。',
  permanent: '当前配对将获得无到期日的语音授权，直到手动暂停、取消授权或解除配对。',
  reset: '取消独立授权及暂停状态。此后只有有效设备租约可提供语音权益。',
}

function GrantSummary({ grant }: { grant: VoiceGrant }) {
  const { mode, paused, authorized, expiresAt, leaseExpiresAt, serverTime } = grant
  const label = paused ? '已暂停' : authorized ? '已授权' : '未授权'
  const validity = (end: number) => date(end) + (end > serverTime ? ' 到期' : ' 已到期')
  return <>
    <Descriptions size="small" column={1} items={[
      { key: 'access', label: '语音权限', children: <Tag color={paused ? 'warning' : authorized ? 'success' : 'default'}>{label}</Tag> },
      { key: 'grant', label: '独立授权', children: mode === 'permanent' ? '永久有效' : expiresAt ? validity(expiresAt) : '无' },
      { key: 'lease', label: '设备租约', children: leaseExpiresAt ? validity(leaseExpiresAt) : '无' },
    ]} />
    {!grant.servicesConfigured && <Alert showIcon type="warning" title="语音服务尚未就绪"
      description="授权可保存。请检查识别、对话、合成服务或专属节点，授权后仍需服务就绪才能对话。" />}
  </>
}

type Props = { device: Device; session: Session; onClose: () => void }

export function VoiceGrantDialog({ device, session, onClose }: Props) {
  const { modal } = App.useApp()
  const feedback = useOperationFeedback()
  const client = useQueryClient()
  const confirming = useRef(false)
  const [form] = Form.useForm<{ days: number }>()
  const key = ['account', session.user.id, 'devices', 'voice-grant', device.deviceId] as const
  const query = useQuery({
    queryKey: key, queryFn: ({ signal }) => api.getVoiceGrant(device.deviceId, signal),
    gcTime: 0, refetchOnWindowFocus: false,
  })
  const save = useMutation({
    mutationFn: (input: VoiceGrantInput) => api.setVoiceGrant(input, session.csrfToken),
    onSuccess: (result, input) => {
      client.setQueryData(key, result)
      feedback.success(voiceGrantLabels[input.action] + '已保存')
    },
    onError: feedback.failure,
  })
  const grant = query.data
  const busy = save.isPending || query.isFetching
  const name = device.assetCode + ' · ' + device.displayName
  function confirm(action: VoiceGrantInput['action'], days?: number) {
    if (busy || !grant || confirming.current || save.isError) return
    const { revision, deviceRevision } = grant
    const parsed = voiceGrantInputSchema.safeParse({ deviceId: device.deviceId, deviceRevision, revision, action,
      ...(days === undefined ? {} : { days }) })
    if (!parsed.success) {
      form.setFields([{ name: 'days', errors: ['请输入 1 至 3650 的整数天数'] }])
      return
    }
    const description = action === 'open' || action === 'renew'
      ? (action === 'renew' && (grant.expiresAt ?? 0) > grant.serverTime ? '从现有授权到期日延长 ' : '从现在起授权 ') + days + ' 天。不会生成订单或更改租约。'
      : prompts[action]
    confirming.current = true
    modal.confirm({
      title: voiceGrantLabels[action] + '？', content: name + '。' + description,
      okText: '确认' + voiceGrantLabels[action], cancelText: '取消',
      okButtonProps: { danger: action === 'pause' || action === 'reset' },
      onOk: () => save.mutate(parsed.data),
      afterClose: () => { confirming.current = false },
    })
  }
  const timed = grant?.mode === 'timed'
  return <Modal title="语音授权" open width={510} onCancel={onClose} closable={!save.isPending}
    keyboard={!save.isPending} mask={{ closable: !save.isPending }} footer={null}>
    <Flex vertical gap="middle">
      <Flex align="center" justify="space-between" gap="small" wrap>
        <Typography.Text strong style={{ overflowWrap: 'anywhere' }}>{name}</Typography.Text>
        <Button size="small" loading={query.isFetching} disabled={save.isPending}
          onClick={() => { save.reset(); void query.refetch() }}>刷新状态</Button>
      </Flex>
      {query.isLoading && <Spin />}
      <RequestAlert error={query.error} onRetry={() => void query.refetch()} />
      {save.isError && <Alert showIcon type="error" title="操作未确认，请刷新状态后核实" />}
      {grant && !query.isError && <>
        <GrantSummary grant={grant} />
        <Typography.Text type="secondary">北京时间。授权仅限当前配对，设备在下次同步时更新。暂停优先于租约，独立授权到期后仍可按有效租约使用。</Typography.Text>
        <Divider style={{ margin: 0 }} />
        <Form form={form} layout="vertical" initialValues={{ days: 30 }} disabled={busy || save.isError}
          onFinish={({ days }) => confirm(timed ? 'renew' : 'open', days)}>
          {!grant.paused && grant.mode !== 'permanent' && <Form.Item name="days"
            label={timed ? '续期天数' : '授权天数'} rules={[{ required: true, type: 'integer', min: 1, max: 3650, message: '请输入 1 至 3650 的整数天数' }]}>
            <InputNumber min={1} max={3650} style={{ width: '100%' }} />
          </Form.Item>}
          <Flex gap="small" wrap>
            {grant.paused ? <Button type="primary" onClick={() => confirm('resume')}>恢复语音</Button> : <>
              {grant.mode !== 'permanent' && <>
                <Button type="primary" htmlType="submit">{timed ? '续期' : '开通语音'}</Button>
                <Button onClick={() => confirm('permanent')}>永久授权</Button>
              </>}
              {grant.authorized && <Button danger onClick={() => confirm('pause')}>暂停语音</Button>}
            </>}
            {(grant.paused || grant.mode !== 'lease') && <Button onClick={() => confirm('reset')}>仅随租约</Button>}
          </Flex>
        </Form>
      </>}
    </Flex>
  </Modal>
}
