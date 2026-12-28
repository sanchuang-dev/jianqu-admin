import { App } from 'antd'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Session, VoiceSettings } from '@starter/contracts'
import { api, ApiError, errorMessage } from '../../shared/api'
import { VoiceSettingsPage } from './VoiceSettingsPage'

const settings: VoiceSettings = {
  revision: 3, chatId: 'chat-a', speechId: 'speech-a',
  chats: [{ id: 'chat-a', label: '本地对话', provider: 'local', model: 'test-only' }],
  speeches: [{ id: 'speech-a', label: '合成甲' }, { id: 'speech-b', label: '合成乙' }],
}
const csrfToken = 'a'.repeat(64)

function setup(data = settings, role: 'admin' | 'operator' = 'admin') {
  const session: Session = {
    user: { id: '64567890-2222-4444-8888-999999999999', username: 'staff', role, nickname: null, avatarUrl: null },
    csrfToken,
  }
  const read = vi.spyOn(api, 'getVoiceSettings').mockResolvedValue(data)
  const save = vi.spyOn(api, 'saveVoiceSettings').mockImplementation(async input =>
    ({ ...data, ...input, revision: input.revision + 1 }))
  const probe = vi.spyOn(api, 'probeVoiceService').mockResolvedValue({ reachable: true, elapsedMs: 12 })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}><MemoryRouter><App>
    <VoiceSettingsPage session={session} />
  </App></MemoryRouter></QueryClientProvider>)
  return { read, save, probe }
}

afterEach(() => vi.restoreAllMocks())

