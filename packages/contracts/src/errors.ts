import { z } from 'zod'

/** Stable public error codes. HTTP status and safe copy have one source. */
export const serverErrors = {
  compute_unavailable: { status: 503, message: 'Compute unavailable', label: '计算节点未启用或没有可用端口' },
  invalid_input: { status: 400, message: 'Invalid input', label: '输入内容无效' },
  apk_tools_unavailable: { status: 503, message: 'APK validation tools unavailable', label: 'APK 校验服务暂不可用' },
  apk_invalid: { status: 400, message: 'APK validation failed', label: 'APK 文件无效或与档案不匹配' },
  invalid_credentials: { status: 401, message: 'Invalid credentials', label: '用户名或密码错误' },
  unauthenticated: { status: 401, message: 'Sign in required', label: '登录已失效，请重新登录' },
  forbidden: { status: 403, message: 'Access denied', label: '没有操作权限' },
  csrf_denied: { status: 403, message: 'Write verification failed', label: '安全校验失败，请刷新页面后重试' },
  origin_denied: { status: 403, message: 'Origin not trusted', label: '请求来源不受信任' },
  not_found: { status: 404, message: 'Resource not found', label: '资源不存在或已删除' },
  username_taken: { status: 409, message: 'Username already exists', label: '账号已存在' },
  account_protected: { status: 409, message: 'Protected account', label: '当前账户或最后一个超级管理员受保护' },
  pairing_code_invalid: { status: 401, message: 'Pairing code invalid', label: '配对码无效，请联系运营人员确认' },
  device_credential_invalid: { status: 401, message: 'Device credential invalid', label: '设备凭证无效' },
  device_credential_revoked: { status: 403, message: 'Device credential revoked', label: '设备凭证已撤销' },
  voice_lease_required: { status: 403, message: 'Active rental required', label: '语音对话需要有效租约' },
  voice_unavailable: { status: 503, message: 'Voice service unavailable', label: '语音服务暂未启用' },
  voice_generation_failed: { status: 502, message: 'Voice generation failed', label: '回答没有完整生成，请再试一次' },
  voice_transcription_failed: { status: 502, message: 'Speech recognition failed', label: '语音识别失败，请再试一次' },
  voice_synthesis_failed: { status: 502, message: 'Speech synthesis failed', label: '语音合成中断，请再试一次' },
  voice_timeout: { status: 504, message: 'Voice request timed out', label: '语音服务响应超时' },
  device_disabled: { status: 403, message: 'Device disabled', label: '设备已停用' },
  environment_mismatch: { status: 409, message: 'Environment mismatch', label: '设备环境不匹配' },
  conflict: { status: 409, message: 'State conflict', label: '数据状态已变化，请刷新后重试' },
  plan_unavailable: { status: 409, message: 'Rental plan unavailable', label: '租赁套餐不可用' },
  order_not_payable: { status: 409, message: 'Order not payable', label: '订单当前不可支付，请刷新状态' },
  payment_mismatch: { status: 409, message: 'Payment does not match order', label: '支付金额或订单不匹配' },
  payment_status_uncertain: { status: 503, message: 'Payment status uncertain', label: '支付渠道暂未确认，请刷新原订单，勿重复付款' },
  payment_candidate_unavailable: { status: 503, message: 'Payment candidate storage unavailable', label: '支付配置存储不可用，请联系系统管理员检查加密主密钥' },
  payment_channel_disabled: { status: 404, message: 'Payment channel unavailable', label: '当前环境未开放支付渠道' },
  body_too_large: { status: 413, message: 'Request body too large', label: '提交内容过大' },
  rate_limited: { status: 429, message: 'Too many requests', label: '请求过于频繁，请稍后再试' },
  internal_error: { status: 500, message: 'Internal error', label: '服务暂时异常，请稍后再试' },
  device_license_unavailable: { status: 503, message: 'Device license temporarily unavailable', label: '设备授权暂不可用，请稍后重试' },
  database_unavailable: { status: 503, message: 'Database unavailable', label: '数据库暂不可用' },
} as const

export type ServerErrorCode = keyof typeof serverErrors

export const clientErrorLabels = {
  network_error: '网络连接异常，请检查网络或服务状态',
  request_timeout: '请求超时，请确认操作结果后再重试',
  invalid_response: '服务返回内容异常',
  request_failed: '服务请求失败',
} as const

export function isServerErrorCode(code: string): code is ServerErrorCode {
  return Object.hasOwn(serverErrors, code)
}

export function errorLabel(code: string): string {
  if (isServerErrorCode(code)) return serverErrors[code].label
  if (Object.hasOwn(clientErrorLabels, code)) return clientErrorLabels[code as keyof typeof clientErrorLabels]
  return clientErrorLabels.request_failed
}

export const fieldErrorSchema = z.object({
  field: z.string().min(1).max(128),
  message: z.string().min(1).max(256),
})
export type FieldError = z.infer<typeof fieldErrorSchema>

// Tolerate newer server codes, while known server codes are enforced at emission.
export const errorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    requestId: z.string(),
    fields: z.array(fieldErrorSchema).max(50).optional(),
  }),
})
