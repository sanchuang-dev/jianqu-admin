import { useState } from 'react'
import { Button, Form, Input, Modal, Space, Typography } from 'antd'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useSearchParams } from 'react-router'
import { listQuerySchema, recordInputSchema, type RecordInput, type Session } from '@starter/contracts'
import { DataPanel, type PanelColumn } from '../../shared/components/DataPanel'
import { PageHeader } from '../../components/PageHeader'
import { ApiError, errorMessage, isSessionExpired } from '../../shared/api'
import { RequestAlert, RequestPageError, fieldErrorsFor, hasOnlyFieldErrors, requestFailureTitle, shouldPresentError, useDangerConfirm, useOperationFeedback, useSubmitGuard } from '../../shared/feedback'
import { deleteRecord, listRecords, saveRecord, type RecordRow } from './api'

const initialFilters = {}
const fields = ['title', 'description'] as const
const columns: PanelColumn<RecordRow, never>[] = [
  { title: '标题', key: 'title', dataIndex: 'title', hideable: false, ellipsis: true, width: 240 },
  { title: '描述', key: 'description', dataIndex: 'description', ellipsis: true, width: 320 },
  { title: '更新时间', key: 'updatedAt', dataIndex: 'updatedAt', width: 200, render: (value: number) => new Date(value).toLocaleString('zh-CN') },
]

export function RecordsPage({ session }: { session: Session }) {
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const parsed = listQuerySchema.safeParse({ page: params.get('page') ?? '1', pageSize: params.get('pageSize') ?? '20' })
  const { page, pageSize } = parsed.success ? parsed.data : { page: 1, pageSize: 20 }
  const client = useQueryClient()
  const feedback = useOperationFeedback()
  const confirm = useDangerConfirm()
  const submission = useSubmitGuard()
  const key = ['account', session.user.id, 'records'] as const
  const list = useQuery({ queryKey: [...key, page, pageSize], queryFn: ({ signal }) => listRecords(page, pageSize, signal) })
  const [editing, setEditing] = useState<RecordRow | 'new' | null>(null)
  const [form] = Form.useForm<RecordInput>()
  function changePage(next: number, size: number) {
    setParams({ page: String(next), pageSize: String(size) }, { replace: true })
  }
  const save = useMutation({
    mutationFn: (values: RecordInput) => saveRecord(recordInputSchema.parse(values), session.csrfToken, editing && editing !== 'new' ? editing.id : undefined),
    onSuccess: async () => {
      setEditing(null)
      form.resetFields()
      feedback.success('已保存')
      await client.invalidateQueries({ queryKey: key })
    },
    onError: error => form.setFields(fieldErrorsFor(error, fields)),
  })
  const remove = useMutation({
    mutationFn: (id: string) => deleteRecord(id, session.csrfToken),
    onSuccess: async () => {
      if (list.data?.rows.length === 1 && page > 1) changePage(page - 1, pageSize)
      feedback.success('已删除')
      await client.invalidateQueries({ queryKey: key })
    },
    onError: feedback.failure,
  })
  function open(row: RecordRow | 'new') {
    save.reset()
    form.resetFields()
    setEditing(row)
    form.setFieldsValue(row === 'new' ? { title: '', description: '' } : { title: row.title, description: row.description })
  }
  const pending = submission.pending || save.isPending
  if (list.isError && isSessionExpired(list.error)) return null
  if (list.error instanceof ApiError && list.error.code === 'forbidden') {
    return <RequestPageError error={list.error} onBack={() => navigate('/')} />
  }

  return <div className="page">
    <PageHeader title="记录管理" description="管理业务记录" />
    <DataPanel<RecordRow, typeof initialFilters, never> id="records" label="记录列表" rowKey={row => row.id}
      query={{ filters: initialFilters, page, pageSize }} initialFilters={initialFilters} filters={[]}
      onQueryChange={next => changePage(next.page, next.pageSize)}
      data={{ rows: list.data?.rows ?? [], total: list.data?.total ?? 0, loading: list.isFetching, error: list.isError && shouldPresentError(list.error) ? new Error(errorMessage(list.error)) : undefined }}
      errorTitle={requestFailureTitle(list.error)}
      columns={columns} onRefresh={() => void list.refetch()} toolbarExtra={<Button type="primary" onClick={() => open('new')}>新建记录</Button>}
      pageSizeOptions={[10, 20, 50, 100]} renderCard={row => <Space orientation="vertical"><Typography.Text strong>{row.title}</Typography.Text><Typography.Text type="secondary">{row.description}</Typography.Text></Space>}
      rowActions={row => [
        { key: 'edit', label: '编辑', onClick: () => open(row) },
        { key: 'delete', label: '删除', danger: true, disabled: remove.isPending, onClick: () => confirm('删除这条记录？', row.title, () => remove.mutateAsync(row.id)) },
      ]} />
    <Modal title={editing === 'new' ? '新建记录' : '编辑记录'} open={editing !== null}
      onCancel={() => { if (!pending) { setEditing(null); form.resetFields() } }}
      confirmLoading={pending} closable={!pending} cancelButtonProps={{ disabled: pending }} keyboard={!pending} maskClosable={!pending}
      okText="保存" cancelText="取消" onOk={() => form.submit()} forceRender>
      {!hasOnlyFieldErrors(save.error, fields) && <RequestAlert error={save.error} />}
      <Form form={form} layout="vertical" disabled={pending}
        onFinish={values => { void submission.run(() => save.mutateAsync(values).catch(() => undefined)) }}>
        <Form.Item name="title" label="标题" rules={[{ required: true, whitespace: true, message: '请输入标题' }, { max: 160 }]}><Input maxLength={160} /></Form.Item>
        <Form.Item name="description" label="描述" rules={[{ max: 2000 }]}><Input.TextArea rows={4} maxLength={2000} showCount /></Form.Item>
      </Form>
    </Modal>
  </div>
}
