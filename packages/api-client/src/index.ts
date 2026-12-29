import { readVoiceStream, type VoiceProgress } from './voice.js'
import {
  computeOverviewSchema, computeCreatedSchema, computeNodeSchema, type ComputeCreate, type ComputeAction,
  drillCloseSchema, drillProgressSchema, type DrillProgress,
  drillAccessSchema, drillBindingSchema, drillDeskSchema, drillRowSchema, drillActions, type DrillAction, type DrillBinding,
  sosListSchema, handledSosRecordSchema, type SosListQuery,
  llmListSchema, llmWrittenSchema, llmResultSchema, type LlmCreate,
  voiceGrantSchema, type VoiceGrantInput,
  voiceSettingsSchema, voiceProbeResultSchema, type VoiceSettingsInput, type VoiceProbeInput,
  voiceUsageListSchema, type VoiceUsageQuery,
  deviceEnrollSchema, xiaonuanConfigSchema, maxTranscriptionBytes, transcriptionResultSchema, voiceTurnSchema, type VoiceTurn,
  paymentChannelStatusSchema, type MerchantCandidateInput, paymentRuntimeSchema, type PaymentRuntimeAction, paymentDiagnosisSchema,
  errorLabel, errorSchema, isServerErrorCode, serverErrors,
  healthSchema, sessionSchema, recordListSchema, recordSchema, runtimeSchema, auditListSchema, type AuditListQuery,
  miniPairingSchema, miniPairingStatusSchema, type MiniPairingInput,
  deviceSchema, deviceListSchema, devicePairingSchema, type DeviceCreate, type DeviceEdit, type DeviceStatus, type DeviceListQuery,
  type FieldError, type RecordInput, type Session, accountSchema, accountListSchema, type AccountListQuery, type AccountCreate, type AccountEdit, type Profile, type PasswordChange,
  rentalPlanSchema, rentalPlanListSchema, rentalOrderSchema, rentalOrderListSchema, rentalLeaseListSchema,
  type RentalPlanCreate, type RentalPlanEdit, type RentalPlanListQuery, type RentalOrderListQuery, type RentalLeaseListQuery,
  appOpsAppSchema, appOpsAppListSchema, appOpsVersionSchema, appOpsVersionListSchema, appOpsDistributionHistorySchema, appOpsListingCandidatesSchema, appOpsFunctionalCategorySchema,appOpsFunctionalCategoryListSchema,type AppOpsFunctionalCategoryInput,
  appOpsTaskSchema,appOpsTaskListSchema,appOpsDeviceDetailSchema,appOpsDeviceStateSchema,type AppOpsTaskCreate,type AppOpsTaskListQuery,appOpsDistributionSchema,appOpsCurrentDistributionSchema,type AppOpsDistributionPublish,
  type AppOpsAppCreate, type AppOpsAppEdit, type AppOpsAppListQuery, type AppOpsVersionListQuery, type AppOpsVersionStatus,
} from '@starter/contracts'

export { reportSos } from './sos.js'

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    public readonly requestId?: string,
    public readonly fields: readonly FieldError[] = [],
  ) {
    super(errorLabel(code))
    this.name = 'ApiError'
  }
}

export function isCanceled(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}
export function isSessionExpired(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401 && error.code === 'unauthenticated'
}
export function errorMessage(error: unknown): string {
  if (!(error instanceof ApiError)) return errorLabel('request_failed')
  return error.requestId ? error.message + '（请求编号：' + error.requestId + '）' : error.message
}

export type Method = 'GET' | 'POST' | 'PUT' | 'DELETE'
export type TransportBody = string | FormData | Uint8Array<ArrayBuffer>
export type TransportRequest = {
  url: string
  method: Method
  headers: Record<string, string>
  body?: TransportBody
  signal: AbortSignal
}
export type TransportResponse = { status: number; body: unknown; requestId?: string }
export type Transport = (request: TransportRequest) => Promise<TransportResponse>
type Parser<T> = { parse(input: unknown): T }
type Options = { method?: Method; body?: unknown; rawBody?: TransportBody; csrf?: string; signal?: AbortSignal; timeoutMs?: number }

