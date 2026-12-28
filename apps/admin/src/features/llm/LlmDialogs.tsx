import { useEffect, useRef, useState } from 'react'
import { Alert, Form, Input, Modal, Space, Typography } from 'antd'
import { llmCreateSchema, type LlmCreate, type LlmEntry, type LlmResult } from '@starter/contracts'
import { api, ApiError } from '../../shared/api'
import { RequestAlert, useSubmitGuard } from '../../shared/feedback'

type Props = { csrf: string; close: () => void; saved: () => void }

export function NewModel({ csrf, close, saved }: Props) {
  const [form] = Form.useForm<LlmCreate>()
  const [error, setError] = useState<unknown>()
  const guard = useSubmitGuard()
  function submit(values: LlmCreate) {
    const parsed = llmCreateSchema.safeParse(values)
    if (!parsed.success) {
      form.setFields(parsed.error.issues.map(issue => ({
        name: issue.path[0] as keyof LlmCreate, errors: [issue.path[0] === 'baseUrl'
          ? '请填写 HTTPS 接口基础地址，不含 /chat/completions、参数或密钥'
          : issue.path[0] === 'model' ? '请填写有效的模型 ID' : '请检查长度及字符格式'],
      })))
      return
    }
    // Keep the secret out of the query and mutation caches.
    void guard.run(async () => {
      setError(undefined)
      try {
        await api.createLlm(parsed.data, csrf)
        form.resetFields()
        saved()
        close()
      } catch (failure) { setError(failure) }
    })
  }
  return <Modal open title="新增对话模型" okText="保存模型" cancelText="取消"
    onOk={form.submit} confirmLoading={guard.pending} onCancel={() => { if (!guard.pending) close() }}>
    <Form form={form} layout="vertical" onFinish={submit} disabled={guard.pending} autoComplete="off">
      <Form.Item name="label" label="显示名称" rules={[{ required: true, whitespace: true, message: '请输入名称' }]}>
        <Input maxLength={80} placeholder="例如 小暖日常对话" />
      </Form.Item>
      <Form.Item name="baseUrl" label="Base URL" extra="仅限受信任的公网 HTTPS 服务，需兼容 OpenAI Chat Completions 流式协议。"
        rules={[{ required: true, message: '请输入接口基础地址' }]}>
        <Input placeholder="https://api.example.com/v1" maxLength={512} />
      </Form.Item>
      <Form.Item name="model" label="模型 ID" rules={[{ required: true, message: '请输入模型 ID' }]}>
        <Input placeholder="模型服务商提供的完整 ID" maxLength={128} />
      </Form.Item>
      <Form.Item name="apiKey" label="API Key" extra="密钥加密保存，提交后无法查看。保存不会发起请求或切换终端。"
        rules={[{ required: true, message: '请输入 API Key' }]}>
        <Input.Password autoComplete="new-password" visibilityToggle={false} maxLength={2048} />
      </Form.Item>
      {error instanceof ApiError && error.code === 'conflict'
        ? <Alert showIcon type="warning" title="名称已存在或已达到 32 个模型的上限" /> : <RequestAlert error={error} />}
    </Form>
  </Modal>
}

export function Trial({ csrf, entry, close, saved }: Props & { entry: LlmEntry }) {
  const [text, setText] = useState('请用一句简短中文问好。')
  const [answer, setAnswer] = useState<LlmResult>()
  const [error, setError] = useState<unknown>()
  const active = useRef<AbortController | null>(null)
  const guard = useSubmitGuard()
  useEffect(() => () => active.current?.abort(), [])
  function send() {
    void guard.run(async () => {
      const controller = new AbortController()
      active.current = controller
      setAnswer(undefined)
      setError(undefined)
      try {
        const result = await api.trialLlm(entry.id, text.trim(), csrf, controller.signal)
        if (!controller.signal.aborted) {
          setAnswer(result)
          saved()
        }
      } catch (failure) {
        if (!controller.signal.aborted) setError(failure)
      } finally { active.current = null }
    })
  }
  return <Modal open title={'试聊 · ' + entry.label} okText="发送一次" cancelText={guard.pending ? '停止' : '关闭'}
    onCancel={() => { active.current?.abort(); close() }} onOk={send} okButtonProps={{ disabled: !text.trim() }}
    confirmLoading={guard.pending}>
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <Typography.Text style={{ overflowWrap: 'anywhere' }}>{entry.model} · {new URL(entry.baseUrl).hostname}</Typography.Text>
      <Alert showIcon type="warning" title="将向该服务发送一次真实请求，可能产生费用。请勿输入隐私信息。" />
      <Input.TextArea aria-label="试聊内容" value={text} maxLength={300} showCount rows={3} disabled={guard.pending}
        onChange={event => { setText(event.target.value); setAnswer(undefined) }} />
      <RequestAlert error={error} />
      {answer && <div role="status">
        <Typography.Paragraph style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{answer.answer}</Typography.Paragraph>
        <Typography.Text type="secondary">{answer.elapsedMs} ms · {answer.usage
          ? `输入 ${answer.usage.inputTokens} · 输出 ${answer.usage.outputTokens} Token` : 'Token 未上报'}</Typography.Text>
        <div>试聊通过，可在「语音服务」选择此模型。</div>
      </div>}
    </Space>
  </Modal>
}
