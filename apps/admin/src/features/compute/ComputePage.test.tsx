import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { App, ConfigProvider } from 'antd'
import { MemoryRouter } from 'react-router'
import type { ComputeNode, Session } from '@starter/contracts'
import { api } from '../../shared/api'
import { ComputePage } from './ComputePage'

const session: Session = {
  user: { id: '10000000-0000-4000-8000-000000000001', role: 'admin', username: 'tester', nickname: null, avatarUrl: null },
  csrfToken: 'c'.repeat(64),
}
const node: ComputeNode = {
  id: '10000000-0000-4000-8000-000000000002', name: '工作机', state: 'approval', generation: 1,
  revision: 3, fingerprint: 'ab'.repeat(32), lastSeenAt: null, port: 19042, ready: false, services: [],
}
const snapshot = { enabled: true, nodes: [node], jobs: [] }
function start() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  render(<MemoryRouter><QueryClientProvider client={client}>
    <ConfigProvider button={{ autoInsertSpace: false }} theme={{ token: { motion: false } }}>
      <App><ComputePage session={session} /></App>
    </ConfigProvider>
  </QueryClientProvider></MemoryRouter>)
  return client
}

afterEach(() => { vi.restoreAllMocks() })

describe('compute resource page', () => {
  it('shows the disabled state without offering registration', async () => {
    vi.spyOn(api, 'computeOverview').mockResolvedValue({ enabled: false, nodes: [], jobs: [] })
    start()
    expect(await screen.findByText('当前环境未启用计算资源')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '接入节点' })).toBeNull()
  })

  it('requires approval of the displayed fingerprint and uses the displayed revision', async () => {
    const read = vi.spyOn(api, 'computeOverview').mockResolvedValue(snapshot)
    const change = vi.spyOn(api, 'changeComputeNode').mockResolvedValue({ ...node, state: 'active', revision: 4 })
    start()
    fireEvent.click(await screen.findByRole('button', { name: '审批' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('ab'.repeat(32))).toBeTruthy()
    expect(change).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: '确认批准' }))
    await waitFor(() => expect(change).toHaveBeenCalledWith(node.id, { action: 'approve', revision: 3 }, session.csrfToken))
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2))
  })

  it('shows a newly issued code once, outside the request caches', async () => {
    vi.spyOn(api, 'computeOverview').mockResolvedValue({ ...snapshot, nodes: [] })
    const create = vi.spyOn(api, 'createComputeNode').mockResolvedValue({
      node: { ...node, state: 'pending', fingerprint: null }, code: 'fixture-once',
    })
    const client = start()
    fireEvent.click(await screen.findByRole('button', { name: '接入节点' }))
    fireEvent.change(await screen.findByLabelText('节点名称'), { target: { value: ' 工作机 ' } })
    fireEvent.click(screen.getByRole('button', { name: '生成接入码' }))
    expect(await screen.findByDisplayValue('fixture-once')).toBeTruthy()
    expect(create).toHaveBeenCalledWith({ name: '工作机' }, session.csrfToken)
    expect(client.getMutationCache().getAll().map(item => item.state.data)).not.toContainEqual(expect.objectContaining({ code: 'fixture-once' }))
    expect(JSON.stringify(client.getQueriesData({ queryKey: ['account'] }))).not.toContain('fixture-once')
    fireEvent.click(screen.getByRole('button', { name: '我已保存' }))
    await waitFor(() => expect(screen.queryByDisplayValue('fixture-once')).toBeNull())
  })
})
