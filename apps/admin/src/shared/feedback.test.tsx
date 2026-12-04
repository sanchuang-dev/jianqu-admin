import { describe, expect, it } from 'vitest'
import { ApiError } from '@starter/api-client'
import { fieldErrorsFor, hasOnlyFieldErrors, shouldPresentError, RequestPageError } from './feedback'
import { render, screen } from '@testing-library/react'

describe('admin feedback policy', () => {
  it('maps only known form fields and keeps unknown errors at form level', () => {
    const known = new ApiError(400, 'invalid_input', 'trace', [{ field: 'title', message: '内容过短' }])
    expect(fieldErrorsFor(known, ['title', 'description'])).toEqual([{ name: 'title', errors: ['内容过短'] }])
    expect(hasOnlyFieldErrors(known, ['title'])).toBe(true)
    expect(hasOnlyFieldErrors(known, ['description'])).toBe(false)
  })
  it('does not duplicate canceled or expired-session feedback', () => {
    const abort = new Error('abort')
    abort.name = 'AbortError'
    expect(shouldPresentError(abort)).toBe(false)
    expect(shouldPresentError(new ApiError(401, 'unauthenticated'))).toBe(false)
    expect(shouldPresentError(new ApiError(401, 'invalid_credentials'))).toBe(true)
  })
  it('uses native Result for page-level permission failure', () => {
    render(<RequestPageError error={new ApiError(403, 'forbidden', 'trace')} onBack={() => {}} />)
    expect(screen.getByText('没有访问权限')).toBeTruthy()
    expect(screen.getByText(/请求编号：trace/)).toBeTruthy()
    expect(screen.getByRole('button', { name: '返回工作台' })).toBeTruthy()
  })
})
