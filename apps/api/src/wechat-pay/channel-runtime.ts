import { createPrivateKey, createPublicKey, X509Certificate } from 'node:crypto'
import { and, desc, eq, isNotNull, sql } from 'drizzle-orm'
import { paymentRuntimeSchema, remoteDiagnosisSchema, type PaymentRuntime } from '@starter/contracts'
import type { Config } from '../config.js'
import type { Database } from '../db/client.js'
import { paymentCandidates, paymentDiagnosis, paymentIntents, paymentRuntime } from '../db/schema.js'
import { decryptCandidate, readCandidateKey, type StoredCandidate } from './candidate-credentials.js'
import { localDiagnosis, paymentNotifyUrl } from './candidate-diagnosis.js'
import { NativeProtocol, type NativeCredentials } from './native-protocol.js'

// A fresh, authenticated, version-bound echo and callback probe are required
// for activation/resume, not for settling an existing order.
export const activationEvidenceTtl = 60 * 60 * 1000
export const maxHistoricalVersions = 32
type Intent = typeof paymentIntents.$inferSelect
export function freshDiagnosis(raw: string | null | undefined, version: string, now: number) {
  try {
    const result = remoteDiagnosisSchema.parse(JSON.parse(raw ?? 'null'))
    return result.version === version && result.checkedAt <= now && now - result.checkedAt <= activationEvidenceTtl &&
      result.echo.outcome === 'verified' && result.callback.outcome === 'route_reachable'
  } catch { return false }
}

function credentials(candidate: StoredCandidate, binding: NonNullable<Config['deviceBinding']>): NativeCredentials {
  const { input, metadata } = candidate
  return { appId:input.appId, mchid:input.mchid, merchantSerial:metadata.merchantSerial,
    merchantPrivateKey:createPrivateKey(input.merchantPrivateKey),
    trust:new Map([[metadata.trustId, input.trustMode === 'public_key' ? createPublicKey(input.trustPem) : new X509Certificate(input.trustPem).publicKey]]),
    apiV3Key:Buffer.from(input.apiV3Key,'ascii'), notifyUrl:paymentNotifyUrl(binding.environment) }
}

/** All calls are inside the caller's short connection-gate phase. No network I/O here.
 * Managed and legacy are mutually exclusive. Old versions remain decryptable for
 * exact-version order recovery; no candidate is used merely because it is latest.
 */
