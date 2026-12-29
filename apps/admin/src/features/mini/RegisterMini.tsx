import { useState } from 'react'
import { Alert, Button, Form, Input, Modal } from 'antd'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { deviceAssetCodeSchema, deviceCreateSchema, type DeviceCreate, type Session } from '@starter/contracts'
import { api, ApiError } from '../../shared/api'
import { fieldErrorsFor, RequestAlert, useSubmitGuard } from '../../shared/feedback'

export function RegisterMini({ session, onRegistered }: { session: Session; onRegistered: (code: string) => void }) {
  const [open, setOpen] = useState(false)
  const [form] = Form.useForm<DeviceCreate>()
  const [code] = useState(() => 'XN-MINI-' + crypto.randomUUID().slice(0, 8).toUpperCase())
  const submit = useSubmitGuard()
  const client = useQueryClient()
  const create = useMutation({
    mutationFn: (input: DeviceCreate) => api.createDevice(input, session.csrfToken),
    gcTime: 0, retry: false,
    onSuccess: row => {
      setOpen(false)
      onRegistered(row.assetCode)
    },
    onError: error => { form.setFields(fieldErrorsFor(error, ['assetCode', 'displayName'] as const)) },
    onSettled: () => { void client.invalidateQueries({ queryKey: ['account', session.user.id, 'devices'] }) },
  })
  const busy = submit.pending || create.isPending
  const uncertain = create.isError && (!(create.error instanceof ApiError) || !create.error.status ||
    create.error.status >= 500 || create.error.code === 'invalid_response')
  function register(values: DeviceCreate) {
    if (busy || uncertain) return
    const input = deviceCreateSchema.safeParse({ ...values, terminalType: 'esp32' })
    if (!input.success) return
    void submit.run(() => create.mutateAsync(input.data).catch(() => undefined))
  }
  return <>
    <Button type="link" block size="large" onClick={() => setOpen(true)}>登记这台小暖</Button>
    <Modal title="登记实体小暖" open={open} okText="确认登记" cancelText="返回"
      confirmLoading={busy} okButtonProps={{ disabled: busy || uncertain }} cancelButtonProps={{ disabled: busy }}
      onOk={() => form.submit()} onCancel={() => { if (!busy) setOpen(false) }}>
      <p>仅限未登记的工牌。编号可以修改，登记后仍需选择设备并确认绑定。</p>
      <Form form={form} layout="vertical" disabled={busy || uncertain} onFinish={register}
        initialValues={{ assetCode: code, displayName: '小暖 Mini' }}>
        <Form.Item name="assetCode" label="运营编号" rules={[{ validator: (_, value) => deviceAssetCodeSchema.safeParse(value).success
          ? Promise.resolve() : Promise.reject(new Error('请用字母或数字开头，可包含点、横线和下划线')) }]}>
          <Input autoComplete="off" maxLength={64} size="large" />
        </Form.Item>
        <Form.Item name="displayName" label="设备名称" rules={[{ required: true, whitespace: true, message: '请输入设备名称' }]}>
          <Input maxLength={160} size="large" />
        </Form.Item>
        {uncertain ? <Alert type="warning" title="登记结果待核实，请返回列表按编号查找，不要重复登记。" />
          : create.error instanceof ApiError && create.error.code === 'conflict'
            ? <Alert type="error" title="编号已存在，请返回列表核对设备。" />
            : <RequestAlert error={create.error} />}
      </Form>
    </Modal>
  </>
}