function canceled() {
  const error = new Error('Request canceled')
  error.name = 'AbortError'
  return error
}

function parseBody(body: unknown): unknown {
  return typeof body === 'string' ? JSON.parse(body) : body
}

/** Transport owns cancellation of the underlying network task; this deadline
 * also bounds transports that fail to settle. Neither retries nor UI side effects. */
async function send<T>(transport: (request: TransportRequest) => Promise<T>, input: Omit<TransportRequest, 'signal'>, signal: AbortSignal | undefined, timeoutMs: number) {
  if (signal?.aborted) throw canceled()
  const controller = new AbortController()
  let timeout: ReturnType<typeof setTimeout> | undefined
  let cancel = () => {}
  try {
    const interruption = new Promise<never>((_, reject) => {
      cancel = () => { reject(canceled()); controller.abort() }
      signal?.addEventListener('abort', cancel, { once: true })
      timeout = setTimeout(() => {
        reject(new ApiError(0, 'request_timeout'))
        controller.abort()
      }, timeoutMs)
    })
    try {
      return await Promise.race([interruption, transport({ ...input, signal: controller.signal })])
    } catch (error) {
      if (error instanceof ApiError || isCanceled(error)) throw error
      if (signal?.aborted) throw canceled()
      throw new ApiError(0, 'network_error')
    }
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', cancel)
  }
}

function rejectResponse(response: TransportResponse): never {
  const { status, requestId } = response
  let body: unknown
  try { body = parseBody(response.body) } catch { body = null }
  const parsed = errorSchema.safeParse(body)
  const error = parsed.success ? parsed.data.error : undefined
  if (error && isServerErrorCode(error.code) && serverErrors[error.code].status === status) {
    throw new ApiError(status, error.code, error.requestId || requestId, error.code === 'invalid_input' ? error.fields : undefined)
  }
  throw new ApiError(status, 'request_failed', requestId ?? error?.requestId)
}

// Keep device credentials out of the staff cookie/CSRF transport. The adapter
// owns the trusted, environment-bound origin and must not follow redirects.
export type DeviceStreamTransport = (request: TransportRequest & {
  redirect: 'error'; credentials: 'omit'
}) => Promise<Response>

async function deviceJson<T>(transport: DeviceStreamTransport, request: TransportRequest, parse: (body: unknown) => T) {
  const response = await transport({ ...request, redirect: 'error', credentials: 'omit' })
  const requestId = response.headers.get('x-request-id') ?? undefined
  if (response.status !== 200) rejectResponse({ status: response.status, requestId, body: await response.text() })
  if (response.redirected || response.headers.get('content-type')?.split(';')[0] !== 'application/json') {
    throw new ApiError(200, 'invalid_response', requestId)
  }
  try {
    return parse(await response.json())
  } catch (error) {
    if (isCanceled(error)) throw error
    throw new ApiError(200, 'invalid_response', requestId)
  }
}

export async function getXiaonuanConfig(
  transport: DeviceStreamTransport, identity: ReturnType<typeof deviceEnrollSchema.parse>, signal?: AbortSignal,
) {
  if (!deviceEnrollSchema.safeParse(identity).success) throw new ApiError(0, 'device_credential_invalid')
  return send(request => deviceJson(transport, request, body => {
    const data = xiaonuanConfigSchema.parse(body)
    if (data.deviceId !== identity.deviceId || data.environment !== identity.environment) throw new Error('Device mismatch')
    return data
  }), {
    url: '/api/device/v1/xiaonuan/config', method: 'GET',
    headers: {
      'X-Jianqu-Environment': identity.environment, Authorization: 'Bearer ' + identity.deviceToken,
      Accept: 'application/json', 'Cache-Control': 'no-store',
    },
  }, signal, 15000)
}

