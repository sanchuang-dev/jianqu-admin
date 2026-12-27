import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { deviceSchema, xiaonuanConfigSchema, type TerminalType } from '@starter/contracts'
import { voiceFixture } from './fixtures/voice-http.js'

const root = process.env.STARTER_TEST_DIR
if (!root) throw new Error('Use isolated test runner')
type Fixture = Awaited<ReturnType<typeof voiceFixture>>

async function classify(f: Fixture, terminalType: TerminalType) {
  const url = f.base + '/devices/' + f.identity.deviceId
  const device = deviceSchema.parse(await (await fetch(url, { headers: f.staff })).json())
  const response = await fetch(url, {
    method: 'PUT', headers: { ...f.staff, 'content-type': 'application/json' },
    body: JSON.stringify({ terminalType, revision: device.revision, displayName: device.displayName }),
  })
  expect(response.status).toBe(200)
}

function deviceHeaders(f: Fixture) {
  return { Authorization: 'Bearer ' + f.identity.deviceToken, 'X-Jianqu-Environment': 'TEST' }
}

function config(f: Fixture, headers: Record<string, string> = {}) {
  return fetch(f.base + '/device/v1/xiaonuan/config', { headers: { ...deviceHeaders(f), ...headers } })
}

async function check(f: Fixture, revision: number, enabled: boolean) {
  const before = Date.now()
  const response = await config(f)
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('no-store')
  const data = xiaonuanConfigSchema.parse(await response.json())
  expect(data.serverTime).toBeGreaterThanOrEqual(before - 1)
  expect(data.serverTime).toBeLessThanOrEqual(Date.now() + 1)
  expect(data).toEqual({
    deviceId: f.identity.deviceId, environment: 'TEST', serverTime: data.serverTime, revision,
    voice: { enabled, path: '/api/device/v1/xiaonuan/ws' },
  })
}

it('protects the ESP32 configuration without changing admission or SOS', async () => {
  const f = await voiceFixture(root!, null)
  try {
    const denied = async (status: number, code: string, extra = {}) => {
      const response = await config(f, extra)
      expect(response.status).toBe(status)
      expect(await response.json()).toMatchObject({ error: { code } })
    }
    await denied(401, 'device_credential_invalid', { Authorization: '' })
    await denied(409, 'environment_mismatch', { 'X-Jianqu-Environment': 'PROD' })
    await denied(403, 'forbidden')
    await classify(f, 'android')
    await denied(403, 'forbidden', { 'X-Terminal-Type': 'esp32' })
    const admission = await fetch(f.base + '/device/v1/admission', { headers: deviceHeaders(f) })
    expect(admission.status).toBe(200)
    expect(await admission.json()).toMatchObject({ deviceId: f.identity.deviceId, accessState: 'NOT_RENTED' })
    await classify(f, 'esp32')
    await check(f, 0, false)
    const sos = await fetch(f.base + '/device/v1/sos', {
      method: 'POST', headers: { ...deviceHeaders(f), 'Content-Type': 'application/json' },
      body: JSON.stringify({ eventId: randomUUID(), source: 'screen' }),
    })
    expect(sos.status).toBe(201)
    await f.revoke()
    await denied(403, 'device_credential_revoked')
    await f.disable()
    await denied(403, 'device_disabled')
  } finally { await f.close() }
})

it('keeps time available and resolves the current lease and effective configuration without calling providers', async () => {
  const endpoint = (path: string) => ({ url: 'https://127.0.0.1:1/' + path, key: randomUUID() })
  const f = await voiceFixture(root!, {
    provider: 'local', model: 'private-test', chat: endpoint('chat/completions'), speech: endpoint('speak'),
    transcriptionOptions: [{ id: 'stt', label: 'TEST', transcription: endpoint('transcribe') }],
  })
  try {
    await classify(f, 'esp32')
    const save = async (revision: number, esp32: object) => {
      const response = await fetch(f.base + '/voice/settings', {
        method: 'PUT', headers: { ...f.staff, 'content-type': 'application/json' },
        body: JSON.stringify({
          revision, chatId: 'default', speechId: 'default', transcriptionId: 'stt',
          overrides: { android: { chatId: null }, esp32 },
        }),
      })
      expect(response.status).toBe(200)
    }
    await save(0, {})
    await check(f, 1, false)
    await f.rent()
    await check(f, 1, true)
    await save(1, { speechId: null })
    await check(f, 2, false)
    await save(2, { chatId: null })
    await check(f, 3, false)
    await save(3, { transcriptionId: null })
    await check(f, 4, false)
    await save(4, {})
    await check(f, 5, true)
    expect((await f.db.execute('SELECT * FROM voice_usage')).rows).toHaveLength(0)
  } finally { await f.close() }
})
