import { App } from 'antd'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Session, VoiceUsageRow } from '@starter/contracts'
import { api } from '../../shared/api'
import { VoiceUsagePage } from './VoiceUsagePage'

const session: Session = {
  user: { id: '01234567-2222-4444-8888-999999999999', username: 'staff', role: 'operator', nickname: null, avatarUrl: null },
  csrfToken: 'a'.repeat(64),
}
const old: VoiceUsageRow = {
  deviceId: '12345678-2222-4444-8888-999999999999', assetCode: 'XN-OLD', displayName: '旧版',
  turns: 3, completed: 1, failed: 1, cancelled: 1, lastAt: 1700000000000,
  ttsCalls: 1, ttsCompleted: 1, ttsChars: 8, pcmBytes: 176400,
  sttCalls: 0, sttBytes: 0, sttFailed: 0, sttCancelled: 0,
}
const recognition: VoiceUsageRow = {
  ...old, deviceId: '23456789-2222-4444-8888-999999999999', assetCode: 'XN-STT', displayName: '仅识别',
  turns: 0, completed: 0, failed: 0, cancelled: 0, ttsCalls: 0, ttsCompleted: 0, ttsChars: 0, pcmBytes: 0,
  sttCalls: 3, sttBytes: 32000, sttFailed: 1, sttCancelled: 1,
}

afterEach(() => vi.restoreAllMocks())

function setup(rows: VoiceUsageRow[]) {
  vi.spyOn(api, 'listVoiceUsage').mockResolvedValue({ rows, total: rows.length })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}><MemoryRouter><App>
    <VoiceUsagePage session={session} />
  </App></MemoryRouter></QueryClientProvider>)
}

it('shows the initial empty state before the first usage report', async () => {
  setup([])
  expect(await screen.findByText('暂无数据')).toBeTruthy()
})

it('distinguishes unmeasured input, STT-only failures and sub-centisecond audio on table and cards', async () => {
  const small = {
    ...old, deviceId: '34567890-2222-4444-8888-999999999999', assetCode: 'XN-TINY', displayName: '短音频',
    sttCalls: 1, sttBytes: 2,
  }
  setup([old, recognition, small])

  const legacy = within(await screen.findByRole('row', { name: /XN-OLD/ }))
  expect(legacy.getByText('未采集')).toBeTruthy()
  expect(legacy.getByText('50.0%')).toBeTruthy()
  const stt = within(screen.getByRole('row', { name: /XN-STT/ }))
  expect(stt.getByText('1.00 秒')).toBeTruthy()
  expect(stt.getByText('调用 3，失败 1，取消 1')).toBeTruthy()
  expect(stt.getByText('—')).toBeTruthy()
  expect(screen.getByText('不足 0.01 秒')).toBeTruthy()

  fireEvent.click(screen.getByText('卡片'))
  expect(await screen.findByText('识别输入 1.00 秒')).toBeTruthy()
  expect(screen.getByText('识别调用 3，失败 1，取消 1')).toBeTruthy()
  expect(screen.getByText('识别时长未采集')).toBeTruthy()
})
