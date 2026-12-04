import { useState } from 'react'
import { App, Button, Form, Input, Modal, Select, Space, Tag, Typography } from 'antd'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router'
import { accountCreateSchema, accountEditSchema, passwordResetSchema, roleLabels, type Account, type AccountCreate, type AccountEdit, type Session } from '@starter/contracts'
import { DataPanel, type PanelColumn, type PanelFilter } from '../../shared/components/DataPanel'
import { UserAvatar } from '../../shared/components/UserAvatar'
import { PageHeader } from '../../components/PageHeader'
import { api, ApiError, errorMessage, isSessionExpired } from '../../shared/api'
import { RequestAlert, RequestPageError, fieldErrorsFor, hasOnlyFieldErrors, requestFailureTitle, shouldPresentError, useOperationFeedback, useSubmitGuard } from '../../shared/feedback'
import { sessionKey } from '../../app/query'

type Filters = { search?: string; role?: Account['role']; status?: 'enabled' | 'disabled' }
type Values = { username: string; nickname?: string; avatarUrl?: string; role: Account['role']; password?: string }
type Editor = { kind: 'create' } | { kind: 'edit' | 'password'; account: Account }
type SaveCommand =
  | { kind: 'create'; body: AccountCreate }
  | { kind: 'edit'; id: string; body: AccountEdit }
  | { kind: 'password'; id: string; password: string }
