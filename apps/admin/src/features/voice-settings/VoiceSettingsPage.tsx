import { useState } from 'react'
import { Alert, App, Button, Card, Col, Empty, Form, Radio, Row, Space, Spin, Tag, Typography } from 'antd'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router'
import { terminalTypeLabels, type Session, type TerminalType, type VoiceSettings, type VoiceSettingsInput } from '@starter/contracts'
import { PageHeader } from '../../components/PageHeader'
import { api, ApiError } from '../../shared/api'
import { RequestAlert, RequestPageError, useOperationFeedback, useSubmitGuard } from '../../shared/feedback'

const services = {
  transcription: { name: '识别', title: '语音识别', field: 'transcriptionId', catalog: 'transcriptions' },
  chat: { name: '对话', title: '对话模型', field: 'chatId', catalog: 'chats' },
  speech: { name: '合成', title: '语音合成', field: 'speechId', catalog: 'speeches' },
} as const
type Kind = keyof typeof services
type Scope = 'default' | TerminalType
type Draft = Record<Scope, Record<Kind, string>>
const labels = { default: '默认', ...terminalTypeLabels }
const scopes = Object.keys(labels) as Scope[]
const kinds = Object.keys(services) as Kind[]
// IDs cannot contain '@'. An empty value explicitly disables a service.
const inherit = '@default'

function hasService(settings: VoiceSettings, kind: Kind) {
  const { field, catalog } = services[kind]
  return Boolean(settings[catalog]?.length || settings[field] || Object.values(settings.overrides ?? {}).some(item => item?.[field]))
}

function selection(settings: VoiceSettings): Draft {
  return Object.fromEntries(scopes.map(scope => {
    const ids = scope === 'default' ? settings : settings.overrides?.[scope]
    return [scope, Object.fromEntries(kinds.map(kind => {
      const value = ids?.[services[kind].field]
      return [kind, scope !== 'default' && value === undefined ? inherit : value ?? '']
    }))]
  })) as Draft
}

function saveInput(settings: VoiceSettings, draft: Draft): VoiceSettingsInput {
  const overrides: NonNullable<VoiceSettingsInput['overrides']> = {}
  for (const scope of scopes) {
    if (scope === 'default') continue
    const choices: NonNullable<typeof overrides[TerminalType]> = {}
    for (const kind of kinds) {
      const id = draft[scope][kind]
      if (id !== inherit) choices[services[kind].field] = id || null
    }
    if (Object.keys(choices).length) overrides[scope] = choices
  }
  // Omitting overrides preserves the old policy. An empty object clears it.
  return {
    revision: settings.revision, chatId: draft.default.chat || null, speechId: draft.default.speech || null,
    ...(settings.transcriptionId !== undefined || draft.default.transcription ? { transcriptionId: draft.default.transcription || null } : {}),
    ...(settings.overrides || Object.keys(overrides).length ? { overrides } : {}),
  }
}

function ConnectionTest({ kind, id, csrf }: { kind: Kind; id: string; csrf: string }) {
  const guard = useSubmitGuard()
  const probe = useMutation({ mutationFn: () => api.probeVoiceService({ kind, id }, csrf) })
  return <Space wrap>
    <Button loading={guard.pending} onClick={() => void guard.run(() => probe.mutateAsync().catch(() => undefined))}>
      检测{services[kind].name}连接
    </Button>
    {probe.data && <Typography.Text role="status" type={probe.data.reachable ? 'success' : 'danger'}>
      {probe.data.reachable ? 'HTTPS 连接成功' : 'HTTPS 连接失败'} · {probe.data.elapsedMs} ms
    </Typography.Text>}
    <RequestAlert error={probe.error} />
  </Space>
}

function ServiceOptions({ kind, scope, settings, active, draft, csrf }: {
  kind: Kind; scope: Scope; settings: VoiceSettings; active: string; draft: Draft; csrf: string
}) {
  const { title, name, catalog } = services[kind]
  const options: Array<NonNullable<VoiceSettings[typeof catalog]>[number]> = settings[catalog] ?? []
  const selected = draft[scope][kind]
  const defaultId = draft.default[kind]
  const inherited = defaultId ? options.find(item => item.id === defaultId)?.label ?? '默认选项已失效' : '已关闭'
  const effective = selected === inherit ? defaultId : selected
  return <Card title={title} style={{ height: '100%' }}>
    {!options.length && (!active || active === inherit) ? <Typography.Text type="secondary">服务端未配置{title}。</Typography.Text> :
      <Form.Item name={[scope, kind]}>
        <Radio.Group aria-label={title}>
          <Space orientation="vertical" size="middle">
            {scope !== 'default' && <Radio value={inherit}>
              继承默认{name} {active === inherit && <Tag color="success">当前配置</Tag>}
              <div><Typography.Text type="secondary" style={{ overflowWrap: 'anywhere' }}>{inherited}</Typography.Text></div>
            </Radio>}
            {options.map(option => <Radio key={option.id} value={option.id}>
              <Typography.Text strong style={{ overflowWrap: 'anywhere' }}>{option.label}</Typography.Text>
              {active === option.id && <Tag color="success">当前配置</Tag>}
              {'model' in option && <div><Typography.Text type="secondary" style={{ overflowWrap: 'anywhere' }}>
                {option.provider} · {option.model}
              </Typography.Text></div>}
            </Radio>)}
            <Radio value="">关闭{name} {active === '' && <Tag>当前配置</Tag>}</Radio>
          </Space>
        </Radio.Group>
      </Form.Item>}
    {options.some(item => item.id === effective && 'provider' in item && item.provider === 'openai-compatible')
      ? <Alert type="warning" showIcon title="保存后，后续对话内容会发送至所选模型服务商。"
          description="仅允许工作机推理的小暖客户端将无法对话。请先确认终端允许使用外部模型。" />
      : effective && options.some(item => item.id === effective) &&
      <ConnectionTest key={effective} kind={kind} id={effective} csrf={csrf} />}
  </Card>
}

