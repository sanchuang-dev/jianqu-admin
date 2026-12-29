import { App } from 'antd'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Session, SosRecord } from '@starter/contracts'
import { api, ApiError, errorMessage } from '../../shared/api'
import { SosPage } from './SosPage'

const pending: SosRecord = {
  receiptId: '01234567-2222-4444-8888-999999999999', deviceId: '12345678-2222-4444-8888-999999999999',
  eventId: '23456789-2222-4444-8888-999999999999', assetCode: 'XN-TEST-01', displayName: '测试设备',
  source: 'screen', receivedAt: 1700000000000, status: 'pending', handledAt: null, handledBy: null,
}
const handled = { ...pending, status: 'handled', handledBy: 'first_admin', handledAt: 1700000001000 } as const

function setup(role: 'admin' | 'operator', search = '', rows: SosRecord[] = [pending], drill = false) {
  const session: Session = {
    user: { id: '34567890-2222-4444-8888-999999999999', username: 'staff', role, nickname: null, avatarUrl: null },
    csrfToken: 'a'.repeat(64),
  }
  const list = vi.spyOn(api, 'listSosEvents').mockResolvedValue({ rows, total: rows.length, ...(drill ? { drillDesk: true as const } : {}) })
  const handle = vi.spyOn(api, 'handleSosEvent').mockResolvedValue(handled)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/xiaonuan/sos' + search]}>
    <App><SosPage session={session} /></App>
  </MemoryRouter></QueryClientProvider>)
  return { list, handle, session }
}

afterEach(() => vi.restoreAllMocks())

describe('SOS management', () => {
  it('keeps drill identity and location out of the ordinary list and loads them only on demand', async () => {
    const desk = vi.spyOn(api, 'drillDesk').mockResolvedValue({
      deviceId: pending.deviceId, assetCode: 'LAB-ONLY', available: true,
      binding: { elderId: 'demo-01', expiresAt: Date.now() + 60000 },
      rows: [{ receiptId: pending.receiptId, elderId: 'demo-01', receivedAt: Date.now(), stage: 'received',
        wifiAt: Date.now(), cellularAt: null, owner: null, handoffPending: false, history: [], version: 0,
        position: null, acceptedAt: null, acceptedBy: null, closedBy: null, closedAt: null, outcome: null }],
    })
    setup('admin', '', [], true)
    // The capability arrives with the first list response. Wait for the header
    // before asking jsdom to compute roles across the full Ant Design table.
    const label = await screen.findByText('TEST 演练席', {}, { timeout: 10000 })
    const open = within(label.closest('header')!).getByRole('button', { name: 'TEST 演练席' })
    expect(desk).not.toHaveBeenCalled()
    fireEvent.click(open)
    await screen.findByText('LAB-ONLY', {}, { timeout: 10000 })
    expect(screen.getAllByText('演练老人 01')).toHaveLength(2)
    expect(screen.getByText('无可用位置')).toBeTruthy()
    const drawer = within(screen.getByRole('dialog'))
    expect(drawer.getByRole('button', { name: '确认接警' })).toBeTruthy()
    expect(drawer.queryByRole('button', { name: '演练完成' })).toBeNull()
  })

  it('shows the initial empty state without a phantom date filter', async () => {
    setup('operator', '', [])
    expect(await screen.findByText('暂无数据')).toBeTruthy()
  })

  it('restores server filters and lets an operator inspect the receipt without writing', async () => {
    const { list, handle } = setup('operator', '?search=XN&source=screen&status=pending&start=2026-12-01&end=2026-12-02')
    await screen.findByText(pending.assetCode)
    expect(list).toHaveBeenCalledWith({
      page: 1, pageSize: 20, search: 'XN', source: 'screen', status: 'pending',
      from: new Date(2026, 11, 1).getTime(), to: new Date(2026, 11, 3).getTime() - 1,
    }, expect.anything())
    expect(screen.getByText(/后台处理不代表已通知联系人/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /详\s*情/ }))
    const detail = within(await screen.findByRole('dialog'))
    expect(detail.getByText(pending.receiptId)).toBeTruthy()
    expect(detail.getByText(pending.eventId)).toBeTruthy()
    expect(screen.queryByRole('button', { name: '标记已处理' })).toBeNull()
    expect(detail.queryByRole('button', { name: '确认标记' })).toBeNull()
    expect(handle).not.toHaveBeenCalled()
  })

  it('refuses an invalid date instead of silently fetching the unfiltered list', async () => {
    const { list } = setup('admin', '?start=2026-02-30')
    expect(await screen.findByText('筛选条件无效')).toBeTruthy()
    expect(list).not.toHaveBeenCalled()
  })

  it('waits for confirmation and displays the actual first handler after refetch', async () => {
    const { list, handle, session } = setup('admin')
    await screen.findByText(pending.assetCode)
    fireEvent.click(screen.getByRole('button', { name: '标记已处理' }))
    expect(handle).not.toHaveBeenCalled()
    list.mockResolvedValue({ rows: [handled], total: 1 })
    fireEvent.click(await screen.findByRole('button', { name: '确认标记' }))
    await screen.findByText(handled.handledBy)
    expect(handle).toHaveBeenCalledExactlyOnceWith(pending.receiptId, session.csrfToken)
    expect(list).toHaveBeenCalledTimes(2)
    await waitFor(() => expect(screen.queryByRole('button', { name: '标记已处理' })).toBeNull())
  })

  it('keeps a failed confirmation visible without automatic retry', async () => {
    const { list, handle } = setup('admin')
    const failure = new ApiError(403, 'forbidden')
    handle.mockRejectedValue(failure)
    await screen.findByText(pending.assetCode)
    fireEvent.click(screen.getByRole('button', { name: '标记已处理' }))
    fireEvent.click(await screen.findByRole('button', { name: '确认标记' }))
    expect(await within(screen.getByRole('dialog')).findByText(errorMessage(failure))).toBeTruthy()
    expect(handle).toHaveBeenCalledTimes(1)
    expect(list).toHaveBeenCalledTimes(1)
  })
})
