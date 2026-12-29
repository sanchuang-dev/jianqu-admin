import { useEffect } from 'react'
import { Button, Form, Input } from 'antd'
import { adminBrand as brand } from '../app/brand'
import { RequestAlert, fieldErrorsFor, hasOnlyFieldErrors, useSubmitGuard } from '../shared/feedback'
import './login.css'

interface LoginValues {
  username: string
  password: string
}

export interface LoginPageProps {
  busy: boolean
  error: unknown
  onLogin: (values: LoginValues) => Promise<void>
}

const loginFields = ['username', 'password'] as const

function Brand() {
  return <div className="login-brand"><img className="login-brand-mark" src={brand.logoUrl} alt="" /><span>{brand.name}</span></div>
}

export function LoginForm({ busy, error, onLogin }: LoginPageProps) {
  const [form] = Form.useForm<LoginValues>()
  const submission = useSubmitGuard()
  const pending = busy || submission.pending
  useEffect(() => { if (error) form.setFields(fieldErrorsFor(error, loginFields)) }, [error, form])

  async function submit(values: LoginValues) {
    if (busy) return
    await submission.run(() => onLogin(values))
  }

  return <>
    {error != null && !hasOnlyFieldErrors(error, loginFields) && <div className="login-error"><RequestAlert error={error} /></div>}
    <Form form={form} layout="vertical" onFinish={submit} requiredMark={false} disabled={pending} className="login-form">
      <Form.Item name="username" label="用户名" rules={[{ required: true, message: '请输入用户名' }]}>
        <Input autoComplete="username" size="large" placeholder="请输入用户名" maxLength={64} />
      </Form.Item>
      <Form.Item name="password" label="密码" rules={[{ required: true, message: '请输入密码' }]}>
        <Input.Password autoComplete="current-password" size="large" placeholder="请输入密码" maxLength={128} />
      </Form.Item>
      <Button className="login-submit" htmlType="submit" type="primary" size="large" block loading={pending} disabled={pending} aria-label="登录">
        登录
      </Button>
    </Form>
  </>
}

export function LoginPage(props: LoginPageProps) {
  return (
    <main className="login-page">
      <aside className="login-brand-panel" aria-label="应用品牌">
        <Brand />
        <div className="login-brand-content">
          <span className="login-eyebrow">{brand.eyebrow}</span>
          <p className="login-brand-title">{brand.headline}</p>
          <p className="login-brand-description">{brand.description}</p>
        </div>
        <div className="login-brand-footer">{brand.footer}</div>
      </aside>

      <section className="login-workspace" aria-labelledby="login-title">
        <div className="login-mobile-brand"><Brand /></div>
        <div className="login-form-wrap">
          <header className="login-heading">
            <h1 id="login-title">管理后台</h1>
            <p className="login-intro">请使用账户登录。</p>
          </header>
          <LoginForm {...props} />
          <p className="login-account-note">没有账户？请联系系统管理员。</p>
        </div>
        <footer className="login-footer">{brand.name}<span aria-hidden="true">·</span>管理控制台</footer>
      </section>
    </main>
  )
}
