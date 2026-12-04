import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Button, Card, Form, Input, Space, Typography } from 'antd'
import { passwordChangeSchema, profileSchema, roleLabels, type Profile, type Session } from '@starter/contracts'
import { PageHeader } from '../../components/PageHeader'
import { UserAvatar } from '../../shared/components/UserAvatar'
import { api } from '../../shared/api'
import { RequestAlert, useOperationFeedback, useSubmitGuard } from '../../shared/feedback'
import { sessionKey } from '../../app/query'

type ProfileValues = { nickname?: string; avatarUrl?: string }
type PasswordValues = { currentPassword: string; password: string; confirm: string }
export function ProfilePage({ session }: { session: Session }) {
  const client = useQueryClient()
  const feedback = useOperationFeedback()
  const profileGuard = useSubmitGuard()
  const passwordGuard = useSubmitGuard()
  const [profileForm] = Form.useForm<ProfileValues>()
  const [passwordForm] = Form.useForm<PasswordValues>()
  const save = useMutation({ gcTime: 0, mutationFn: (body: Profile) => api.updateProfile(body, session.csrfToken), onSuccess: value => { client.setQueryData(sessionKey, value); feedback.success('资料已保存') } })
  const change = useMutation({ gcTime: 0, mutationFn: (values: PasswordValues) => api.changePassword(passwordChangeSchema.parse({ currentPassword: values.currentPassword, password: values.password }), session.csrfToken), onSuccess: async () => {
    passwordForm.resetFields()
    await client.cancelQueries()
    client.removeQueries({ queryKey: ['account'] })
    client.setQueryData(sessionKey, null)
    feedback.success('密码已修改，请重新登录')
  } })
  return <div className="page">
    <PageHeader title="个人资料" description="维护自己的资料与登录密码" />
    <div className="page-stack">
      <Card title="基本资料">
        <Space align="center" style={{ marginBottom: 20 }}><UserAvatar user={session.user} size={48} /><Space orientation="vertical" size={0}><Typography.Text strong>{session.user.username}</Typography.Text><Typography.Text type="secondary">{roleLabels[session.user.role]}</Typography.Text></Space></Space>
        <RequestAlert error={save.error} />
        <Form form={profileForm} layout="vertical" style={{ maxWidth: 480 }} initialValues={{ nickname: session.user.nickname ?? '', avatarUrl: session.user.avatarUrl ?? '' }} disabled={profileGuard.pending}
          onFinish={values => void profileGuard.run(async () => {
            const parsed = profileSchema.safeParse({ nickname: values.nickname?.trim() || null, avatarUrl: values.avatarUrl?.trim() || null })
            if (!parsed.success) { profileForm.setFields(parsed.error.issues.map(issue => ({ name: String(issue.path[0]) as keyof ProfileValues, errors: ['输入格式无效'] }))); return }
            await save.mutateAsync(parsed.data).catch(() => undefined)
          })}>
          <Form.Item name="nickname" label="昵称"><Input maxLength={80} /></Form.Item>
          <Form.Item name="avatarUrl" label="头像地址"><Input maxLength={2048} placeholder="HTTPS 地址或同源路径" /></Form.Item>
          <Button type="primary" htmlType="submit" loading={profileGuard.pending}>保存资料</Button>
        </Form>
      </Card>
      <Card title="修改密码">
        <RequestAlert error={change.error} />
        <Form form={passwordForm} layout="vertical" style={{ maxWidth: 480 }} disabled={passwordGuard.pending} onFinish={values => void passwordGuard.run(() => change.mutateAsync(values).catch(() => undefined))}>
          <Form.Item name="currentPassword" label="当前密码" rules={[{ required: true, max: 128 }]}><Input.Password autoComplete="current-password" /></Form.Item>
          <Form.Item name="password" label="新密码" rules={[{ required: true, min: 12, max: 128 }]}><Input.Password autoComplete="new-password" /></Form.Item>
          <Form.Item name="confirm" label="确认新密码" dependencies={['password']} rules={[{ required: true }, ({ getFieldValue }) => ({ validator: (_, value) => value === getFieldValue('password') ? Promise.resolve() : Promise.reject(new Error('两次密码不一致')) })]}><Input.Password autoComplete="new-password" /></Form.Item>
          <Space wrap><Button type="primary" htmlType="submit" loading={passwordGuard.pending}>修改密码</Button><Typography.Text type="secondary">修改后需重新登录。</Typography.Text></Space>
        </Form>
      </Card>
    </div>
  </div>
}
