import { useRef, useState } from 'react'
import { App, Button, Descriptions, Form, Input, Modal, Radio, Space, Spin, Tag, Typography } from 'antd'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useSearchParams } from 'react-router'
import { deviceCreateSchema, deviceEditSchema, terminalTypeLabels, type Device, type DeviceCreate, type DeviceEdit, type DeviceStatus, type Session, type TerminalType } from '@starter/contracts'
import { DataPanel, type PanelColumn, type PanelFilter } from '../../shared/components/DataPanel'
import { PageHeader } from '../../components/PageHeader'
import { api, ApiError, errorMessage, isSessionExpired } from '../../shared/api'
import { RequestAlert, RequestPageError, fieldErrorsFor, hasOnlyFieldErrors, requestFailureTitle, shouldPresentError, useOperationFeedback, useSubmitGuard } from '../../shared/feedback'
import { VoiceGrantDialog } from './VoiceGrantDialog'
import { deviceSearchParams, initialDeviceFilters, initialDeviceQuery, readDeviceQuery, toDeviceRequest, type DeviceFilters } from './device-query'

const fields = ['assetCode', 'displayName', 'terminalType'] as const
const terminalName = (type: TerminalType | null) => type === null ? '未分类' : terminalTypeLabels[type]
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
  { key: 'terminalType', title: '终端类型', dataIndex: 'terminalType', width: 110, render: terminalName },
  { key: 'status', title: '设备状态', dataIndex: 'status', width: 100, render: (value: DeviceStatus) => <Status value={value} /> },
  { key: 'paired', title: '配对状态', dataIndex: 'paired', width: 110, render: (value:boolean) => <Tag>{value?'已配对':'未配对'}</Tag> },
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
  const [editorOpen, setEditorOpen] = useState(false)
  const [issuedCode,setIssuedCode]=useState<{pairingCode:string;expiresAt:number}|null>(null)
  const [voiceDevice, setVoiceDevice] = useState<Device | null>(null)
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
      setEditorOpen(false)
      feedback.success(command.kind === 'create' ? '设备已登记' : '设备已保存')
      await client.invalidateQueries({ queryKey: key })
    },
    onError: (error, command) => {
      form.setFields(fieldErrorsFor(error, fields))
      if (command.kind === 'edit' && error instanceof ApiError && error.code === 'conflict') {
        void client.invalidateQueries({ queryKey: key })
      }
    },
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
  const editorBusy = editor !== null || pending
  const admin = session.user.role === 'admin'
  function open(row: Editor) {
    if (editorBusy || status.isPending) return
    save.reset()
    form.resetFields()
    setEditor(row)
    setEditorOpen(true)
    form.setFieldsValue(row === 'new'
      ? { assetCode: '', displayName: '', terminalType: null }
      : { assetCode: row.assetCode, displayName: row.displayName, terminalType: row.terminalType })
  }
  function pairingAction(row:Device, revoke:boolean){
    if(!admin||confirmOpen.current)return
    confirmOpen.current=true
    modal.confirm({
      title:revoke?'撤销设备配对？':'签发配对码？',
      content:revoke?'当前凭证及未使用配对码将失效，设备需要重新配对。':'配对码仅显示一次，10 分钟有效；签发新码会使旧码失效。',
      okText:revoke?'撤销':'签发',cancelText:'取消',okButtonProps:{danger:revoke},
      onOk:async()=>{
        try{
          if(revoke){await api.revokeDevicePairing(row.deviceId,session.csrfToken);feedback.success('配对已撤销')}
          else {const result=await api.issueDevicePairing(row.deviceId,session.csrfToken);setIssuedCode(result)}
          await client.invalidateQueries({queryKey:key})
        }catch(error){feedback.failure(error);throw error}
      },
      afterClose:()=>{confirmOpen.current=false},
    })
  }
  function changeStatus(row: Device) {
    if (!admin || confirmOpen.current || status.isPending) return
    confirmOpen.current = true
    const next = row.status === 'enabled' ? 'disabled' : 'enabled'
    modal.confirm({
      title: labels[next] + '设备？',
      content: row.assetCode + ' · ' + row.displayName + '。停用将撤销设备凭证和未使用的配对码；启用不恢复旧凭证，也不授予租赁资格。',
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
        toolbarExtra={<Button type="primary" disabled={editorBusy || status.isPending} onClick={() => open('new')}>登记设备</Button>}
        pageSizeOptions={[10, 20, 50, 100]}
        renderCard={row => <Space orientation="vertical" size={4}><Space><Typography.Text strong>{row.displayName}</Typography.Text><Status value={row.status} /></Space><Typography.Text type="secondary">{row.assetCode} · {terminalName(row.terminalType)}</Typography.Text><Typography.Text type="secondary">更新：{date(row.updatedAt)}</Typography.Text></Space>}
        rowActions={row => [
          { key: 'detail', label: '详情', onClick: () => setDetailId(row.deviceId) },
          { key: 'edit', label: '编辑', disabled: editorBusy || status.isPending, onClick: () => open(row) },
          ...(admin && row.paired && row.status === 'enabled' ? [{
            key: 'voice', label: '语音授权', primary: false, onClick: () => setVoiceDevice(row),
          }] : []),
          ...(admin ? [{ key: 'status', label: labels[row.status === 'enabled' ? 'disabled' : 'enabled'], danger: row.status === 'enabled', primary: false, disabled: editorBusy || status.isPending, onClick: () => changeStatus(row) }] : []),
        ]} />}
    <Modal title={editor === 'new' ? '登记设备' : '编辑设备'} open={editorOpen}
      onCancel={() => { if (!pending) setEditorOpen(false) }}
      afterClose={() => { setEditor(null); form.resetFields(); save.reset() }}
      confirmLoading={pending} closable={!pending} keyboard={!pending} maskClosable={!pending} cancelButtonProps={{ disabled: pending }}
      okButtonProps={{ disabled: pending, 'aria-label': '保存' }} okText="保存" cancelText="取消" onOk={() => form.submit()} forceRender>
      {!hasOnlyFieldErrors(save.error, fields) && <RequestAlert error={save.error} />}
      <Form form={form} layout="vertical" disabled={pending} onFinish={values => void submission.run(async () => {
        if (!editor) return
        const classification = admin && (editor === 'new' || editor.terminalType !== values.terminalType)
          ? { terminalType: values.terminalType ?? null } : {}
        const body = { displayName: values.displayName, ...classification }
        const result = editor === 'new'
          ? deviceCreateSchema.safeParse({ ...body, assetCode: values.assetCode })
          : deviceEditSchema.safeParse({ ...body, revision: editor.revision })
        if (!result.success) {
          form.setFields(result.error.issues.map(issue => ({ name: String(issue.path[0]) as keyof DeviceCreate, errors: ['输入格式无效'] })))
          return
        }
        if ('assetCode' in result.data) {
          await save.mutateAsync({ kind: 'create', body: result.data }).catch(() => undefined)
        } else if (editor !== 'new') {
          await save.mutateAsync({ kind: 'edit', id: editor.deviceId, body: result.data }).catch(() => undefined)
        }
      })}>
        <Form.Item name="assetCode" label="运营编号" extra="字母或数字开头，可含点、下划线、连字符；登记后不可修改。" rules={[{ required: true, whitespace: true, message: '请输入运营编号' }]}><Input disabled={editor !== 'new'} maxLength={64} autoComplete="off" /></Form.Item>
        <Form.Item name="displayName" label="设备名称" rules={[{ required: true, whitespace: true, message: '请输入设备名称' }]}><Input maxLength={160} /></Form.Item>
        {admin && <Form.Item name="terminalType" label="终端类型" extra="未分类设备沿用默认语音服务。">
          <Radio.Group>
            <Radio value={null}>未分类</Radio>
            {Object.entries(terminalTypeLabels).map(([value, label]) => <Radio key={value} value={value}>{label}</Radio>)}
          </Radio.Group>
        </Form.Item>}
      </Form>
    </Modal>
    {admin && voiceDevice && <VoiceGrantDialog device={voiceDevice} session={session} onClose={() => setVoiceDevice(null)} />}
    <Modal title="设备详情" open={detailId !== null} onCancel={() => setDetailId(null)} footer={<Space wrap>
      {admin && detail.data?.paired && detail.data.status === 'enabled' &&
        <Button type="primary" onClick={() => { setDetailId(null); setVoiceDevice(detail.data!) }}>语音授权</Button>}
      {detail.data && <Button onClick={()=>{setDetailId(null);navigate('/device-ops?deviceId='+encodeURIComponent(detail.data!.deviceId))}}>设备运维</Button>}
      {admin && detail.data?.pairingAvailable && detail.data.status==='enabled' && !detail.data.paired && <Button onClick={()=>pairingAction(detail.data!,false)}>签发配对码</Button>}
      {admin && detail.data?.pairingAvailable && (detail.data.paired || detail.data.pairingCodeExpiresAt!==null) && <Button danger onClick={()=>pairingAction(detail.data!,true)}>撤销配对</Button>}
      {admin && detail.data && <Button onClick={() => { setDetailId(null); navigate('/system/audit?resourceId=' + encodeURIComponent(detail.data.deviceId)) }}>查看操作日志</Button>}
      <Button onClick={() => setDetailId(null)}>关闭</Button>
    </Space>}>
      {detail.isFetching ? <Spin /> : detail.isError ? <RequestAlert error={detail.error} onRetry={() => void detail.refetch()} /> : detail.data && <Descriptions column={1} size="small" items={[
        { key: 'code', label: '运营编号', children: detail.data.assetCode },
        { key: 'name', label: '设备名称', children: detail.data.displayName },
        { key: 'terminalType', label: '终端类型', children: terminalName(detail.data.terminalType) },
        { key: 'id', label: '设备 ID', children: <Typography.Text copyable style={{ overflowWrap: 'anywhere' }}>{detail.data.deviceId}</Typography.Text> },
        { key: 'status', label: '设备状态', children: <Status value={detail.data.status} /> },
        { key: 'created', label: '登记时间', children: date(detail.data.createdAt) },
        { key: 'updated', label: '更新时间', children: date(detail.data.updatedAt) },
        { key: 'revision', label: '版本号', children: detail.data.revision },
        { key:'paired',label:'配对状态',children:detail.data.paired?'已配对':'未配对' },
        { key:'pairedAt',label:'当前配对时间',children:detail.data.pairedAt===null?'—':date(detail.data.pairedAt) },
        { key:'lastPaired',label:'最近配对',children:detail.data.lastPairedAt===null?'—':date(detail.data.lastPairedAt) },
        { key:'lastRevoked',label:'最近撤销',children:detail.data.lastRevokedAt===null?'—':date(detail.data.lastRevokedAt) },
        { key:'expires',label:'配对码有效期',children:detail.data.pairingCodeExpiresAt===null?'无有效配对码':date(detail.data.pairingCodeExpiresAt) },
        ...(!detail.data.pairingAvailable?[{key:'pairingUnavailable',label:'配对服务',children:'当前环境未开放配对'}]:[]),
      ]} />}
    </Modal>
    <Modal title="一次性配对码" open={issuedCode!==null} onCancel={()=>setIssuedCode(null)} footer={<Button type="primary" onClick={()=>setIssuedCode(null)}>关闭</Button>} destroyOnHidden>
      {issuedCode&&<Space orientation="vertical"><Typography.Title level={3} copyable>{issuedCode.pairingCode}</Typography.Title><Typography.Text>有效至：{date(issuedCode.expiresAt)}</Typography.Text><Typography.Text type="secondary">仅此次显示，请交给现场设备使用。关闭后无法再次查看。</Typography.Text></Space>}
    </Modal>
  </div>
}