export async function transcribeVoice(
  transport: DeviceStreamTransport, identity: ReturnType<typeof deviceEnrollSchema.parse>,
  pcm: Uint8Array, signal?: AbortSignal,
) {
  if (!deviceEnrollSchema.safeParse(identity).success) throw new ApiError(0, 'device_credential_invalid')
  if (!pcm.byteLength || pcm.byteLength % 2 || pcm.byteLength > maxTranscriptionBytes) {
    throw new ApiError(0, 'invalid_input')
  }
  return send(request => deviceJson(transport, request, body => transcriptionResultSchema.parse(body).text), {
    url: '/api/device/v1/voice/transcribe', method: 'POST', body: new Uint8Array(pcm),
    headers: {
      'X-Jianqu-Environment': identity.environment, Authorization: 'Bearer ' + identity.deviceToken,
      'X-Sample-Rate': '16000', 'Content-Type': 'application/octet-stream', Accept: 'application/json',
    },
  }, signal, 15000)
}

export async function streamVoiceTurn(
  transport: DeviceStreamTransport, identity: ReturnType<typeof deviceEnrollSchema.parse>, turn: VoiceTurn,
  onProgress: (event: VoiceProgress) => void, signal?: AbortSignal,
) {
  if (!deviceEnrollSchema.safeParse(identity).success) throw new ApiError(0, 'device_credential_invalid')
  const input = voiceTurnSchema.safeParse(turn)
  if (!input.success) throw new ApiError(0, 'invalid_input')
  return send(async request => {
    const response = await transport({ ...request, redirect: 'error', credentials: 'omit' })
    const requestId = response.headers.get('x-request-id') ?? undefined
    if (response.status !== 200) {
      rejectResponse({ status: response.status, requestId, body: await response.text() })
    }
    try {
      const terminal = await readVoiceStream(response, identity, input.data.speak, onProgress, request.signal)
      if (terminal.type === 'error') throw new ApiError(serverErrors[terminal.code].status, terminal.code, requestId)
      return terminal.stats
    } catch (error) {
      if (error instanceof ApiError || isCanceled(error)) throw error
      throw new ApiError(200, 'invalid_response', requestId)
    }
  }, {
    url: '/api/device/v1/voice/turn', method: 'POST', body: JSON.stringify(input.data),
    headers: {
      'X-Jianqu-Environment': identity.environment, Authorization: 'Bearer ' + identity.deviceToken,
      Accept: 'application/x-ndjson', 'Content-Type': 'application/json',
    },
  }, signal, 15000)
}

