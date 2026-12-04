import { MemoryRouter } from 'react-router'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { AdminAuthProvider, type AdminAuthState } from '../auth-context'
import { AccountMenu } from './AccountMenu'

function showMenu(overrides: Partial<AdminAuthState> = {}) {
  const onLogout = vi.fn(async () => {})
  const value: AdminAuthState = {
    session: { user: { id: 'account-test', username: 'review-user', role: 'operator', avatarUrl: null, nickname: null }, csrfToken: 'fixture' },
    busy: false,
    error: null,
    onLogout,
    ...overrides,
  }
  render(<AdminAuthProvider value={value}><MemoryRouter><AccountMenu /></MemoryRouter></AdminAuthProvider>)
  return { onLogout, trigger: screen.getByRole('button', { name: '账户菜单：review-user' }) }
}

describe('account dropdown', () => {
  it('opens from the account, displays the role and only logs out when selected', async () => {
    const { onLogout, trigger } = showMenu()
    expect(screen.queryByRole('menuitem', { name: '退出登录' })).toBeNull()
    fireEvent.click(trigger)
    const logout = await screen.findByRole('menuitem', { name: '退出登录' })
    expect(screen.getByRole('menuitem', { name: '运营员' }).getAttribute('aria-disabled')).toBe('true')
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(onLogout).not.toHaveBeenCalled()
    fireEvent.click(logout)
    await waitFor(() => expect(onLogout).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(trigger.getAttribute('aria-expanded')).toBe('false'))
  })

  it('does not reopen while logout is pending', () => {
    const { onLogout, trigger } = showMenu({ busy: true })
    expect((trigger as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(trigger)
    expect(screen.queryByRole('menuitem', { name: '退出登录' })).toBeNull()
    expect(onLogout).not.toHaveBeenCalled()
  })
})
