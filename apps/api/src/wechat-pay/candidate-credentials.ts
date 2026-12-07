import { createCipheriv, createDecipheriv, createPrivateKey, createPublicKey, randomBytes, X509Certificate, type KeyObject } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { z } from 'zod'
import { merchantCandidateInputSchema, merchantCandidateMetadataSchema, type MerchantCandidateInput } from '@starter/contracts'

type Binding = { environment: 'TEST' | 'PROD'; deploymentId: string }
const fullInput = merchantCandidateInputSchema.omit({ baseVersion: true }).extend({
  merchantCertificate: z.string().min(1).max(4096),
  merchantPrivateKey: z.string().min(1).max(4096),
  apiV3Key: z.string().regex(/^[!-~]{32}$/),
  trustPem: z.string().min(1).max(4096),
})
const storedSchema = z.object({ input: fullInput, metadata: merchantCandidateMetadataSchema }).strict()
export type StoredCandidate = z.infer<typeof storedSchema>

export class CandidateFieldError extends Error {
  constructor(public readonly field: string, message: string) { super(message) }
}

function invalid(field: string, message: string): never {
  throw new CandidateFieldError(field, message)
}

function singlePem(value: string, kinds: readonly string[]) {
  const normalized = value.trim().replaceAll('\r\n', '\n')
  const match = /^-----BEGIN ([A-Z0-9 ]+)-----\n([A-Za-z0-9+/=\n]+)\n-----END \1-----$/.exec(normalized)
  return match && kinds.includes(match[1]!) ? normalized : null
}

function rsa(key: KeyObject) {
  return key.asymmetricKeyType === 'rsa' && (key.asymmetricKeyDetails?.modulusLength ?? 0) >= 2048
}

function certificate(pem: string, field: string, now: number) {
  try {
    const normalized = singlePem(pem, ['CERTIFICATE'])
    if (!normalized) throw new Error()
    const cert = new X509Certificate(normalized)
    const until = Date.parse(cert.validTo), from = Date.parse(cert.validFrom)
    if (!rsa(cert.publicKey) || !Number.isFinite(until) || !Number.isFinite(from)) throw new Error()
    if (now < from || now >= until) invalid(field, '证书尚未生效或已经过期，请重新导入有效证书')
    return { cert, until, serial: cert.serialNumber.toUpperCase() }
  } catch (error) {
    if (error instanceof CandidateFieldError) throw error
    return invalid(field, '请选择有效的 RSA API 证书 PEM 文件')
  }
}

export function validateCandidate(input: MerchantCandidateInput, previous: StoredCandidate | null, version: string, now: number): StoredCandidate {
  // Reuse only within the same merchant identity; a merchant change must submit
  // every credential again. Trust-mode changes require a new trust document.
  const same = previous?.input.mchid === input.mchid && previous.input.appId === input.appId ? previous.input : null
  const sameTrust = same?.trustMode === input.trustMode ? same : null
  const merchantCertificate = input.merchantCertificate ?? same?.merchantCertificate ?? invalid('merchantCertificate', '请导入商户 API 证书')
  const merchantPrivateKey = input.merchantPrivateKey ?? same?.merchantPrivateKey ?? invalid('merchantPrivateKey', '请导入与证书配套的商户私钥')
  const apiV3Key = input.apiV3Key ?? same?.apiV3Key ?? invalid('apiV3Key', '请输入商户平台已设置的 32 字节 APIv3 密钥')
  const trustPem = input.trustPem ?? sameTrust?.trustPem ?? invalid('trustPem', '请导入微信支付公钥或平台证书')
  const merchant = certificate(merchantCertificate, 'merchantCertificate', now)
  try {
    const normalized = singlePem(merchantPrivateKey, ['PRIVATE KEY', 'RSA PRIVATE KEY'])
    if (!normalized) throw new Error()
    const key = createPrivateKey(normalized)
    if (!rsa(key) || !merchant.cert.checkPrivateKey(key)) invalid('merchantPrivateKey', '私钥与商户证书不匹配，请从同一证书包导入')
  } catch (error) {
    if (error instanceof CandidateFieldError) throw error
    invalid('merchantPrivateKey', '请选择未加密的 RSA 商户私钥 PEM 文件')
  }
  if (!/^[!-~]{32}$/.test(apiV3Key)) invalid('apiV3Key', 'APIv3 密钥必须为 32 个可见 ASCII 字符')
  let trustId: string, trustValidUntil: number | null = null
  if (input.trustMode === 'platform_certificate') {
    const trust = certificate(trustPem, 'trustPem', now)
    trustId = trust.serial
    trustValidUntil = trust.until
  } else {
    trustId = input.trustId ?? (input.trustPem ? undefined : sameTrust?.trustId) ?? invalid('trustId', '请输入商户平台显示的微信支付公钥 ID')
    try {
      const normalized = singlePem(trustPem, ['PUBLIC KEY', 'RSA PUBLIC KEY'])
      if (!normalized || !rsa(createPublicKey(normalized))) throw new Error()
    } catch { invalid('trustPem', '请选择有效的微信支付 RSA 公钥 PEM 文件') }
  }
  return storedSchema.parse({
    input: { mchid: input.mchid, appId: input.appId, merchantCertificate, merchantPrivateKey, apiV3Key, trustMode: input.trustMode, trustPem,
      ...(input.trustMode === 'public_key' ? { trustId } : {}) },
    metadata: { version, mchid: input.mchid, appId: input.appId, merchantSerial: merchant.serial, merchantValidUntil: merchant.until,
      trustMode: input.trustMode, trustId, trustValidUntil, savedAt: now },
  })
}

export function readCandidateKey(path: string | null): Buffer | null {
  if (!path || !isAbsolute(path)) return null
  try {
    const stat = statSync(path)
    if (!stat.isFile() || stat.size !== 32 || (process.platform !== 'win32' && (stat.mode & 0o077) !== 0)) return null
    const key = readFileSync(path)
    return key.length === 32 ? key : null
  } catch { return null }
}

function aad(binding: Binding, version: string) {
  return Buffer.from(JSON.stringify(['wechat-native-candidate-v1', binding.environment, binding.deploymentId, version, 'credentialBundle']))
}

export function encryptCandidate(key: Buffer, binding: Binding, candidate: StoredCandidate): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(aad(binding, candidate.metadata.version))
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(candidate), 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64')
}

export function decryptCandidate(key: Buffer, binding: Binding, version: string, envelope: string): StoredCandidate {
  try {
    if (envelope.length > 32768) throw new Error()
    const data = Buffer.from(envelope, 'base64')
    if (data.length <= 28) throw new Error()
    const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12))
    decipher.setAAD(aad(binding, version))
    decipher.setAuthTag(data.subarray(12, 28))
    const candidate = storedSchema.parse(JSON.parse(Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8')))
    if (candidate.metadata.version !== version) throw new Error()
    return candidate
  } catch { throw new Error('Payment candidate unavailable') }
}
