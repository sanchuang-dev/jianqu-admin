import { useRef, useState } from 'react'
import { App, Button, Descriptions, Form, Input, Modal, Space, Spin, Tag, Typography } from 'antd'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useSearchParams } from 'react-router'
import { deviceCreateSchema, deviceEditSchema, type Device, type DeviceCreate, type DeviceEdit, type DeviceStatus, type Session } from '@starter/contracts'
import { DataPanel, type PanelColumn, type PanelFilter } from '../../shared/components/DataPanel'
import { PageHeader } from '../../components/PageHeader'
import { api, ApiError, errorMessage, isSessionExpired } from '../../shared/api'
import { RequestAlert, RequestPageError, fieldErrorsFor, hasOnlyFieldErrors, requestFailureTitle, shouldPresentError, useOperationFeedback, useSubmitGuard } from '../../shared/feedback'
import { deviceSearchParams, initialDeviceFilters, initialDeviceQuery, readDeviceQuery, toDeviceRequest, type DeviceFilters } from './device-query'

const fields = ['assetCode', 'displayName'] as const
const date = (value: number) => new Date(value).toLocaleString('zh-CN', { hour12: false })
const labels = { enabled: '启用', disabled: '停用' } as const
const filters: PanelFilter<DeviceFilters>[] = [
  { key: 'search', kind: 'text', label: '编号 / 名称', placeholder: '搜索设备编号或名称' },
  { key: 'status', kind: 'status', label: '状态', options: Object.entries(labels).map(([value, label]) => ({ value, label })) },
]
function Status({ value }: { value: DeviceStatus }) {
  return <Tag>{labels[value]}</Tag>
}
const columns: PanelColumn<Device, never>[] = [
  { key: 'assetCode', title: '运营编号', dataIndex: 'assetCode', width: 160, hideable: false, ellipsis: true },
  { key: 'displayName', title: '设备名称', dataIndex: 'displayName', width: 220, ellipsis: true },
  { key: 'status', title: '设备状态', dataIndex: 'status', width: 100, render: (value: DeviceStatus) => <Status value={value} /> },
  { key: 'createdAt', title: '登记时间', dataIndex: 'createdAt', width: 180, render: date },
  { key: 'updatedAt', title: '更新时间', dataIndex: 'updatedAt', width: 180, render: date },
]
type Editor = 'new' | Device
type SaveCommand = { kind: 'create'; body: DeviceCreate } | { kind: 'edit'; id: string; body: DeviceEdit }

