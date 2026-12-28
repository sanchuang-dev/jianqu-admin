import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { api } from '../../shared/api'
import { NewModel, Trial } from './LlmDialogs'

const entry = { id: 'f73fb232-64b9-4ae6-b856-6063b18cc174', label: '测试模型', baseUrl: 'https://test.example.com/v1',
  model: 'model/1', verifiedAt: null, inUse: false }
afterEach(() => vi.restoreAllMocks())

it('validates the public endpoint locally and clears the password on save without a trial', async () => {
  const create = vi.spyOn(api, 'createLlm').mockResolvedValue({ id: entry.id })
  const trial = vi.spyOn(api, 'trialLlm')
  const close = vi.fn()
  render(<NewModel csrf="test" close={close} saved={vi.fn()} />)
  const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
  fill('显示名称', entry.label)
  fill('模型 ID', entry.model)
  fill('Base URL', 'https://127.0.0.1')
  fill('API Key', 'example-only')
  expect(screen.getByLabelText('API Key').getAttribute('type')).toBe('password')
  const save = screen.getByRole('button', { name: '保存模型' })
  fireEvent.click(save)
  await screen.findByText(/请填写 HTTPS/)
  expect(create).not.toHaveBeenCalled()
  fill('Base URL', entry.baseUrl + '/')
  fireEvent.click(save)
  await waitFor(() => expect(close).toHaveBeenCalledOnce())
  expect(create).toHaveBeenCalledExactlyOnceWith({ label: entry.label, model: entry.model,
    baseUrl: entry.baseUrl, apiKey: 'example-only' }, 'test')
  expect(screen.queryByDisplayValue('example-only')).toBeNull()
  expect(trial).not.toHaveBeenCalled()
})

it('requires an explicit trial, distinguishes unreported usage and never activates the model', async () => {
  const trial = vi.spyOn(api, 'trialLlm')
    .mockResolvedValueOnce({ answer: '在呢', elapsedMs: 62, usage: { inputTokens: 40, outputTokens: 4 } })
    .mockResolvedValueOnce({ answer: '你好', elapsedMs: 51, usage: null })
  const select = vi.spyOn(api, 'saveVoiceSettings')
  const saved = vi.fn()
  render(<Trial entry={entry} csrf="test" close={vi.fn()} saved={saved} />)
  expect(screen.getByText(/可能产生费用/)).toBeTruthy()
  expect(trial).not.toHaveBeenCalled()
  const send = screen.getByRole('button', { name: '发送一次' })
  fireEvent.click(send)
  await screen.findByText(/输入 40 · 输出 4 Token/)
  fireEvent.change(screen.getByLabelText('试聊内容'), { target: { value: '下一句' } })
  expect(screen.queryByText('在呢')).toBeNull()
  fireEvent.click(send)
  await screen.findByText(/Token 未上报/)
  expect(saved).toHaveBeenCalledTimes(2)
  expect(select).not.toHaveBeenCalled()
})
