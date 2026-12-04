import { useRef, useState } from 'react'
import { Alert, App, Button, Result } from 'antd'
import { ApiError, errorMessage, isCanceled, isSessionExpired } from '@starter/api-client'

export function shouldPresentError(error: unknown) {
  return error != null && !isCanceled(error) && !isSessionExpired(error)
}

export function fieldErrorsFor<K extends string>(error: unknown, names: readonly K[]) {
  if (!(error instanceof ApiError) || error.code !== 'invalid_input') return []
  return names.flatMap(name => {
    const errors = error.fields.filter(field => field.field === name).map(field => field.message)
    return errors.length ? [{ name, errors }] : []
  })
}

export function hasOnlyFieldErrors<K extends string>(error: unknown, names: readonly K[]) {
  return error instanceof ApiError && error.code === 'invalid_input' && error.fields.length > 0
    && error.fields.every(field => names.some(name => name === field.field))
}

export function requestFailureTitle(error: unknown) {
  if (error instanceof ApiError) {
    if (error.code === 'forbidden') return '没有访问权限'
    if (error.code === 'not_found') return '资源不存在'
    if (error.code === 'network_error') return '网络连接异常'
    if (error.code === 'request_timeout') return '请求超时'
  }
  return '数据加载失败'
}

/** Native Ant Design surfaces, selected by the page's context. */
export function RequestAlert({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  if (!shouldPresentError(error)) return null
  return <Alert type="error" showIcon title={errorMessage(error)}
    action={onRetry ? <Button size="small" onClick={onRetry}>重试</Button> : undefined} />
}

export function RequestPageError({ error, onRetry, onBack, title }: {
  error: unknown; onRetry?: () => void; onBack?: () => void; title?: string
}) {
  if (!shouldPresentError(error)) return null
  const status = error instanceof ApiError && error.code === 'forbidden' ? '403'
    : error instanceof ApiError && error.code === 'not_found' ? '404' : 'error'
  return <Result status={status} title={title ?? requestFailureTitle(error)}
    subTitle={errorMessage(error)}
    extra={status === 'error' && onRetry
      ? <Button onClick={onRetry}>重试</Button>
      : onBack ? <Button onClick={onBack}>返回工作台</Button> : undefined} />
}

export function useOperationFeedback() {
  const { message } = App.useApp()
  return {
    success: (text: string) => { void message.success(text) },
    failure: (error: unknown) => {
      if (shouldPresentError(error)) void message.error(errorMessage(error))
    },
  }
}

/** Synchronous latch prevents double submission before React's next render. */
export function useSubmitGuard() {
  const active = useRef(false)
  const [pending, setPending] = useState(false)
  async function run(work: () => Promise<unknown>) {
    if (active.current) return
    active.current = true
    setPending(true)
    try { await work() }
    finally { active.current = false; setPending(false) }
  }
  return { run, pending }
}

/** Preserve the native modal and its promise-based loading/failure behavior. */
export function useDangerConfirm() {
  const { modal } = App.useApp()
  const open = useRef(false)
  return (title: string, content: string, action: () => Promise<unknown>) => {
    if (open.current) return
    open.current = true
    modal.confirm({
      title, content, okText: '删除', okButtonProps: { danger: true }, cancelText: '取消',
      onOk: action,
      afterClose: () => { open.current = false },
    })
  }
}
