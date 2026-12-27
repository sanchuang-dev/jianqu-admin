import { App } from 'antd'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AuditEvent, Session } from '@starter/contracts'
import { api } from '../../shared/api'
import { AuditPage } from './AuditPage'

afterEach(() => vi.restoreAllMocks())

it('reports a failed TLS check separately from the successful execution of the probe', async () => {
  const session: Session = {
    user: { id: '10000000-0000-4000-8000-000000000001', username: 'staff', role: 'admin', avatarUrl: null, nickname: null },
    csrfToken: 'a'.repeat(64),
  }
  const row: AuditEvent = {
    id: '10000000-0000-4000-8000-000000000002', occurredAt: 1700000000000,
    actorId: session.user.id, actorUsername: session.user.username, actorRole: 'admin',
    action: 'voice.probe', outcome: 'success', resourceType: 'voice_settings', resourceId: null,
    requestId: '10000000-0000-4000-8000-000000000003', errorCode: null, details: { kind: 'speech', reachable: false },
  }
  vi.spyOn(api, 'listAuditEvents').mockResolvedValue({ rows: [row], total: 1 })
  render(<QueryClientProvider client={new QueryClient()}><MemoryRouter initialEntries={['/system/audit']}>
    <App><AuditPage session={session} /></App>
  </MemoryRouter></QueryClientProvider>)
  const summary = '语音合成 TLS 探测未通过'
  expect(await screen.findByText(summary)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: /详\s*情/ }))
  expect(within(await screen.findByRole('dialog')).getByText(summary)).toBeTruthy()
})
