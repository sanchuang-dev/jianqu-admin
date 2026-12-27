import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Alert, App, Button, Form, Input, Modal, Space } from 'antd'
import { computeCreateSchema, type ComputeCreate } from '@starter/contracts'
import { api } from '../../shared/api'
import { fieldErrorsFor, hasOnlyFieldErrors, RequestAlert, useSubmitGuard } from '../../shared/feedback'

export function EnrollNode({ csrf, close, refresh }: { csrf: string; close: () => void; refresh: () => void }) {
  const [form] = Form.useForm<ComputeCreate>()
  const [code, setCode] = useState<string>()
  const { message } = App.useApp()
  const guard = useSubmitGuard()
  const create = useMutation({
    gcTime: 0,
    // Keep the one-time code out of both the query and mutation caches.
    mutationFn: async (input: ComputeCreate) => {
      const result = await api.createComputeNode(input, csrf)
      setCode(result.code)
    },
    onError: error => form.setFields(fieldErrorsFor(error, ['name'] as const)),
    onSettled: refresh,
  })

  async function copy() {
    try {
      if (!code) return
      await navigator.clipboard.writeText(code)
      void message.success('接入码已复制')
    } catch {
      void message.warning('无法访问剪贴板，请手动复制接入码')
    }
  }

  if (code) return <Modal open title="接入码已生成" closable={false} keyboard={false} mask={{ closable: false }}
    footer={<Button type="primary" onClick={close}>我已保存</Button>}>
    <Space orientation="vertical" style={{ width: '100%' }}>
      <Alert type="warning" showIcon title="接入码仅显示一次，请在 10 分钟内完成接入和审批。" />
      <Input.TextArea aria-label="一次性接入码" value={code} readOnly rows={2} onFocus={e => e.target.select()} />
      <Button onClick={() => void copy()}>复制接入码</Button>
    </Space>
  </Modal>

  return <Modal open title="接入节点" okText="生成接入码" cancelText="取消"
    onOk={() => form.submit()} onCancel={() => { if (!guard.pending) close() }}
    confirmLoading={guard.pending} cancelButtonProps={{ disabled: guard.pending }}>
    <Form form={form} layout="vertical" disabled={guard.pending} onFinish={values => {
      const parsed = computeCreateSchema.safeParse(values)
      if (!parsed.success) {
        form.setFields([{ name: 'name', errors: ['请输入 1 至 40 个字符的节点名称'] }])
        return
      }
      void guard.run(() => create.mutateAsync(parsed.data).catch(() => undefined))
    }}>
      <Form.Item name="name" label="节点名称" required>
        <Input maxLength={40} placeholder="例如 办公室工作机" autoComplete="off" />
      </Form.Item>
      {!hasOnlyFieldErrors(create.error, ['name']) && <RequestAlert error={create.error} />}
    </Form>
  </Modal>
}
