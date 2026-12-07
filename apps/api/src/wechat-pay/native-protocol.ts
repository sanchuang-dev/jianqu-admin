import { createDecipheriv, randomBytes, sign, verify, type KeyObject } from 'node:crypto'
import { z } from 'zod'
import { echoEvidenceSchema, type EchoEvidence } from '@starter/contracts'

// PAY-01: protocol-only boundary. No environment enablement, order mutation or
// settlement is performed here. A signed code URL is NOT proof of payment.
const origin = 'https://api.mch.weixin.qq.com'
const nativePath = '/v3/pay/transactions/native'
const tradeNo = z.string().regex(/^[A-Za-z0-9_-]{6,32}$/)
const cents = z.number().int().positive().max(100_000_000)
const successSchema = z.object({
  appid: z.string(), mchid: z.string(), out_trade_no: tradeNo,
  transaction_id: z.string().regex(/^[0-9]{6,64}$/),
  trade_type: z.literal('NATIVE'), trade_state: z.literal('SUCCESS'),
  success_time: z.string().datetime({ offset: true }),
  amount: z.object({ total: cents, currency: z.literal('CNY') }),
})
const noticeSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  event_type: z.literal('TRANSACTION.SUCCESS'),
  resource_type: z.literal('encrypt-resource'),
  resource: z.object({
    algorithm: z.literal('AEAD_AES_256_GCM'), original_type: z.literal('transaction'),
    nonce: z.string(), associated_data: z.string().optional(),
    ciphertext: z.string().min(24).max(128_000),
  }),
})
export type NativeCredentials = {
  appId: string
  mchid: string
  merchantSerial: string
  merchantPrivateKey: KeyObject
  trust: ReadonlyMap<string, KeyObject>
  apiV3Key: Buffer
  notifyUrl: string
}
export type NativeOrder = { outTradeNo: string; amountCents: number }
export type NativePaidEvidence = {
  outTradeNo: string; transactionId: string; amountCents: number; paidAt: number
}
type Uncertain = { kind: 'uncertain' }
const uncertain: Uncertain = { kind: 'uncertain' }
const missingOrder = Symbol('verified-order-not-exist')

function validate(c: NativeCredentials) {
  if (!/^wx[A-Za-z0-9]+$/.test(c.appId) || !/^[0-9]{6,32}$/.test(c.mchid) ||
      !/^[0-9A-Fa-f]{1,128}$/.test(c.merchantSerial) ||
      c.merchantPrivateKey.type !== 'private' || c.merchantPrivateKey.asymmetricKeyType !== 'rsa' ||
      c.apiV3Key.length !== 32 || c.trust.size === 0) throw new Error('Invalid WeChat credentials')
  const url = new URL(c.notifyUrl)
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.search) throw new Error('Invalid WeChat notify URL')
}

export function stableNativeTradeNo(intentId: string): string {
  return tradeNo.parse(z.uuid().parse(intentId).replaceAll('-', '').toLowerCase())
}

function authorization(c: NativeCredentials, method: string, path: string, body: string, now: number) {
  const timestamp = String(Math.floor(now / 1000))
  const nonce = randomBytes(16).toString('hex')
  const message = [method, path, timestamp, nonce, body, ''].join('\n')
  const signature = sign('sha256', Buffer.from(message), c.merchantPrivateKey).toString('base64')
  return 'WECHATPAY2-SHA256-RSA2048 mchid="' + c.mchid + '",nonce_str="' + nonce +
    '",signature="' + signature + '",timestamp="' + timestamp + '",serial_no="' + c.merchantSerial + '"'
}

function verified(c: NativeCredentials, headers: Headers, raw: Buffer, now: number): boolean {
  const ts = headers.get('Wechatpay-Timestamp') ?? ''
  const nonce = headers.get('Wechatpay-Nonce') ?? ''
  const serial = headers.get('Wechatpay-Serial') ?? ''
  const signature = headers.get('Wechatpay-Signature') ?? ''
  const key = c.trust.get(serial)
  if (!key || !/^[0-9]{1,12}$/.test(ts) || Math.abs(Math.floor(now / 1000) - Number(ts)) > 300 ||
      !nonce || nonce.includes('\n') || !/^[A-Za-z0-9+/]+={0,2}$/.test(signature)) return false
  try {
    return verify('sha256', Buffer.concat([Buffer.from(ts + '\n' + nonce + '\n'), raw, Buffer.from('\n')]), key, Buffer.from(signature, 'base64'))
  } catch { return false }
}