describe('voice service settings', () => {
  it('does not request the service catalog as an operator', async () => {
    const { read } = setup(settings, 'operator')
    expect(await screen.findByText('没有访问权限')).toBeTruthy()
    expect(read).not.toHaveBeenCalled()
  })

  it('shows the configuration prerequisite without fake controls', async () => {
    setup({ revision: 0, chats: [], speeches: [], chatId: null, speechId: null })
    await screen.findByText(/VOICE_CONFIG_FILE/)
    expect(screen.queryByRole('radio')).toBeNull()
    expect(screen.queryByRole('button', { name: '保存配置' })).toBeNull()
  })

  it('warns about device restrictions before activating an external chat model', async () => {
    const { save } = setup({ ...settings,
      chats: [{ id: 'chat-a', provider: 'openai-compatible', label: '外部对话', model: 'test' }] })
    await screen.findByText(/仅允许工作机推理/)
    expect(screen.queryByRole('button', { name: '检测对话连接' })).toBeNull()
    expect(save).not.toHaveBeenCalled()
  })

  it('keeps probes separate from activation and clears results on selection change', async () => {
    const { save, probe } = setup()
    await screen.findByText('合成乙')
    expect(screen.queryByText('语音识别')).toBeNull()
    fireEvent.click(await screen.findByRole('button', { name: '检测合成连接' }))
    await screen.findByText(/HTTPS 连接成功/)
    expect(probe).toHaveBeenCalledExactlyOnceWith({ kind: 'speech', id: 'speech-a' }, csrfToken)
    fireEvent.click(screen.getByRole('radio', { name: '合成乙' }))
    await waitFor(() => expect(screen.queryByText(/HTTPS 连接成功/)).toBeNull())
    expect(save).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
    await screen.findByText('语音服务配置已保存')
    expect(save).toHaveBeenCalledExactlyOnceWith({ revision: 3, chatId: 'chat-a', speechId: 'speech-b' }, csrfToken)
    expect(screen.queryByText('尚未保存')).toBeNull()
  })

  it('preserves the current chat service and reloads explicitly on a revision conflict', async () => {
    const { read, save } = setup()
    const conflict = new ApiError(409, 'conflict')
    save.mockRejectedValue(conflict)
    await screen.findByText('合成乙')
    const off = screen.getByRole<HTMLInputElement>('radio', { name: /关闭合成/ })
    fireEvent.click(off)
    await waitFor(() => expect(off.checked).toBe(true))
    await screen.findByText('尚未保存')
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
    await screen.findByText(errorMessage(conflict))
    expect(save).toHaveBeenCalledExactlyOnceWith({ revision: 3, chatId: 'chat-a', speechId: null }, csrfToken)
    expect(screen.getByText('尚未保存')).toBeTruthy()
    read.mockResolvedValue({ ...settings, revision: 4, speechId: 'speech-b' })
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    fireEvent.click(await screen.findByRole('button', { name: '放弃并重新加载' }))
    await waitFor(() => expect(screen.queryByText('尚未保存')).toBeNull())
    expect(screen.getByRole<HTMLInputElement>('radio', { name: /合成乙/ }).checked).toBe(true)
    expect(save).toHaveBeenCalledTimes(1)
  })

  it('keeps unrelated overrides and preserves unsaved choices across terminals', async () => {
    const { save } = setup({ ...settings, overrides: { android: { chatId: null } } })
    await screen.findByText('合成乙')
    fireEvent.click(screen.getByRole('radio', { name: '实体小暖' }))
    expect(screen.getByRole<HTMLInputElement>('radio', { name: /继承默认合成/ }).checked).toBe(true)
    fireEvent.click(screen.getByRole('radio', { name: '合成乙' }))
    fireEvent.click(screen.getByRole('radio', { name: '闺蜜机' }))
    expect(screen.getByRole<HTMLInputElement>('radio', { name: /关闭对话/ }).checked).toBe(true)
    fireEvent.click(screen.getByRole('radio', { name: '实体小暖' }))
    expect(screen.getByRole<HTMLInputElement>('radio', { name: '合成乙' }).checked).toBe(true)
    expect(save).not.toHaveBeenCalled()
    const submit = screen.getByRole<HTMLButtonElement>('button', { name: '保存配置' })
    await waitFor(() => expect(submit.disabled).toBe(false))
    fireEvent.click(submit)
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.queryByText('尚未保存')).toBeNull())
    expect(save).toHaveBeenCalledExactlyOnceWith({
      revision: 3, chatId: 'chat-a', speechId: 'speech-a',
      overrides: { esp32: { speechId: 'speech-b' }, android: { chatId: null } },
    }, csrfToken)
    expect(screen.getByRole<HTMLInputElement>('radio', { name: /合成乙.*当前配置/ }).checked).toBe(true)
  })

  it('blocks invalid selections on hidden terminals and clears the last override explicitly', async () => {
    const { save } = setup({ ...settings, overrides: { esp32: { speechId: 'missing' } } })
    await screen.findByText('实体小暖 · 语音合成')
    fireEvent.click(screen.getByRole('radio', { name: /关闭对话/ }))
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '保存配置' }).disabled).toBe(true)
    fireEvent.click(screen.getByRole('radio', { name: '实体小暖' }))
    fireEvent.click(screen.getByRole('radio', { name: /继承默认合成/ }))
    await waitFor(() => expect(screen.queryByText('实体小暖 · 语音合成')).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
    await screen.findByText('语音服务配置已保存')
    expect(save).toHaveBeenCalledExactlyOnceWith({
      revision: 3, chatId: null, speechId: 'speech-a', overrides: {},
    }, csrfToken)
  })

  it('starts transcription off when omitted and supports a separate device override and probe', async () => {
    const { save, probe } = setup({
      ...settings, transcriptions: [{ id: 'asr-a', label: '识别甲' }, { id: 'asr-b', label: '识别乙' }],
    })
    await screen.findByText('语音识别')
    expect(screen.getByRole<HTMLInputElement>('radio', { name: /关闭识别/ }).checked).toBe(true)
    expect(screen.queryByRole('button', { name: '检测识别连接' })).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: '识别甲' }))
    await screen.findByText('尚未保存')
    fireEvent.click(screen.getByRole('radio', { name: '实体小暖' }))
    expect(screen.getByRole<HTMLInputElement>('radio', { name: /继承默认识别.*识别甲/ }).checked).toBe(true)
    fireEvent.click(screen.getByRole('radio', { name: '识别乙' }))
    await screen.findByText('默认、实体小暖')
    fireEvent.click(screen.getByRole('button', { name: '检测识别连接' }))
    await screen.findByText(/HTTPS 连接成功/)
    expect(probe).toHaveBeenCalledExactlyOnceWith({ kind: 'transcription', id: 'asr-b' }, csrfToken)
    expect(save).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
    await waitFor(() => expect(save).toHaveBeenCalledExactlyOnceWith({
      revision: 3, chatId: 'chat-a', speechId: 'speech-a', transcriptionId: 'asr-a',
      overrides: { esp32: { transcriptionId: 'asr-b' } },
    }, csrfToken))
  })

  it('lets an admin switch off a retired transcription reference even with no catalog', async () => {
    const { save } = setup({ ...settings, transcriptionId: 'retired' })
    await screen.findByText('默认 · 语音识别')
    fireEvent.click(screen.getByRole('radio', { name: /关闭识别/ }))
    await waitFor(() => expect(screen.queryByText('默认 · 语音识别')).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
    await waitFor(() => expect(save).toHaveBeenCalledExactlyOnceWith({
      revision: 3, chatId: 'chat-a', speechId: 'speech-a', transcriptionId: null,
    }, csrfToken))
  })
})