export function DevicesPage({ session }: { session: Session }) {
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const parsed = readDeviceQuery(params)
  const query = parsed ?? initialDeviceQuery
  const request = toDeviceRequest(query)
  const client = useQueryClient()
  const feedback = useOperationFeedback()
  const { modal } = App.useApp()
  const submission = useSubmitGuard()
  const confirmOpen = useRef(false)
  const [editor, setEditor] = useState<Editor | null>(null)
  const [detailId, setDetailId] = useState<string | null>(null)
  const [form] = Form.useForm<DeviceCreate>()
  const key = ['account', session.user.id, 'devices'] as const
  const list = useQuery({
    queryKey: [...key, 'list', request.success ? request.data : null],
    enabled: parsed !== null && request.success,
    queryFn: ({ signal }) => {
      if (!request.success) throw new Error('Invalid device query')
      return api.listDevices(request.data, signal)
    },
  })
  const detail = useQuery({
    queryKey: [...key, 'detail', detailId],
    enabled: detailId !== null,
    queryFn: ({ signal }) => {
      if (!detailId) throw new Error('Missing device ID')
      return api.getDevice(detailId, signal)
    },
  })
  const save = useMutation({
    gcTime: 0,
    mutationFn: (command: SaveCommand) => command.kind === 'create' ? api.createDevice(command.body, session.csrfToken) : api.editDevice(command.id, command.body, session.csrfToken),
    onSuccess: async (_, command) => {
      setEditor(null)
      form.resetFields()
      feedback.success(command.kind === 'create' ? '设备已登记' : '设备已保存')
      await client.invalidateQueries({ queryKey: key })
    },
    onError: error => form.setFields(fieldErrorsFor(error, fields)),
  })
  const status = useMutation({
    mutationFn: ({ row, next }: { row: Device; next: DeviceStatus }) => api.setDeviceStatus(row.deviceId, next, session.csrfToken),
    onSuccess: async () => {
      feedback.success('设备状态已更新')
      await client.invalidateQueries({ queryKey: key })
    },
    onError: feedback.failure,
  })
  const pending = submission.pending || save.isPending
  const admin = session.user.role === 'admin'
  function open(row: Editor) {
    if (pending || status.isPending) return
    save.reset()
    form.resetFields()
    setEditor(row)
    form.setFieldsValue(row === 'new' ? { assetCode: '', displayName: '' } : { assetCode: row.assetCode, displayName: row.displayName })
  }
  function changeStatus(row: Device) {
    if (!admin || confirmOpen.current || status.isPending) return
    confirmOpen.current = true
    const next = row.status === 'enabled' ? 'disabled' : 'enabled'
    modal.confirm({
      title: labels[next] + '设备？',
      content: row.assetCode + ' · ' + row.displayName + '。此操作修改设备运营状态，不授予租赁资格。',
      okText: labels[next], cancelText: '取消', okButtonProps: { danger: next === 'disabled' },
      onOk: () => status.mutateAsync({ row, next }),
      afterClose: () => { confirmOpen.current = false },
    })
  }
  if (list.isError && isSessionExpired(list.error)) return null
  if (list.error instanceof ApiError && list.error.code === 'forbidden') return <RequestPageError error={list.error} onBack={() => navigate('/')} />
  return <div className="page">
    <PageHeader title="设备管理" description="登记和维护设备资产；启用状态不代表租赁或设备准入授权。" />
    {!parsed ? <RequestPageError title="筛选条件无效" error={new ApiError(400, 'invalid_input')} onRetry={() => setParams({}, { replace: true })} /> :
      <DataPanel<Device, DeviceFilters, never> id="devices" label="设备列表" rowKey={row => row.deviceId}
        query={query} initialFilters={initialDeviceFilters} filters={filters}
        onQueryChange={next => {
          const search = deviceSearchParams(next)
          if (!search) return false
          setParams(search, { replace: true })
        }}
        columns={columns}
        data={{ rows: list.data?.rows ?? [], total: list.data?.total ?? 0, loading: list.isFetching, error: list.isError && shouldPresentError(list.error) ? new Error(errorMessage(list.error)) : undefined }}
        errorTitle={requestFailureTitle(list.error)} onRefresh={() => void list.refetch()}
        toolbarExtra={<Button type="primary" disabled={pending || status.isPending} onClick={() => open('new')}>登记设备</Button>}
        pageSizeOptions={[10, 20, 50, 100]}
        renderCard={row => <Space orientation="vertical" size={4}><Space><Typography.Text strong>{row.displayName}</Typography.Text><Status value={row.status} /></Space><Typography.Text type="secondary">{row.assetCode}</Typography.Text><Typography.Text type="secondary">更新：{date(row.updatedAt)}</Typography.Text></Space>}
        rowActions={row => [
          { key: 'detail', label: '详情', onClick: () => setDetailId(row.deviceId) },
          { key: 'edit', label: '编辑', disabled: pending || status.isPending, onClick: () => open(row) },
          ...(admin ? [{ key: 'status', label: labels[row.status === 'enabled' ? 'disabled' : 'enabled'], danger: row.status === 'enabled', primary: false, disabled: pending || status.isPending, onClick: () => changeStatus(row) }] : []),
        ]} />}
    <Modal title={editor === 'new' ? '登记设备' : '编辑设备'} open={editor !== null}
      onCancel={() => { if (!pending) { setEditor(null); form.resetFields(); save.reset() } }}
      confirmLoading={pending} closable={!pending} keyboard={!pending} maskClosable={!pending} cancelButtonProps={{ disabled: pending }}
      okText="保存" cancelText="取消" onOk={() => form.submit()} forceRender>
      {!hasOnlyFieldErrors(save.error, fields) && <RequestAlert error={save.error} />}
      <Form form={form} layout="vertical" disabled={pending} onFinish={values => void submission.run(async () => {
        if (!editor) return
        const result = editor === 'new' ? deviceCreateSchema.safeParse(values) : deviceEditSchema.safeParse({ displayName: values.displayName })
        if (!result.success) {
          form.setFields(result.error.issues.map(issue => ({ name: String(issue.path[0]) as keyof DeviceCreate, errors: ['输入格式无效'] })))
          return
        }
        const command: SaveCommand = editor === 'new' ? { kind: 'create', body: deviceCreateSchema.parse(values) } : { kind: 'edit', id: editor.deviceId, body: deviceEditSchema.parse({ displayName: values.displayName }) }
        await save.mutateAsync(command).catch(() => undefined)
      })}>
        <Form.Item name="assetCode" label="运营编号" extra="字母或数字开头，可含点、下划线、连字符；登记后不可修改。" rules={[{ required: true, whitespace: true, message: '请输入运营编号' }]}><Input disabled={editor !== 'new'} maxLength={64} autoComplete="off" /></Form.Item>
        <Form.Item name="displayName" label="设备名称" rules={[{ required: true, whitespace: true, message: '请输入设备名称' }]}><Input maxLength={160} /></Form.Item>
      </Form>
    </Modal>
    <Modal title="设备详情" open={detailId !== null} onCancel={() => setDetailId(null)} footer={<Space>
      {admin && detail.data && <Button onClick={() => { setDetailId(null); navigate('/system/audit?resourceId=' + encodeURIComponent(detail.data.deviceId)) }}>查看操作日志</Button>}
      <Button onClick={() => setDetailId(null)}>关闭</Button>
    </Space>}>
      {detail.isFetching ? <Spin /> : detail.isError ? <RequestAlert error={detail.error} onRetry={() => void detail.refetch()} /> : detail.data && <Descriptions column={1} size="small" items={[
        { key: 'code', label: '运营编号', children: detail.data.assetCode },
        { key: 'name', label: '设备名称', children: detail.data.displayName },
        { key: 'id', label: '设备 ID', children: <Typography.Text copyable style={{ overflowWrap: 'anywhere' }}>{detail.data.deviceId}</Typography.Text> },
        { key: 'status', label: '设备状态', children: <Status value={detail.data.status} /> },
        { key: 'created', label: '登记时间', children: date(detail.data.createdAt) },
        { key: 'updated', label: '更新时间', children: date(detail.data.updatedAt) },
        { key: 'revision', label: '版本号', children: detail.data.revision },
      ]} />}
    </Modal>
  </div>
}