function paid(c: NativeCredentials, data: unknown): NativePaidEvidence | null {
  const result = successSchema.safeParse(data)
  if (!result.success) return null
  const t = result.data
  if (t.appid !== c.appId || t.mchid !== c.mchid) return null
  const paidAt = Date.parse(t.success_time)
  if (!Number.isSafeInteger(paidAt) || paidAt <= 0) return null
  return { outTradeNo: t.out_trade_no, transactionId: t.transaction_id, amountCents: t.amount.total, paidAt }
}

async function readBounded(response: Response): Promise<Buffer> {
  const reader = response.body?.getReader()
  if (!reader) return Buffer.alloc(0)
  const chunks: Buffer[] = []
  let total = 0
  try {
    for (;;) {
      const part = await reader.read()
      if (part.done) return Buffer.concat(chunks)
      total += part.value.length
      if (total > 128_000) { await reader.cancel(); throw new Error('oversized response') }
      chunks.push(Buffer.from(part.value))
    }
  } finally { reader.releaseLock() }
}

export class NativeProtocol {
  constructor(private readonly credentials: NativeCredentials, private readonly fetcher: typeof fetch = fetch, private readonly clock = Date.now, readonly credentialVersion: string | null = null) {
    validate(credentials)
  }

  merchantMatches(appId: string | null, mchid: string | null) {
    return appId === this.credentials.appId && mchid === this.credentials.mchid
  }

  get notifyUrl() { return this.credentials.notifyUrl }