export function channelRuntime(db: Database, config: Config, fetcher: typeof fetch) {
  const binding = config.deviceBinding
  const mode = config.managedNative ? 'managed' : config.nativeCredentials ? 'legacy' : 'disabled'
  const deploymentAllowed = mode === 'managed' && config.nativeEnabled && !!binding && !config.rentalTestSimulated && config.environment === 'production'
  const legacy = config.nativeCredentials ? new NativeProtocol(config.nativeCredentials,fetcher) : null
  const row = async () => (await db.select().from(paymentRuntime).where(eq(paymentRuntime.singleton,1)).limit(1))[0]
  const latest = async () => (await db.select().from(paymentCandidates).orderBy(desc(paymentCandidates.sequence)).limit(1))[0]
  async function candidate(version: string): Promise<StoredCandidate | null> {
    const key = readCandidateKey(config.candidateKeyFile)
    if (!key || !binding) return null
    try {
      const [record] = await db.select().from(paymentCandidates).where(eq(paymentCandidates.version,version)).limit(1)
      return record ? decryptCandidate(key,binding,version,record.envelope) : null
    } catch { return null }
    finally { key.fill(0) }
  }
  async function historicalVersions() {
    return (await db.selectDistinct({version:paymentIntents.credentialVersion}).from(paymentIntents)
      .where(and(eq(paymentIntents.channel,'wechat_native'),isNotNull(paymentIntents.credentialVersion))).limit(maxHistoricalVersions+1))
      .flatMap(r=>r.version?[r.version]:[])
  }
  async function snapshot(): Promise<PaymentRuntime> {
    const current=await row(), newest=await latest(), active=current?await candidate(current.version):null
    const [counts]=await db.select({
      pending:sql<number>`count(case when state='pending' then 1 end)`,
      legacy:sql<number>`count(case when credential_version is null then 1 end)`,
    }).from(paymentIntents).where(eq(paymentIntents.channel,'wechat_native'))
    const pending=Number(counts?.pending??0)
    let activationBlock:PaymentRuntime['activationBlock']=null
    const next=newest?await candidate(newest.version):null
    if(!deploymentAllowed) activationBlock='deployment'
    else if(!newest) activationBlock='no_candidate'
    else if(!next || (current&&!active)) activationBlock='storage'
    else if(!localDiagnosis(next).valid) activationBlock='local_invalid'
    else if(Number(counts?.legacy??0)>0) activationBlock='legacy_orders'
    else if(active&&(active.input.mchid!==next.input.mchid||active.input.appId!==next.input.appId)) activationBlock='merchant_changed'
    else if(current?.version!==next.metadata.version&&pending>0) activationBlock='pending_orders'
    else {
      const versions=await historicalVersions()
      if(new Set([...versions,next.metadata.version]).size>maxHistoricalVersions) activationBlock='history_limit'
      else {
        const [diagnosis]=await db.select().from(paymentDiagnosis).where(eq(paymentDiagnosis.singleton,1)).limit(1)
        if(!diagnosis || diagnosis.version!==next.metadata.version || !freshDiagnosis(diagnosis.result,next.metadata.version,Date.now())) activationBlock='diagnosis_required'
      }
    }
    const accepting=mode==='legacy' ? Boolean(legacy&&config.nativeEnabled&&!current) :
      Boolean(deploymentAllowed&&current?.accepting&&active&&localDiagnosis(active).valid)
    return paymentRuntimeSchema.parse({mode,deploymentAllowed,activeVersion:current?.version??null,
      activeMerchant:active?{mchid:active.input.mchid,appId:active.input.appId}:config.nativeCredentials?{mchid:config.nativeCredentials.mchid,appId:config.nativeCredentials.appId}:null,
      revision:current?.revision??0,accepting,requestedEnabled:current?.accepting??(mode==='legacy'&&config.nativeEnabled),pending,candidateVersion:newest?.version??null,activationBlock})
  }
  async function protocolForVersion(version:string|null,trustId?:string) {
    if(mode==='legacy') return version===null && !(await row()) ? legacy : null
    if(mode!=='managed'||!binding||!version) return null
    const stored=await candidate(version)
    if(!stored||(trustId!==undefined&&stored.metadata.trustId!==trustId))return null
    try{return new NativeProtocol(credentials(stored,binding),fetcher,Date.now,version)}catch{return null}
  }
  async function orderProtocol(intent:Intent) {
    return protocolForVersion(intent.credentialVersion)
  }
  async function newOrderContext() {
    if(mode==='legacy') return config.nativeEnabled&&config.nativeCredentials&&!(await row())?
      {appId:config.nativeCredentials.appId,mchid:config.nativeCredentials.mchid,credentialVersion:null}:null
    if(!deploymentAllowed)return null
    const current=await row()
    if(!current?.accepting)return null
    const stored=await candidate(current.version)
    return stored&&localDiagnosis(stored).valid?{appId:stored.input.appId,mchid:stored.input.mchid,credentialVersion:current.version}:null
  }
  async function maySubmit(version:string|null) {
    const context=await newOrderContext()
    return !!context&&context.credentialVersion===version
  }
  async function notificationProtocols(trustId:string) {
    if(mode==='legacy')return legacy&&!(await row())?[legacy]:[]
    if(mode!=='managed'||!/^[A-Za-z0-9_]{1,128}$/.test(trustId))return []
    const current=await row()
    if(!current)return []
    const versions=[...new Set([current.version,...await historicalVersions()])]
    if(versions.length>maxHistoricalVersions)return []
    const protocols:NativeProtocol[]=[]
    for(const version of versions){const protocol=await protocolForVersion(version,trustId);if(protocol)protocols.push(protocol)}
    return protocols
  }
  async function maySimulate() {
    if(mode!=='disabled'||await row())return false
    const [pending]=await db.select({id:paymentIntents.id}).from(paymentIntents).where(and(eq(paymentIntents.channel,'wechat_native'),eq(paymentIntents.state,'pending'))).limit(1)
    return !pending
  }
  return {mode,snapshot,newOrderContext,maySubmit,orderProtocol,notificationProtocols,maySimulate}
}
export type ChannelRuntime = ReturnType<typeof channelRuntime>
