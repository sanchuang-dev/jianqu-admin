import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { Device, RuntimeSnapshot, Session } from '@starter/contracts'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { api, ApiError } from '../../shared/api'
import { MiniPairingPage } from './MiniPairingPage'

const operator: Session = {
  user: { id: '10000000-0000-4000-8000-000000000002', username: 'staff', role: 'operator', avatarUrl: null, nickname: null },
  csrfToken: 'a'.repeat(64),
}
const admin: Session = { user: { ...operator.user, role: 'admin' }, csrfToken: operator.csrfToken }
const row: Device = {
  deviceId: '10000000-0000-4000-8000-000000000001', assetCode: 'SAMPLE1', displayName: '小暖',
  terminalType: 'esp32', status: 'enabled', revision: 1, createdAt: 1, updatedAt: 2,
  paired: false, pairedAt: null, lastPairedAt: null, lastRevokedAt: null, pairingCodeExpiresAt: null, pairingAvailable: true,
}
afterEach(() => vi.restoreAllMocks())

function open(session = admin, duration = 90, env = 'TEST', challenge = 'a'.repeat(60) + '9cfd') {
  const expires = Math.floor(Date.now() / 1000) + duration
  vi.spyOn(api, 'runtime').mockResolvedValue({ deploymentEnvironment: env } as RuntimeSnapshot)
  vi.spyOn(api, 'listDevices').mockResolvedValue({
    rows: [row, { ...row, terminalType: 'android' }, { ...row, paired: true }, { ...row, status: 'disabled' }], total: 4,
  })
  const approve = vi.spyOn(api, 'approveMiniPairing')
  const status = vi.spyOn(api, 'getMiniPairingStatus')
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={['/mini#' + challenge + '.' + expires]}>
      <MiniPairingPage session={session} login={{ busy: false, error: null, onLogin: vi.fn() }} />
    </MemoryRouter>
  </QueryClientProvider>)
  return { approve, status, input: { challenge, expires } }
}

async function submit() {
  const radio = await screen.findByRole('radio', { name: /SAMPLE1/ }, { timeout: 5000 })
  const action = screen.getByRole('button', { name: '确认绑定' }) as HTMLButtonElement
  expect(screen.getByText('9CFD')).toBeTruthy()
  expect(action.disabled).toBe(true)
  fireEvent.click(radio)
  expect(action.disabled).toBe(true)
  fireEvent.click(screen.getByRole('checkbox'))
  expect(action.disabled).toBe(false)
  fireEvent.click(action)
}

it('requires explicit selection and matching, and distinguishes authorization from an actual claim', async () => {
  const { approve, status, input } = open()
  approve.mockResolvedValue({ expiresAt: input.expires * 1000 })
  status.mockResolvedValue({ state: 'waiting' })
  await submit()
  await waitFor(() => expect(status).toHaveBeenCalledTimes(1))
  expect(approve).toHaveBeenCalledWith(row.deviceId, input, admin.csrfToken)
  expect(status).toHaveBeenCalledWith(row.deviceId, input, admin.csrfToken, expect.any(AbortSignal))
  expect(screen.getByText('等待设备领取')).toBeTruthy()
  expect(screen.queryByText('绑定成功')).toBeNull()
})

it('does not replay an uncertain POST and verifies the exact receipt instead', async () => {
  const { approve, status } = open()
  approve.mockRejectedValue(new ApiError(0, 'request_timeout'))
  status.mockResolvedValue({ state: 'paired' })
  await submit()
  expect(await screen.findByText('绑定成功')).toBeTruthy()
  expect(screen.getByText(/语音服务是否开通/)).toBeTruthy()
  expect(approve).toHaveBeenCalledTimes(1)
})

it('shows a conflict without reading a different pairing result', async () => {
  const { approve, status } = open()
  approve.mockRejectedValue(new ApiError(409, 'conflict'))
  await submit()
  expect(await screen.findByText('无法重复绑定')).toBeTruthy()
  expect(status).not.toHaveBeenCalled()
})

it.each([
  [operator, 90, 'TEST', '需要管理员权限'],
  [admin, -1, 'TEST', '绑定码已过期'],
  [admin, 90, 'PROD', '当前环境不支持绑定'],
] as const)('never lists or writes devices for ineligible sessions or expired links (%s / %s / %s)', async (session, seconds, environment, expected) => {
  const { approve } = open(session, seconds, environment)
  expect(await screen.findByText(expected)).toBeTruthy()
  expect(api.listDevices).not.toHaveBeenCalled()
  expect(approve).not.toHaveBeenCalled()
})

it('rejects invalid QR payloads before reading admin resources', async () => {
  open(admin, 60, 'TEST', 'short')
  expect(await screen.findByText('重新扫描绑定码')).toBeTruthy()
  expect(api.runtime).not.toHaveBeenCalled()
})