const description = '未分类设备使用默认配置。每种终端可单独选择服务，保存后从下一次请求生效。'

function Editor({ settings, session, scope, setScope, busy, save, reload, error }: {
  settings: VoiceSettings; session: Session; scope: Scope; setScope: (scope: Scope) => void
  busy: boolean; save: (values: VoiceSettingsInput) => void; reload: () => void; error: unknown
}) {
  const { modal } = App.useApp()
  const [form] = Form.useForm<Draft>()
  const visible = kinds.filter(kind => kind !== 'transcription' || hasService(settings, kind))
  const initial = selection(settings)
  const draft: Draft = Form.useWatch([], { form, preserve: true }) ?? initial
  const changed = scopes.filter(target => kinds.some(kind => draft[target][kind] !== initial[target][kind]))
  const missing = scopes.flatMap(target => kinds.flatMap(kind => {
    const id = draft[target][kind]
    const { title, catalog } = services[kind]
    return id && id !== inherit && !settings[catalog]?.some(option => option.id === id) ? [labels[target] + ' · ' + title] : []
  }))
  const canSave = !busy && changed.length > 0 && !missing.length
  const refresh = () => {
    if (!changed.length) return reload()
    modal.confirm({
      title: '放弃未保存的选择？', content: '重新加载会丢弃所有终端的修改。',
      okText: '放弃并重新加载', cancelText: '取消', onOk: reload,
    })
  }
  return <div className="page">
    <PageHeader title="语音服务" description={description} extra={<Button onClick={refresh} disabled={busy}>重新加载</Button>} />
    <Form form={form} initialValues={initial} layout="vertical" disabled={busy}
      onFinish={() => { if (canSave) save(saveInput(settings, draft)) }}>
      <div className="page-stack">
        <RequestAlert error={error} />
        <Radio.Group optionType="button" aria-label="适用终端" value={scope} onChange={event => setScope(event.target.value)}
          options={scopes.map(value => ({ value, label: labels[value] }))} />
        {missing.length > 0 && <Alert type="warning" showIcon title="原选项已失效，请重新选择或关闭。" description={missing.join('、')} />}
        <Row gutter={[16, 16]}>
          {visible.map(kind => <Col xs={24} lg={24 / visible.length} key={scope + kind}>
            <ServiceOptions kind={kind} scope={scope} settings={settings} active={initial[scope][kind]} draft={draft} csrf={session.csrfToken} />
          </Col>)}
        </Row>
        <Typography.Text type="secondary">检测仅验证 HTTPS 连接，不校验密钥或模型。关闭对话后设备无法发起新对话，关闭合成后仅支持文本请求。</Typography.Text>
        <Space wrap>
          <Button type="primary" htmlType="submit" disabled={!canSave}>保存配置</Button>
          <Button onClick={() => form.resetFields()} disabled={busy || !changed.length}>撤销全部选择</Button>
          {changed.length > 0 && <Typography.Text type="warning">尚未保存 <span>{changed.map(target => labels[target]).join('、')}</span></Typography.Text>}
        </Space>
      </div>
    </Form>
  </div>
}

export function VoiceSettingsPage({ session }: { session: Session }) {
  const navigate = useNavigate()
  const [scope, setScope] = useState<Scope>('default')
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
  const current = query.data
  if (!current && query.isError) return <RequestPageError error={query.error} onRetry={reload} />
  const busy = query.isFetching || guard.pending
  if (!current || !kinds.some(kind => hasService(current, kind))) {
    return <div className="page">
      <PageHeader title="语音服务" description={description} extra={<Button onClick={reload} disabled={busy}>重新加载</Button>} />
      <RequestAlert error={query.error} />
      {current ? <Empty description="暂无可选语音服务。请在服务端配置 VOICE_CONFIG_FILE，重启 API 后重新加载。" /> : <Spin />}
    </div>
  }
  return <Editor key={query.dataUpdatedAt} settings={current} session={session} scope={scope} setScope={setScope}
    busy={busy} reload={reload} error={save.error ?? query.error}
    save={input => void guard.run(() => save.mutateAsync(input).catch(() => undefined))} />
}
