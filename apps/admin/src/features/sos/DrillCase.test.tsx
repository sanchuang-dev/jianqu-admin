import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { DrillRow } from '@starter/contracts'
import { DrillCase } from './DrillCase'

const base: DrillRow = {
  receiptId: '10000000-0000-4000-8000-000000000001', elderId: 'demo-02', stage: 'accepted',
  wifiAt: 10, cellularAt: 20, receivedAt: 10, owner: 'first', acceptedBy: 'first', acceptedAt: 30,
  closedBy: null, closedAt: null, outcome: null, handoffPending: false, version: 2,
  history: [{ action: 'helper_en_route', at: 40, by: 'first' }], position: null,
}

it('prioritizes waiting cases and shows both sources, the original directory and stale phone warning', () => {
  render(<DrillCase row={{ ...base, stage: 'received', owner: null, acceptedBy: null, acceptedAt: null,
    history: [], version: 0, position: { source: 'phone', latitude: 0, longitude: 0, accuracyM: 15, sampledAt: Date.now() - 61000 } }}
    username="first" pending={false} submit={vi.fn()} />)
  for (const text of [/等待已满/, /演练院区乙/, /工牌 Wi-Fi/, /手机蜂窝中继/, /超过 1 分钟/, /楼层护理员/, /指定社工/]) {
    expect(screen.getByText(text)).toBeTruthy()
  }
  expect(screen.getByRole('button', { name: '确认接警' })).toBeTruthy()
  expect(screen.queryByText('记录进展')).toBeNull()
})

it('retains the owner through handoff and requires actual contact before closure', async () => {
  const submit = vi.fn().mockResolvedValue(undefined)
  const row = { ...base, handoffPending: true }
  const view = (username: string, receipt: DrillRow) =>
    <DrillCase row={receipt} username={username} pending={false} submit={submit} />
  const { rerender } = render(view('first', row))
  expect(screen.getByText('撤回交班')).toBeTruthy()
  expect(screen.queryByText('演练完成')).toBeNull()
  rerender(view('second', row))
  expect(screen.queryByText('记录进展')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '确认接班' }))
  fireEvent.click(await screen.findByRole('button', { name: /OK|确\s*定/ }))
  expect(submit).toHaveBeenCalledWith({ id: row.receiptId, step: { action: 'takeover', version: 2 } })
  const verified: DrillRow = { ...base, owner: 'second', version: 4, history: [...base.history,
    { action: 'takeover', by: 'second', at: 41 }, { action: 'elder_reached', by: 'second', at: 42 }] }
  rerender(view('first', verified))
  expect(screen.queryByText('核实误触')).toBeNull()
  rerender(view('second', verified))
  expect(screen.getByText('演练完成')).toBeTruthy()
  expect(screen.getByText('核实误触')).toBeTruthy()
})

it('offers explicit recovery only when the server reports the original owner is unavailable', () => {
  render(<DrillCase row={{ ...base, ownerUnavailable: true }} username="second" pending={false} submit={vi.fn()} />)
  expect(screen.getByText(/原负责人 first 无接警权限/)).toBeTruthy()
  expect(screen.getByRole('button', { name: '确认接班' })).toBeTruthy()
  expect(screen.queryByText('记录进展')).toBeNull()
})

it('hides expired phone coordinates even when the desk has not refreshed', () => {
  const position = { source: 'phone' as const, latitude: 0, longitude: 0, accuracyM: 5, sampledAt: Date.now() - 600001 }
  render(<DrillCase row={{ ...base, position }} username="first" pending={false} submit={vi.fn()} />)
  expect(screen.getByText(/手机位置已过期/)).toBeTruthy()
  expect(screen.queryByText(/纬度/)).toBeNull()
})
