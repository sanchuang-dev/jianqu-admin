import { useRef, useState } from 'react'
import { App, Button, Form, Input, InputNumber, Modal, Space, Tag, Typography } from 'antd'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useSearchParams } from 'react-router'
import { rentalPlanCreateSchema, rentalPlanEditSchema, type RentalPlan, type Session } from '@starter/contracts'
import { DataPanel, type PanelColumn, type PanelFilter } from '../../shared/components/DataPanel'
import { PageHeader } from '../../components/PageHeader'
import { api, ApiError, errorMessage, isSessionExpired } from '../../shared/api'
import { RequestAlert, RequestPageError, fieldErrorsFor, hasOnlyFieldErrors, requestFailureTitle, shouldPresentError, useOperationFeedback, useSubmitGuard } from '../../shared/feedback'
import { centsFromYuan, dateTime, initialPlanFilters, initialPlanQuery, planSearchParams, readPlanQuery, toPlanRequest, yuan, type PlanFilters } from './rental-query'

const fields = ['code', 'name', 'termMonths', 'amountCents'] as const
const statusLabels = { draft: '草稿', published: '已上架', retired: '已下架' } as const
const filters: PanelFilter<PlanFilters>[] = [
  { key: 'search', kind: 'text', label: '编号 / 名称', placeholder: '搜索套餐编号或名称' },
  { key: 'status', kind: 'status', label: '状态', options: Object.entries(statusLabels).map(([value, label]) => ({ value, label })) },
]
const columns: PanelColumn<RentalPlan, never>[] = [
  { key: 'code', title: '套餐编号', dataIndex: 'code', width: 150, hideable: false },
  { key: 'name', title: '套餐名称', dataIndex: 'name', width: 200, ellipsis: true },
  { key: 'term', title: '租期', dataIndex: 'termMonths', width: 90, render: (value: number) => value + ' 个月' },
  { key: 'amount', title: '价格', dataIndex: 'amountCents', width: 120, render: yuan },
  { key: 'status', title: '状态', dataIndex: 'status', width: 100, render: (value: RentalPlan['status']) => <Tag>{statusLabels[value]}</Tag> },
  { key: 'test', title: '配置', dataIndex: 'testOnly', width: 110, render: (value: boolean) => <Tag>{value ? '测试配置' : '生产配置'}</Tag> },
  { key: 'version', title: '版本', dataIndex: 'version', width: 80 },
  { key: 'updated', title: '更新时间', dataIndex: 'updatedAt', width: 180, render: dateTime },
]
type Editor = 'new' | RentalPlan
type FormValues = { code: string; name: string; termMonths: number; amountYuan: string }
type SaveCommand = { kind: 'create'; body: { code: string; name: string; termMonths: number; amountCents: number } } | { kind: 'edit'; id: string; body: { name: string; termMonths: number; amountCents: number } }