export function createApiClient(transport: Transport, timeoutMs = 15000) {
  function request<T>(path: string, schema: Parser<T>, options?: Options): Promise<T>
  function request(path: string, schema: null, options?: Options): Promise<void>
  async function request<T>(path: string, schema: Parser<T> | null, options: Options = {}): Promise<T | void> {
    const response = await send(transport, {
      url: '/api' + path,
      method: options.method ?? 'GET',
      headers: {
        ...(options.rawBody !== undefined || options.body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(options.csrf ? { 'X-CSRF-Token': options.csrf } : {}),
      },
      ...(options.rawBody !== undefined ? { body: options.rawBody } : options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    }, options.signal, options.timeoutMs ?? timeoutMs)

    const { status, requestId } = response
    if (status < 200 || status >= 300) {
      rejectResponse(response)
    }
    if (schema === null) {
      if (status !== 204) throw new ApiError(status, 'invalid_response', requestId)
      return
    }
    try { return schema.parse(parseBody(response.body)) }
    catch { throw new ApiError(status, 'invalid_response', requestId) }
  }

  return {
    request,
    computeOverview: (signal?: AbortSignal) => request('/compute', computeOverviewSchema, { signal }),
    createComputeNode: (body: ComputeCreate, csrf: string) => request('/compute/nodes', computeCreatedSchema, { method: 'POST', body, csrf }),
    changeComputeNode: (id: string, body: ComputeAction, csrf: string) =>
      request('/compute/nodes/' + encodeURIComponent(id) + '/action', computeNodeSchema, { method: 'POST', body, csrf }),
    paymentChannelStatus: (signal?: AbortSignal) => request('/rental/payment-channel', paymentChannelStatusSchema, { signal }),
    paymentRuntime: (signal?: AbortSignal) => request('/rental/payment-channel/runtime', paymentRuntimeSchema, { signal }),
    changePaymentRuntime: (body: PaymentRuntimeAction, csrf: string) => request('/rental/payment-channel/runtime', paymentRuntimeSchema, { method:'POST', body, csrf }),
    paymentDiagnosis: (signal?: AbortSignal) => request('/rental/payment-channel/diagnosis', paymentDiagnosisSchema, { signal }),
    runPaymentDiagnosis: (version: string, csrf: string, signal?: AbortSignal) => request('/rental/payment-channel/diagnosis', paymentDiagnosisSchema, { method:'POST', body:{ version }, csrf, signal }),
    saveMerchantCandidate: (body: MerchantCandidateInput, csrf: string) => request('/rental/payment-channel', paymentChannelStatusSchema, { method: 'POST', body, csrf }),
    health: (signal?: AbortSignal) => request('/healthz', healthSchema, { signal }),
    runtime: (signal?: AbortSignal) => request('/system/runtime', runtimeSchema, { signal }),
    listAuditEvents: (query: AuditListQuery, signal?: AbortSignal) => request('/system/audit?' + new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])).toString(), auditListSchema, { signal }),
    async readSession(signal?: AbortSignal): Promise<Session | null> {
      try { return await request('/auth/session', sessionSchema, { signal }) }
      catch (error) { if (isSessionExpired(error)) return null; throw error }
    },
    login: (body: { username: string; password: string }) => request('/auth/login', sessionSchema, { method: 'POST', body }),
    listAccounts: (query: AccountListQuery, signal?: AbortSignal) => request('/accounts?' + new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])).toString(), accountListSchema, { signal }),
    createAccount: (body: AccountCreate, csrf: string) => request('/accounts', accountSchema, { method: 'POST', body, csrf }),
    editAccount: (id: string, body: AccountEdit, csrf: string) => request('/accounts/' + encodeURIComponent(id), accountSchema, { method: 'PUT', body, csrf }),
    setAccountStatus: (id: string, enabled: boolean, csrf: string) => request('/accounts/' + encodeURIComponent(id) + '/status', accountSchema, { method: 'PUT', body: { enabled }, csrf }),
    resetAccountPassword: (id: string, password: string, csrf: string) => request('/accounts/' + encodeURIComponent(id) + '/password', null, { method: 'PUT', body: { password }, csrf }),
    updateProfile: (body: Profile, csrf: string) => request('/auth/profile', sessionSchema, { method: 'PUT', body, csrf }),
    changePassword: (body: PasswordChange, csrf: string) => request('/auth/password', null, { method: 'PUT', body, csrf }),
    logout: (csrf: string) => request('/auth/logout', null, { method: 'POST', csrf }),
    listLlms: (signal?: AbortSignal) => request('/llms', llmListSchema, { signal }),
    createLlm: (body: LlmCreate, csrf: string) => request('/llms', llmWrittenSchema, { method: 'POST', body, csrf }),
    deleteLlm: (id: string, csrf: string) => request('/llms/' + encodeURIComponent(id), llmWrittenSchema, { method: 'DELETE', csrf }),
    trialLlm: (id: string, text: string, csrf: string, signal?: AbortSignal) =>
      request('/llms/' + encodeURIComponent(id) + '/trial', llmResultSchema, { method: 'POST', body: { text }, csrf, signal, timeoutMs: 18000 }),
    getVoiceSettings: (signal?: AbortSignal) => request('/voice/settings', voiceSettingsSchema, { signal }),
    saveVoiceSettings: (body: VoiceSettingsInput, csrf: string) => request('/voice/settings', voiceSettingsSchema, { method: 'PUT', body, csrf }),
    probeVoiceService: (body: VoiceProbeInput, csrf: string) => request('/voice/settings/probe', voiceProbeResultSchema, { method: 'POST', body, csrf }),
    listVoiceUsage: (query: VoiceUsageQuery, signal?: AbortSignal) => request('/voice/usage?' + new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])).toString(), voiceUsageListSchema, { signal }),
    listDevices: (query: DeviceListQuery, signal?: AbortSignal) => request('/devices?' + new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])).toString(), deviceListSchema, { signal }),
    getDevice: (id: string, signal?: AbortSignal) => request('/devices/' + encodeURIComponent(id), deviceSchema, { signal }),
    createDevice: (body: DeviceCreate, csrf: string) => request('/devices', deviceSchema, { method: 'POST', body, csrf }),
    editDevice: (id: string, body: DeviceEdit, csrf: string) => request('/devices/' + encodeURIComponent(id), deviceSchema, { method: 'PUT', body, csrf }),
    setDeviceStatus: (id: string, status: DeviceStatus, csrf: string) => request('/devices/' + encodeURIComponent(id) + '/status', deviceSchema, { method: 'PUT', body: { status }, csrf }),
    issueDevicePairing: (id: string, csrf: string) => request('/devices/' + encodeURIComponent(id) + '/pairing-code', devicePairingSchema, {method:'POST', csrf}),
    approveMiniPairing: (id: string, body: MiniPairingInput, csrf: string) =>
      request('/devices/' + encodeURIComponent(id) + '/mini-pairing', miniPairingSchema, { method: 'POST', body, csrf }),
    getMiniPairingStatus: (id: string, body: MiniPairingInput, csrf: string, signal?: AbortSignal) =>
      request('/devices/' + encodeURIComponent(id) + '/mini-pairing/status', miniPairingStatusSchema, { method: 'POST', body, csrf, signal }),
    revokeDevicePairing: (id: string, csrf: string) => request('/devices/' + encodeURIComponent(id) + '/revoke', null, {method:'POST', csrf}),
    getVoiceGrant: (id: string, signal?: AbortSignal) =>
      request('/devices/' + encodeURIComponent(id) + '/voice-grant', voiceGrantSchema, { signal }),
    setVoiceGrant: (body: VoiceGrantInput, csrf: string) =>
      request('/devices/' + encodeURIComponent(body.deviceId) + '/voice-grant', voiceGrantSchema, { method: 'PUT', body, csrf }),
    getDeviceAppOps: (id:string,signal?:AbortSignal)=>request('/devices/'+encodeURIComponent(id)+'/app-ops',appOpsDeviceDetailSchema,{signal}),
    setDeviceAppOps: (id:string,enabled:boolean,csrf:string)=>request('/devices/'+encodeURIComponent(id)+'/app-ops',appOpsDeviceStateSchema,{method:'PUT',body:{enabled},csrf}),
    listAppOpsDistributions:(deviceId:string,page:number,signal?:AbortSignal)=>request('/devices/'+encodeURIComponent(deviceId)+'/app-ops/distributions?page='+page+'&pageSize=10',appOpsDistributionHistorySchema,{signal}),
    listAppOpsListingCandidates:(page:number,signal?:AbortSignal)=>request('/app-ops/listing-candidates?page='+page+'&pageSize=20',appOpsListingCandidatesSchema,{signal}),
    getCurrentAppOpsDistribution:(deviceId:string,signal?:AbortSignal)=>request('/devices/'+encodeURIComponent(deviceId)+'/app-ops/distribution',appOpsCurrentDistributionSchema,{signal}),
    getAppOpsDistribution:(id:string,signal?:AbortSignal)=>request('/app-ops/distributions/'+encodeURIComponent(id),appOpsDistributionSchema,{signal}),
    publishAppOpsDistribution:(body:AppOpsDistributionPublish,csrf:string)=>request('/app-ops/distributions',appOpsDistributionSchema,{method:'POST',body,csrf}),
    stopAppOpsDistribution:(id:string,csrf:string)=>request('/app-ops/distributions/'+encodeURIComponent(id)+'/stop',appOpsDistributionSchema,{method:'POST',csrf}),
    listAppOpsTasks: (query:AppOpsTaskListQuery,signal?:AbortSignal)=>request('/app-ops/tasks?'+new URLSearchParams(Object.entries(query).filter(([,v])=>v!==undefined).map(([k,v])=>[k,String(v)])).toString(),appOpsTaskListSchema,{signal}),
    createAppOpsTask: (body:AppOpsTaskCreate,csrf:string)=>request('/app-ops/tasks',appOpsTaskSchema,{method:'POST',body,csrf}),
    getAppOpsTask: (id:string,signal?:AbortSignal)=>request('/app-ops/tasks/'+encodeURIComponent(id),appOpsTaskSchema,{signal}),
    stopAppOpsTask: (id:string,csrf:string)=>request('/app-ops/tasks/'+encodeURIComponent(id)+'/stop',appOpsTaskSchema,{method:'POST',csrf}),
    resolveAppOpsTask: (id:string,evidenceNote:string,csrf:string)=>request('/app-ops/tasks/'+encodeURIComponent(id)+'/resolve',appOpsTaskSchema,{method:'POST',body:{evidenceNote},csrf}),
    listAppOpsCategories:(signal?:AbortSignal)=>request('/app-ops/categories',appOpsFunctionalCategoryListSchema,{signal}),
    createAppOpsCategory:(body:AppOpsFunctionalCategoryInput,csrf:string)=>request('/app-ops/categories',appOpsFunctionalCategorySchema,{method:'POST',body,csrf}),
    editAppOpsCategory:(id:string,body:AppOpsFunctionalCategoryInput,csrf:string)=>request('/app-ops/categories/'+encodeURIComponent(id),appOpsFunctionalCategorySchema,{method:'PUT',body,csrf}),
    deleteAppOpsCategory:(id:string,csrf:string)=>request('/app-ops/categories/'+encodeURIComponent(id),null,{method:'DELETE',csrf}),
    listAppOpsApps: (query: AppOpsAppListQuery, signal?: AbortSignal) => request('/app-ops/apps?' + new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])).toString(), appOpsAppListSchema, { signal }),
    createAppOpsApp: (body: AppOpsAppCreate, csrf: string) => request('/app-ops/apps', appOpsAppSchema, { method: 'POST', body, csrf }),
    editAppOpsApp: (id: string, body: AppOpsAppEdit, csrf: string) => request('/app-ops/apps/' + encodeURIComponent(id), appOpsAppSchema, { method: 'PUT', body, csrf }),
    listAppOpsVersions: (id: string, query: AppOpsVersionListQuery, signal?: AbortSignal) => request('/app-ops/apps/' + encodeURIComponent(id) + '/versions?' + new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)])).toString(), appOpsVersionListSchema, { signal }),
    uploadAppOpsVersion: (id: string, file: Blob, csrf: string) => {
      const form = new FormData()
      form.append('file', file)
      return request('/app-ops/apps/' + encodeURIComponent(id) + '/versions', appOpsVersionSchema, { method: 'POST', rawBody: form, csrf, timeoutMs: 15 * 60 * 1000 })
    },
    setAppOpsVersionStatus: (id: string, status: AppOpsVersionStatus, csrf: string) => request('/app-ops/versions/' + encodeURIComponent(id) + '/status', appOpsVersionSchema, { method: 'PUT', body: { status }, csrf }),
    updateAppOpsDistribution: (id: string, body: { listed: boolean; currentVersionId: string | null; requireUnlisted?:true }, csrf: string) => request('/app-ops/apps/' + encodeURIComponent(id) + '/distribution', appOpsAppSchema, { method: 'PUT', body, csrf }),
    listRentalPlans: (query: RentalPlanListQuery, signal?: AbortSignal) => request('/rental/plans?' + new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])).toString(), rentalPlanListSchema, { signal }),
    createRentalPlan: (body: RentalPlanCreate, csrf: string) => request('/rental/plans', rentalPlanSchema, { method: 'POST', body, csrf }),
    editRentalPlan: (id: string, body: RentalPlanEdit, csrf: string) => request('/rental/plans/' + encodeURIComponent(id), rentalPlanSchema, { method: 'PUT', body, csrf }),
    setRentalPlanStatus: (id: string, status: 'published'|'retired', csrf: string) => request('/rental/plans/' + encodeURIComponent(id) + '/status', rentalPlanSchema, { method: 'PUT', body: { status }, csrf }),
    listRentalOrders: (query: RentalOrderListQuery, signal?: AbortSignal) => request('/rental/orders?' + new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])).toString(), rentalOrderListSchema, { signal }),
    getRentalOrder: (id: string, signal?: AbortSignal) => request('/rental/orders/' + encodeURIComponent(id), rentalOrderSchema, { signal }),
    reconcileNativeOrder: (id: string, close: boolean, csrf: string) => request('/rental/orders/' + encodeURIComponent(id) + '/reconcile', rentalOrderSchema, { method: 'POST', csrf, body: { close } }),
    closeRentalOrder: (id: string, csrf: string) => request('/rental/orders/' + encodeURIComponent(id) + '/close', rentalOrderSchema, { method: 'POST', csrf }),
    drillDesk: (signal?: AbortSignal) => request('/sos/drill', drillDeskSchema, { signal }),
    bindDrill: (input: DrillBinding, csrf: string) => request('/sos/drill/bind', drillAccessSchema,
      { method: 'POST', csrf, body: drillBindingSchema.parse(input) }),
    revokeDrill: (deviceId: string, csrf: string) => request('/sos/drill/revoke', null,
      { method: 'POST', csrf, body: { deviceId: drillBindingSchema.shape.deviceId.parse(deviceId) } }),
    progressDrill: (id: string, step: DrillProgress, csrf: string) =>
      request('/sos/drill/' + drillRowSchema.shape.receiptId.parse(id) + '/progress', drillRowSchema,
        { method: 'POST', csrf, body: drillProgressSchema.parse(step) }),
    handleDrill: (id: string, state: DrillAction, version: number, csrf: string) => {
      const path = '/sos/drill/' + drillRowSchema.shape.receiptId.parse(id)
      return drillActions.parse(state) === 'accept' ? request(path + '/accept', drillRowSchema, { method: 'POST', csrf })
        : request(path + '/close', drillRowSchema, { method: 'POST', csrf, body: drillCloseSchema.parse({ outcome: state, version }) })
    },
    listSosEvents: (query: SosListQuery, signal?: AbortSignal) => request('/sos?' + new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])).toString(), sosListSchema, { signal }),
    handleSosEvent: (receiptId: string, csrf: string) => request('/sos/' + encodeURIComponent(receiptId) + '/handle', handledSosRecordSchema, { method: 'POST', csrf }),
    listRentalLeases: (query: RentalLeaseListQuery, signal?: AbortSignal) => request('/rental/leases?' + new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])).toString(), rentalLeaseListSchema, { signal }),
    listRecords: (page: number, pageSize: number, signal?: AbortSignal) => request('/records?page=' + page + '&pageSize=' + pageSize, recordListSchema, { signal }),
    saveRecord: (body: RecordInput, csrf: string, id?: string) => request(id ? '/records/' + encodeURIComponent(id) : '/records', recordSchema, { method: id ? 'PUT' : 'POST', body, csrf }),
    deleteRecord: (id: string, csrf: string) => request('/records/' + encodeURIComponent(id), null, { method: 'DELETE', csrf }),
  }
}
export type RecordRow = ReturnType<typeof recordSchema.parse>