const initialFilters: Filters = {}
const options = Object.entries(roleLabels).map(([value, label]) => ({ value, label }))
const filters: PanelFilter<Filters>[] = [
  { key: 'search', kind: 'text', label: '账号 / 昵称', placeholder: '搜索账号或昵称' },
  { key: 'role', kind: 'select', label: '角色', options },
  { key: 'status', kind: 'status', label: '状态', options: [{ value: 'enabled', label: '启用' }, { value: 'disabled', label: '停用' }] },
]
const fields = ['username', 'nickname', 'avatarUrl', 'role', 'password'] as const
const date = (value: number | null) => value == null ? '—' : new Date(value).toLocaleString()
const columns: PanelColumn<Account, never>[] = [
  { key: 'username', title: '账号', hideable: false, width: 180, render: (_, row) => <Space><UserAvatar user={row} size={28} /><Typography.Text>{row.username}</Typography.Text></Space> },
  { key: 'nickname', title: '昵称', dataIndex: 'nickname', width: 140, ellipsis: true, render: value => value ?? '—' },
  { key: 'role', title: '角色', dataIndex: 'role', width: 120, render: (value: Account['role']) => roleLabels[value] },
  { key: 'enabled', title: '状态', dataIndex: 'enabled', width: 90, render: value => <Tag color={value ? 'success' : 'default'}>{value ? '启用' : '停用'}</Tag> },
  { key: 'createdAt', title: '创建时间', dataIndex: 'createdAt', width: 175, render: date },
  { key: 'lastLoginAt', title: '最后登录', dataIndex: 'lastLoginAt', width: 175, render: date },
]
export function AccountsPage({ session }: { session: Session }) {
  const navigate = useNavigate()
  const client = useQueryClient()
  const feedback = useOperationFeedback()
  const { modal } = App.useApp()
  const submission = useSubmitGuard()
  const [query, setQuery] = useState({ filters: initialFilters, page: 1, pageSize: 20 })
  const [editor, setEditor] = useState<Editor | null>(null)
  const [editorOpen, setEditorOpen] = useState(false)
  const [form] = Form.useForm<Values>()
  const key = ['account', session.user.id, 'accounts'] as const
  const list = useQuery({ queryKey: [...key, query], queryFn: ({ signal }) => api.listAccounts({ ...query.filters, page: query.page, pageSize: query.pageSize }, signal) })
  const save = useMutation({
    gcTime: 0,
    mutationFn: async (command: SaveCommand) => {
      switch (command.kind) {
        case 'create': return api.createAccount(command.body, session.csrfToken)
        case 'edit': return api.editAccount(command.id, command.body, session.csrfToken)
        case 'password': return api.resetAccountPassword(command.id, command.password, session.csrfToken)
      }
    },
    onSuccess: async (_, command) => {
      const self = command.kind === 'edit' && command.id === session.user.id
      feedback.success('已保存')
      await client.invalidateQueries({ queryKey: key })
      if (self) await client.invalidateQueries({ queryKey: sessionKey })
      setEditorOpen(false)
    },
    onError: error => form.setFields(fieldErrorsFor(error, fields)),
  })
  const status = useMutation({
    mutationFn: (row: Account) => api.setAccountStatus(row.id, !row.enabled, session.csrfToken),
    onSuccess: async () => { feedback.success('状态已更新'); await client.invalidateQueries({ queryKey: key }) },
    onError: feedback.failure,
  })
  function open(next: Editor) {
    if (editor || submission.pending || save.isPending) return
    save.reset()
    form.resetFields()
    setEditor(next)
    setEditorOpen(true)
    form.setFieldsValue(next.kind === 'create' ? { role: 'operator' } : next.kind === 'edit' ? { username: next.account.username, nickname: next.account.nickname ?? '', avatarUrl: next.account.avatarUrl ?? '', role: next.account.role } : {})
  }
  const pending = submission.pending || save.isPending
  const editorBusy = editor !== null || pending
  const editingSelf = editor?.kind === 'edit' && editor.account.id === session.user.id
  if (list.isError && isSessionExpired(list.error)) return null
  if (list.error instanceof ApiError && list.error.code === 'forbidden') return <RequestPageError error={list.error} onBack={() => navigate('/')} />
  return <div className="page">
    <PageHeader title="账户管理" description="管理后台账户、角色和启用状态" />
    <DataPanel<Account, Filters, never> id="accounts" label="账户列表" rowKey={row => row.id}
      query={query} initialFilters={initialFilters} filters={filters}
      onQueryChange={next => setQuery({ filters: next.filters, page: next.page, pageSize: next.pageSize })}
      columns={columns} data={{ rows: list.data?.rows ?? [], total: list.data?.total ?? 0, loading: list.isFetching, error: list.isError && shouldPresentError(list.error) ? new Error(errorMessage(list.error)) : undefined }}
      errorTitle={requestFailureTitle(list.error)} onRefresh={() => void list.refetch()}
      toolbarExtra={<Button type="primary" disabled={editorBusy} onClick={() => open({ kind: 'create' })}>新建账户</Button>}
      pageSizeOptions={[10, 20, 50, 100]} renderCard={row => <Space orientation="vertical"><Space><UserAvatar user={row} />{row.username}</Space><Typography.Text type="secondary">{row.nickname ?? '—'} · {roleLabels[row.role]} · {row.enabled ? '启用' : '停用'}</Typography.Text></Space>}
      rowActions={row => [
        { key: 'edit', label: '编辑', disabled: editorBusy, onClick: () => open({ kind: 'edit', account: row }) },
        { key: 'password', label: '重置密码', disabled: editorBusy || row.id === session.user.id, onClick: () => open({ kind: 'password', account: row }) },
        { key: 'status', label: row.enabled ? '停用' : '启用', danger: row.enabled, primary: false, disabled: editorBusy || row.id === session.user.id || status.isPending, onClick: () => modal.confirm({ title: (row.enabled ? '停用' : '启用') + '账户？', content: row.enabled ? row.username + ' 的全部会话将立即失效。' : row.username + ' 将可以重新登录。', okText: row.enabled ? '停用' : '启用', cancelText: '取消', okButtonProps: { danger: row.enabled }, onOk: () => status.mutateAsync(row) }) },
      ]} />
    <Modal open={editorOpen} title={editor?.kind === 'create' ? '新建账户' : editor?.kind === 'password' ? '重置密码' : '编辑账户'}
      onCancel={() => { if (!pending) setEditorOpen(false) }} afterClose={() => { setEditor(null); form.resetFields(); save.reset() }} confirmLoading={pending} closable={!pending} keyboard={!pending} maskClosable={!pending}
      cancelButtonProps={{ disabled: pending }} okButtonProps={{ disabled: pending, 'aria-label': '保存' }} okText="保存" cancelText="取消" onOk={() => form.submit()} forceRender>
      {!hasOnlyFieldErrors(save.error, fields) && <RequestAlert error={save.error} />}
      <Form form={form} layout="vertical" disabled={pending} onFinish={values => void submission.run(async () => {
        if (!editor) return
        const profile = { nickname: values.nickname?.trim() || null, avatarUrl: values.avatarUrl?.trim() || null, role: values.role }
        function submit(parsed: { success: true; data: SaveCommand } | { success: false; error: { issues: readonly { path: readonly PropertyKey[] }[] } }) {
          if (!parsed.success) {
            form.setFields(parsed.error.issues.map(issue => ({ name: String(issue.path[0]) as keyof Values, errors: ['输入格式无效'] })))
            return
          }
          return save.mutateAsync(parsed.data).catch(() => undefined)
        }
        if (editor.kind === 'create') {
          const result = accountCreateSchema.safeParse({ ...profile, username: values.username, password: values.password })
          await submit(result.success ? { success: true, data: { kind: 'create', body: result.data } } : result)
        } else if (editor.kind === 'edit') {
          const result = accountEditSchema.safeParse(profile)
          await submit(result.success ? { success: true, data: { kind: 'edit', id: editor.account.id, body: result.data } } : result)
        } else {
          const result = passwordResetSchema.safeParse({ password: values.password })
          await submit(result.success ? { success: true, data: { kind: 'password', id: editor.account.id, password: result.data.password } } : result)
        }
      })}>
        {editor?.kind !== 'password' && <>
          <Form.Item name="username" label="账号" rules={[{ required: true, message: '请输入账号' }]}><Input disabled={editor?.kind !== 'create'} autoComplete="off" maxLength={64} /></Form.Item>
          <Form.Item name="nickname" label="昵称"><Input maxLength={80} /></Form.Item>
          <Form.Item name="avatarUrl" label="头像地址"><Input maxLength={2048} placeholder="HTTPS 地址或同源路径" /></Form.Item>
          <Form.Item name="role" label="角色" rules={[{ required: true }]}><Select options={options} disabled={editingSelf} /></Form.Item>
        </>}
        {(editor?.kind === 'create' || editor?.kind === 'password') && <Form.Item name="password" label={editor.kind === 'create' ? '初始密码' : '新密码'} rules={[{ required: true, min: 12, max: 128, message: '请输入 12–128 个字符的密码' }]}><Input.Password autoComplete="new-password" /></Form.Item>}
        {editor?.kind === 'password' && <Typography.Text type="secondary">重置 {editor.account.username} 的密码将撤销其全部会话。</Typography.Text>}
      </Form>
    </Modal>
  </div>
}
