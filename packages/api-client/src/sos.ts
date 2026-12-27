import { deviceEnvironmentSchema, deviceTokenSchema, sosEventSchema, sosReceiptSchema, type SosEvent } from '@starter/contracts'

/** The caller owns retry timing and must persist the event before the first attempt. */
export async function reportSos(device: {
  apiBase: string; deviceId: string; environment: 'TEST' | 'PROD'; token: string
}, event: SosEvent, signal?: AbortSignal) {
  const environment = deviceEnvironmentSchema.parse(device.environment)
  const expected = environment === 'TEST' ? 'https://bcm-api.proto.3cgroup.cn/api' : 'https://bcm-api.3cgroup.cn/api'
  if (device.apiBase !== expected || !deviceTokenSchema.safeParse(device.token).success) throw new Error('Invalid SOS connection')
  const input = sosEventSchema.parse(event)
  const timeout = AbortSignal.timeout(10000)
  const response = await fetch(expected + '/device/v1/sos', {
    method: 'POST', cache: 'no-store', credentials: 'omit', redirect: 'error',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: { 'Content-Type': 'application/json', 'X-Jianqu-Environment': environment, Authorization: 'Bearer ' + device.token },
    body: JSON.stringify(input),
  })
  if (![200, 201].includes(response.status) || !/^application\/json\b/i.test(response.headers.get('content-type') ?? ''))
    throw new Error('SOS not acknowledged: ' + response.status)
  const receipt = sosReceiptSchema.parse(await response.json())
  if (receipt.eventId !== input.eventId || receipt.source !== input.source ||
      receipt.environment !== environment || receipt.deviceId !== device.deviceId)
    throw new Error('Mismatched SOS receipt')
  return receipt
}
