import { Alert, Button, Card, Col, Empty, Form, Radio, Row, Space, Spin, Tag, Typography } from 'antd'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router'
import type { Session, VoiceSettings, VoiceSettingsInput } from '@starter/contracts'
import { PageHeader } from '../../components/PageHeader'
import { api, ApiError } from '../../shared/api'
import { RequestAlert, RequestPageError, useOperationFeedback, useSubmitGuard } from '../../shared/feedback'

type Kind = 'chat' | 'speech'
type Selection = Record<Kind, string>
const names = { chat: '对话', speech: '合成' }

function ConnectionTest({ kind, id, csrf }: { kind: Kind; id: string; csrf: string }) {
  const guard = useSubmitGuard()
  const probe = useMutation({ mutationFn: () => api.probeVoiceService({ kind, id }, csrf) })
  return <Space wrap>
    <Button loading={guard.pending} onClick={() => void guard.run(() => probe.mutateAsync().catch(() => undefined))}>
      检测{names[kind]}连接
    </Button>
    {probe.data && <Typography.Text role="status" type={probe.data.reachable ? 'success' : 'danger'}>
      {probe.data.reachable ? 'HTTPS 连接成功' : 'HTTPS 连接失败'} · {probe.data.elapsedMs} ms
    </Typography.Text>}
    <RequestAlert error={probe.error} />
  </Space>
}

function ServiceOptions({ kind, settings, csrf }: { kind: Kind; settings: VoiceSettings; csrf: string }) {
  const title = kind === 'chat' ? '对话模型' : '语音合成'
  const active = kind === 'chat' ? settings.chatId : settings.speechId
  const options: Array<VoiceSettings['chats' | 'speeches'][number]> = kind === 'chat' ? settings.chats : settings.speeches
  const selected = Form.useWatch(kind) as string | undefined
  const missing = active !== null && !options.some(item => item.id === active)
  return <Card title={title} style={{ height: '100%' }}>
    {missing && <Alert type="warning" showIcon title="原选项已失效，请选择其他服务或关闭。" />}
    {!options.length && !missing ? <Typography.Text type="secondary">服务端未配置{title}。</Typography.Text> :
      <Form.Item name={kind}>
        <Radio.Group aria-label={title}>
          <Space orientation="vertical" size="middle">
            {options.map(option => <Radio key={option.id} value={option.id}>
              <Typography.Text strong style={{ overflowWrap: 'anywhere' }}>{option.label}</Typography.Text>
              {active === option.id && <Tag color="success">当前配置</Tag>}
              {'model' in option && <div><Typography.Text type="secondary" style={{ overflowWrap: 'anywhere' }}>
                {option.provider} · {option.model}
              </Typography.Text></div>}
            </Radio>)}
            <Radio value="">关闭{names[kind]} {active === null && <Tag>当前配置</Tag>}</Radio>
          </Space>
        </Radio.Group>
      </Form.Item>}
    {selected && options.some(item => item.id === selected) &&
      <ConnectionTest key={selected} kind={kind} id={selected} csrf={csrf} />}
  </Card>
}

function Editor({ settings, session, busy, save }: {
  settings: VoiceSettings; session: Session; busy: boolean; save: (values: Selection) => void
}) {
  const [form] = Form.useForm<Selection>()
  const chat = Form.useWatch('chat', form)
  const speech = Form.useWatch('speech', form)
  const initial = { chat: settings.chatId ?? '', speech: settings.speechId ?? '' }
  const changed = (chat ?? initial.chat) !== initial.chat || (speech ?? initial.speech) !== initial.speech
  const valid = (!chat || settings.chats.some(item => item.id === chat)) &&
    (!speech || settings.speeches.some(item => item.id === speech))
  return <Form form={form} initialValues={initial} layout="vertical" disabled={busy}
    onFinish={values => { if (!busy && changed && valid) save(values) }}>
    <div className="page-stack">
      <Row gutter={[16, 16]}>
        {(['chat', 'speech'] as const).map(kind => <Col xs={24} lg={12} key={kind}>
          <ServiceOptions kind={kind} settings={settings} csrf={session.csrfToken} />
        </Col>)}
      </Row>
      <Typography.Text type="secondary">检测仅验证 HTTPS 连接，不校验密钥或模型。关闭对话后设备无法发起新对话，关闭合成后仅支持文本请求。</Typography.Text>
      <Space wrap>
        <Button type="primary" htmlType="submit" disabled={busy || !changed || !valid}>保存配置</Button>
        <Button onClick={() => form.resetFields()} disabled={busy || !changed}>撤销选择</Button>
        {changed && <Typography.Text type="warning">尚未保存</Typography.Text>}
      </Space>
    </div>
  </Form>
}

export function VoiceSettingsPage({ session }: { session: Session }) {
  const navigate = useNavigate()
  const client = useQueryClient()
  const guard = useSubmitGuard()
  const feedback = useOperationFeedback()
  const key = ['account', session.user.id, 'voice-settings'] as const
  const allowed = session.user.role === 'admin'
  const query = useQuery({
    queryKey: key, queryFn: ({ signal }) => api.getVoiceSettings(signal), enabled: allowed,
    gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false,
  })
  const save = useMutation({
    mutationFn: (input: VoiceSettingsInput) =>
      api.saveVoiceSettings(input, session.csrfToken),
    onSuccess: value => {
      client.setQueryData(key, value)
      feedback.success('语音服务配置已保存')
    },
  })
  const reload = () => { save.reset(); void query.refetch() }
  if (!allowed || (query.error instanceof ApiError && query.error.code === 'forbidden')) {
    return <RequestPageError error={query.error ?? new ApiError(403, 'forbidden')} onBack={() => navigate('/')} />
  }
  if (query.isError) return <RequestPageError error={query.error} onRetry={reload} />
  const current = query.data
  const busy = query.isFetching || guard.pending
  return <div className="page">
    <PageHeader title="语音服务" description="实体小暖与闺蜜机共用此配置。保存后从下一轮对话生效。"
      extra={<Button onClick={reload} disabled={busy} loading={query.isFetching}>重新加载</Button>} />
    <div className="page-stack">
      <RequestAlert error={save.error} />
      {!current ? <Spin /> : !current.chats.length && !current.speeches.length && !current.chatId && !current.speechId
        ? <Empty description="暂无可选语音服务。请在服务端配置 VOICE_CONFIG_FILE，重启 API 后重新加载。" />
        : <Editor key={query.dataUpdatedAt} settings={current} session={session} busy={busy}
            save={values => void guard.run(() => save.mutateAsync({
              revision: current.revision, chatId: values.chat || null, speechId: values.speech || null,
            }).catch(() => undefined))} />}
    </div>
  </div>
}
