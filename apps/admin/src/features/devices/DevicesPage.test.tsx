import { App } from 'antd'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Device, Session } from '@starter/contracts'
import { api } from '../../shared/api'
import { DevicesPage } from './DevicesPage'

afterEach(() => vi.restoreAllMocks())

const row: Device = {
  deviceId: '10000000-0000-4000-8000-000000000001', assetCode: 'A-01', displayName: '客厅',
  terminalType: 'android', status: 'enabled', revision: 4, createdAt: 1, updatedAt: 2,
  paired: false, pairedAt: null, lastPairedAt: null, lastRevokedAt: null, pairingCodeExpiresAt: null, pairingAvailable: false,
}
const csrfToken = 'a'.repeat(64)

async function openEditor(role: Session['user']['role']) {
  const session: Session = {
    user: { id: '10000000-0000-4000-8000-000000000002', username: 'staff', role, avatarUrl: null, nickname: null },
    csrfToken,
  }
  vi.spyOn(api, 'listDevices').mockResolvedValue({ rows: [row], total: 1 })
  vi.spyOn(api, 'editDevice').mockResolvedValue(row)
  render(<QueryClientProvider client={new QueryClient()}><MemoryRouter initialEntries={['/devices']}>
    <App><DevicesPage session={session} /></App>
  </MemoryRouter></QueryClientProvider>)
  const device = await screen.findByRole('row', { name: /A-01/ }, { timeout: 10_000 })
  fireEvent.click(within(device).getByRole('button', { name: /编\s*辑/ }))
  return within(await screen.findByRole('dialog'))
}

it('allows an administrator to clear the type with the revision displayed when editing started', async () => {
  const dialog = await openEditor('admin')
  expect(dialog.getByRole('radio', { name: '闺蜜机', checked: true })).toBeTruthy()
  fireEvent.click(dialog.getByRole('radio', { name: '未分类' }))
  fireEvent.click(dialog.getByRole('button', { name: '保存' }))
  await waitFor(() => expect(api.editDevice).toHaveBeenCalledWith(row.deviceId, {
    displayName: row.displayName, revision: row.revision, terminalType: null,
  }, csrfToken))
})

it('keeps the classification out of an operator rename', async () => {
  const dialog = await openEditor('operator')
  expect(dialog.queryByRole('radio')).toBeNull()
  fireEvent.change(dialog.getByLabelText('设备名称'), { target: { value: '卧室' } })
  fireEvent.click(dialog.getByRole('button', { name: '保存' }))
  await waitFor(() => expect(api.editDevice).toHaveBeenCalledWith(row.deviceId, {
    displayName: '卧室', revision: row.revision,
  }, csrfToken))
})