export function PlansPage({ session }: { session: Session }) {
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const parsed = readPlanQuery(params)
  const query = parsed ?? initialPlanQuery
  const request = toPlanRequest(query)
  const client = useQueryClient()
  const feedback = useOperationFeedback()
  const { modal } = App.useApp()
  const submission = useSubmitGuard()
  const confirmOpen = useRef(false)
  const [editor, setEditor] = useState<Editor | null>(null)
  const [form] = Form.useForm<FormValues>()
  const key = ['account', session.user.id, 'rental-plans'] as const
  const list = useQuery({
    queryKey: [...key, 'list', request.success ? request.data : null],
    enabled: parsed !== null && request.success,
    queryFn: ({ signal }) => {
      if (!request.success) throw new Error('Invalid plan query')
      return api.listRentalPlans(request.data, signal)
    },
  })
  const save = useMutation({
    gcTime: 0,
    mutationFn: (command: SaveCommand) => command.kind === 'create' ? api.createRentalPlan(command.body, session.csrfToken) : api.editRentalPlan(command.id, command.body, session.csrfToken),
    onSuccess: async (_, command) => {
      setEditor(null); form.resetFields(); feedback.success(command.kind === 'create' ? '套餐已创建' : '套餐已保存')
      await client.invalidateQueries({ queryKey: key })
    },
    onError: error => form.setFields(fieldErrorsFor(error, fields).map(field => ({ ...field, name: field.name === 'amountCents' ? 'amountYuan' : field.name }))),
  })
  const status = useMutation({
    mutationFn: ({ row, next }: { row: RentalPlan; next: 'published' | 'retired' }) => api.setRentalPlanStatus(row.planId, next, session.csrfToken),
    onSuccess: async (_, { next }) => { feedback.success(next === 'published' ? '套餐已上架' : '套餐已下架'); await client.invalidateQueries({ queryKey: key }) },
    onError: feedback.failure,
  })
  const admin = session.user.role === 'admin'
  const pending = submission.pending || save.isPending
  function open(row: Editor) {
    if (pending || status.isPending) return
    save.reset(); form.resetFields(); setEditor(row)
    form.setFieldsValue(row === 'new'
      ? { code: '', name: '', termMonths: 1, amountYuan: '180.00' }
      : { code: row.code, name: row.name, termMonths: row.termMonths, amountYuan: (row.amountCents / 100).toFixed(2) })
  }
  function changeStatus(row: RentalPlan, next: 'published' | 'retired') {
    if (!admin || confirmOpen.current || status.isPending) return
    confirmOpen.current = true
    modal.confirm({
      title: next === 'published' ? '上架套餐？' : '下架套餐？',
      content: next === 'published' ? `${row.name} 将对设备开放，价格以服务端快照写入新订单。` : `${row.name} 将不再接受新订单，已有订单和租约不受影响。`,
      okText: next === 'published' ? '上架' : '下架', cancelText: '取消', okButtonProps: { danger: next === 'retired' },
      onOk: () => status.mutateAsync({ row, next }),
      afterClose: () => { confirmOpen.current = false },
    })
  }
  if (list.isError && isSessionExpired(list.error)) return null
  if (list.error instanceof ApiError && list.error.code === 'forbidden') return <RequestPageError error={list.error} onBack={() => navigate('/')} />
  return <div className="page">
    <PageHeader title="租赁套餐" description="服务端定价与上下架。订单冻结价格快照；测试配置不代表商用定价。" />
    {!parsed ? <RequestPageError title="筛选条件无效" error={new ApiError(400, 'invalid_input')} onRetry={() => setParams({}, { replace: true })} /> :
      <DataPanel<RentalPlan, PlanFilters, never> id="rental-plans" label="租赁套餐" rowKey={row => row.planId}
        query={query} initialFilters={initialPlanFilters} filters={filters}
        onQueryChange={next => { const search = planSearchParams(next); if (!search) return false; setParams(search, { replace: true }) }}
        columns={columns}
        data={{ rows: list.data?.rows ?? [], total: list.data?.total ?? 0, loading: list.isFetching, error: list.isError && shouldPresentError(list.error) ? new Error(errorMessage(list.error)) : undefined }}
        errorTitle={requestFailureTitle(list.error)} onRefresh={() => void list.refetch()}
        toolbarExtra={admin ? <Button type="primary" disabled={pending || status.isPending} onClick={() => open('new')}>新建套餐</Button> : undefined}
        pageSizeOptions={[10, 20, 50, 100]}
        renderCard={row => <Space orientation="vertical" size={4}><Space><Typography.Text strong>{row.name}</Typography.Text><Tag>{statusLabels[row.status]}</Tag>{row.testOnly && <Tag>测试配置</Tag>}</Space><Typography.Text type="secondary">{row.termMonths} 个月 · {yuan(row.amountCents)}</Typography.Text></Space>}
        rowActions={row => [
          ...(admin ? [{ key: 'edit', label: '编辑', disabled: pending || status.isPending || row.status === 'retired', onClick: () => open(row) }] : []),
          ...(admin ? [{ key: 'status', label: row.status === 'published' ? '下架' : '上架', danger: row.status === 'published', primary: false, disabled: pending || status.isPending, onClick: () => changeStatus(row, row.status === 'published' ? 'retired' : 'published') }] : []),
        ]} />}
    <Modal title={editor === 'new' ? '新建租赁套餐' : '编辑租赁套餐'} open={editor !== null}
      onCancel={() => { if (!pending) { setEditor(null); form.resetFields(); save.reset() } }}
      confirmLoading={pending} closable={!pending} keyboard={!pending} maskClosable={!pending} cancelButtonProps={{ disabled: pending }}
      okText="保存" cancelText="取消" onOk={() => form.submit()} forceRender>
      {!hasOnlyFieldErrors(save.error, fields) && <RequestAlert error={save.error} />}
      <Form form={form} layout="vertical" disabled={pending} onFinish={values => void submission.run(async () => {
        if (!editor) return
        const amountCents = centsFromYuan(values.amountYuan)
        if (amountCents === null) { form.setFields([{ name: 'amountYuan', errors: ['请输入最多两位小数的金额'] }]); return }
        if (editor === 'new') {
          const result = rentalPlanCreateSchema.safeParse({ code: values.code, name: values.name, termMonths: values.termMonths, amountCents })
          if (!result.success) { form.setFields(result.error.issues.map(issue => ({ name: (issue.path[0] === 'amountCents' ? 'amountYuan' : issue.path[0]) as keyof FormValues, errors: ['输入格式无效'] }))); return }
          await save.mutateAsync({ kind: 'create', body: result.data }).catch(() => undefined)
        } else {
          const result = rentalPlanEditSchema.safeParse({ name: values.name, termMonths: values.termMonths, amountCents })
          if (!result.success) { form.setFields(result.error.issues.map(issue => ({ name: (issue.path[0] === 'amountCents' ? 'amountYuan' : issue.path[0]) as keyof FormValues, errors: ['输入格式无效'] }))); return }
          await save.mutateAsync({ kind: 'edit', id: editor.planId, body: result.data }).catch(() => undefined)
        }
      })}>
        <Form.Item name="code" label="套餐编号" extra="字母或数字开头，可含点、下划线、连字符；创建后不可修改。" rules={[{ required: true, whitespace: true, message: '请输入套餐编号' }]}><Input disabled={editor !== 'new'} maxLength={64} autoComplete="off" /></Form.Item>
        <Form.Item name="name" label="套餐名称" rules={[{ required: true, whitespace: true, message: '请输入套餐名称' }]}><Input maxLength={120} /></Form.Item>
        <Form.Item name="termMonths" label="租期（月）" rules={[{ required: true, message: '请输入租期' }]}><InputNumber min={1} max={24} precision={0} style={{ width: '100%' }} /></Form.Item>
        <Form.Item name="amountYuan" label="价格（元）" extra="仅用于当前测试环境；商用价格与租期政策尚未确认。" rules={[{ required: true, whitespace: true, message: '请输入价格' }]}><Input maxLength={12} autoComplete="off" /></Form.Item>
      </Form>
    </Modal>
  </div>
}
