import { createPrivateKey, createPublicKey, X509Certificate } from 'node:crypto'
import { paymentDiagnosisSchema, type PaymentDiagnosis, type CallbackEvidence, type RemoteDiagnosis } from '@starter/contracts'
import { CandidateFieldError, validateCandidate, type StoredCandidate } from './candidate-credentials.js'
import { NativeProtocol } from './native-protocol.js'

const thirtyDays = 30 * 86400000
export const diagnosticCooldown = 30000
export function localDiagnosis(candidate: StoredCandidate, now = Date.now()): PaymentDiagnosis['local'] {
  const meta = candidate.metadata
  const expiry = { merchantExpiring: meta.merchantValidUntil - now <= thirtyDays,
    trustExpiring: meta.trustValidUntil !== null && meta.trustValidUntil - now <= thirtyDays }
  try {
    validateCandidate({ ...candidate.input, baseVersion: meta.version }, null, meta.version, now)
    return { valid: true, field: null, ...expiry }
  } catch (error) {
    const field = error instanceof CandidateFieldError ? error.field : 'configuration'
    return paymentDiagnosisSchema.shape.local.parse({ valid: false, field, ...expiry })
  }
}

// Only canonical deployment URLs may be contacted. No request field may select a host.
export function paymentNotifyUrl(environment: 'TEST' | 'PROD') {
  return (environment === 'TEST' ? 'https://bcm-api.proto.3cgroup.cn' : 'https://bcm-api.3cgroup.cn') + '/api/payments/wechat/notify'
}

async function checkCallback(environment: 'TEST' | 'PROD', fetcher: typeof fetch, signal: AbortSignal): Promise<CallbackEvidence> {
  const timeout = AbortSignal.timeout(5000)
  try {
    const response = await fetcher(paymentNotifyUrl(environment), { method: 'HEAD', redirect: 'error', signal: AbortSignal.any([signal, timeout]) })
    await response.body?.cancel()
    // TLS/HTTP alone is not proof that the exact callback route reaches this app.
    const matches = response.status === 204 && response.headers.get('X-Jianqu-Notify-Probe') === 'v1-' + environment
    return { outcome: matches ? 'route_reachable' : 'https_only', httpStatus: response.status }
  } catch {
    return { outcome: timeout.aborted ? 'timeout' : 'network_error', httpStatus: null }
  }
}

export async function diagnoseCandidate(candidate: StoredCandidate, environment: 'TEST' | 'PROD', fetcher: typeof fetch, signal: AbortSignal): Promise<RemoteDiagnosis> {
  const { input, metadata } = candidate
  const trustKey = input.trustMode === 'public_key' ? createPublicKey(input.trustPem) : new X509Certificate(input.trustPem).publicKey
  const apiV3Key = Buffer.from(input.apiV3Key, 'ascii')
  try {
    const native = new NativeProtocol({ appId: input.appId, mchid: input.mchid, merchantSerial: metadata.merchantSerial,
      merchantPrivateKey: createPrivateKey(input.merchantPrivateKey), trust: new Map([[metadata.trustId, trustKey]]),
      apiV3Key, notifyUrl: paymentNotifyUrl(environment) }, fetcher)
    const [echo, callback] = await Promise.all([native.diagnoseSignature(metadata.trustId, signal), checkCallback(environment, fetcher, signal)])
    return { version: metadata.version, checkedAt: Date.now(), echo, callback }
  } finally { apiV3Key.fill(0) }
}