  private async request(method: 'GET' | 'POST', path: string, body = ''): Promise<unknown> {
    const c = this.credentials
    try {
      const response = await this.fetcher(origin + path, {
        method, headers: { Authorization: authorization(c, method, path, body, this.clock()), Accept: 'application/json',
          ...(this.credentialVersion && c.trust.size === 1 ? { 'Wechatpay-Serial': [...c.trust.keys()][0]! } : {}),
          ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}) },
        ...(method === 'POST' ? { body } : {}), redirect: 'error', signal: AbortSignal.timeout(10_000),
      })
      const raw = await readBounded(response)
      // Non-success, untrusted or malformed results remain uncertain. In
      // particular a duplicate merchant number is not permission to mint a new one.
      if (!verified(c, response.headers, raw, this.clock())) return undefined
      const parsed = JSON.parse(raw.toString('utf8')) as unknown
      if (!response.ok) {
        if (method === 'GET' && response.status === 404 && z.object({ code: z.literal('ORDER_NOT_EXIST') }).safeParse(parsed).success) return missingOrder
        return undefined
      }
      return parsed
    } catch { return undefined }
  }

  /** Official no-money signature echo; deliberately omit notify_url and never call a payment API. */
  async diagnoseSignature(trustId: string, signal: AbortSignal): Promise<EchoEvidence> {
    const c = this.credentials, path = '/v3/security/echo'
    const echo = randomBytes(16).toString('hex')
    const body = JSON.stringify({ echo_message: echo })
    const timeout = AbortSignal.timeout(5000)
    let httpStatus: number | null = null, requestId: string | null = null
    try {
      const response = await this.fetcher(origin + path, {
        method: 'POST', headers: { Authorization: authorization(c, 'POST', path, body, this.clock()),
          Accept:'application/json', 'Content-Type':'application/json', 'Wechatpay-Serial': trustId },
        body, redirect:'error', signal: AbortSignal.any([signal, timeout]),
      })
      httpStatus = response.status
      const rid = response.headers.get('Request-ID')
      requestId = rid && /^[A-Za-z0-9_-]{1,128}$/.test(rid) ? rid : null
      const raw = await readBounded(response)
      // Even an authentic-looking error string is not trusted without signature verification.
      if (!verified(c, response.headers, raw, this.clock())) return { outcome:'untrusted', httpStatus, code:null, requestId }
      let data: unknown
      try { data = JSON.parse(raw.toString('utf8')) } catch { return { outcome:'unexpected_echo', httpStatus, code:null, requestId } }
      if (!response.ok) {
        const code = z.object({ code: echoEvidenceSchema.shape.code.unwrap() }).safeParse(data)
        return { outcome:'provider_error', httpStatus, code:code.success ? code.data.code : 'OTHER', requestId }
      }
      const accepted = z.object({ echo_message:z.literal(echo) }).safeParse(data).success
      return { outcome:accepted ? 'verified' : 'unexpected_echo', httpStatus, code:null, requestId }
    } catch {
      return { outcome:timeout.aborted ? 'timeout' : 'network_error', httpStatus, code:null, requestId }
    }
  }

  async create(order: NativeOrder & { description: string; expiresAt: number }): Promise<{ kind: 'code'; codeUrl: string } | Uncertain> {
    tradeNo.parse(order.outTradeNo); cents.parse(order.amountCents)
    const description = z.string().min(1).max(127).parse(order.description)
    if (!Number.isSafeInteger(order.expiresAt) || order.expiresAt <= this.clock()) throw new Error('Invalid payment deadline')
    const timeExpire = new Date(order.expiresAt + 8 * 60 * 60 * 1000).toISOString().slice(0, 19) + '+08:00'
    const c = this.credentials
    const body = JSON.stringify({ appid: c.appId, mchid: c.mchid, description,
      out_trade_no: order.outTradeNo, time_expire: timeExpire, notify_url: c.notifyUrl,
      amount: { total: order.amountCents, currency: 'CNY' } })
    const result = z.object({ code_url: z.string().max(2048).regex(/^weixin:\/\/wxpay\/bizpayurl\?[^\s]+$/) }).safeParse(await this.request('POST', nativePath, body))
    return result.success ? { kind: 'code', codeUrl: result.data.code_url } : uncertain
  }

  async query(order: NativeOrder): Promise<{ kind: 'paid'; evidence: NativePaidEvidence } | { kind: 'pending'; state: 'NOTPAY' | 'USERPAYING' } | { kind: 'closed' } | { kind: 'not_found' } | Uncertain> {
    tradeNo.parse(order.outTradeNo); cents.parse(order.amountCents)
    const c = this.credentials
    const path = '/v3/pay/transactions/out-trade-no/' + order.outTradeNo + '?mchid=' + c.mchid
    const result = await this.request('GET', path)
    if (result === missingOrder) return { kind: 'not_found' }
    const evidence = paid(c, result)
    if (evidence && matchesNativeOrder(evidence, order)) return { kind: 'paid', evidence }
    const status = z.object({ appid: z.literal(c.appId), mchid: z.literal(c.mchid),
      out_trade_no: z.literal(order.outTradeNo), trade_state: z.enum(['NOTPAY', 'USERPAYING', 'CLOSED']),
    }).safeParse(result)
    if (!status.success) return uncertain
    return status.data.trade_state === 'CLOSED' ? { kind: 'closed' } : { kind: 'pending', state: status.data.trade_state }
  }

  // A close acknowledgement alone never permits a local terminal state. The
  // caller must subsequently query this SAME merchant order for CLOSED/SUCCESS.
  async requestClose(order: NativeOrder): Promise<void> {
    tradeNo.parse(order.outTradeNo); cents.parse(order.amountCents)
    await this.request('POST', '/v3/pay/transactions/out-trade-no/' + order.outTradeNo + '/close', JSON.stringify({ mchid: this.credentials.mchid }))
  }

  // A callback is verified on the original bytes before JSON or AEAD decoding.
  // The caller must resolve the stored merchant order independently, then
  // transactionally enforce unique transaction/event IDs and fulfillment.
  decodeNotification(raw: Buffer, headers: Headers): { eventId: string; evidence: NativePaidEvidence } | null {
    const c = this.credentials
    if (raw.length > 128_000 || !verified(c, headers, raw, this.clock())) return null
    try {
      const n = noticeSchema.parse(JSON.parse(raw.toString('utf8')))
      const r = n.resource
      const nonce = Buffer.from(r.nonce)
      const ciphertext = Buffer.from(r.ciphertext, 'base64')
      if (nonce.length !== 12 || ciphertext.length <= 16) return null
      const decipher = createDecipheriv('aes-256-gcm', c.apiV3Key, nonce, { authTagLength: 16 })
      decipher.setAAD(Buffer.from(r.associated_data ?? ''))
      decipher.setAuthTag(ciphertext.subarray(-16))
      const decoded = Buffer.concat([decipher.update(ciphertext.subarray(0, -16)), decipher.final()])
      const evidence = paid(c, JSON.parse(decoded.toString('utf8')))
      return evidence ? { eventId: n.id, evidence } : null
    } catch { return null }
  }

  notification(raw: Buffer, headers: Headers, order: NativeOrder): { eventId: string; evidence: NativePaidEvidence } | null {
    const decoded = this.decodeNotification(raw, headers)
    return decoded && matchesNativeOrder(decoded.evidence, order) ? decoded : null
  }
}

export function matchesNativeOrder(evidence: NativePaidEvidence, order: NativeOrder) {
  return evidence.outTradeNo === order.outTradeNo && evidence.amountCents === order.amountCents
}
