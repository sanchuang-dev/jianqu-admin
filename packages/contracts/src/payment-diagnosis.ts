import { z } from 'zod'

// Only allowlisted evidence, never provider response bodies or secrets.
export const diagnosisRequestSchema = z.object({ version: z.uuid() }).strict()
export const echoEvidenceSchema = z.object({
  outcome: z.enum(['verified', 'timeout', 'network_error', 'untrusted', 'unexpected_echo', 'provider_error']),
  httpStatus: z.number().int().min(100).max(599).nullable(),
  code: z.enum(['SIGN_ERROR','MCH_NOT_EXISTS','NO_AUTH','PARAM_ERROR','INVALID_REQUEST','RULE_LIMIT','FREQUENCY_LIMITED','SYSTEM_ERROR','OTHER']).nullable(),
  requestId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/).nullable(),
}).strict()
export const callbackEvidenceSchema = z.object({
  outcome: z.enum(['route_reachable','https_only','network_error','timeout']),
  httpStatus: z.number().int().min(100).max(599).nullable(),
}).strict()
export const remoteDiagnosisSchema = z.object({
  version: z.uuid(),
  checkedAt: z.number().int().nonnegative(),
  echo: echoEvidenceSchema,
  callback: callbackEvidenceSchema,
}).strict()
export const paymentDiagnosisSchema = z.object({
  version: z.uuid(),
  localCheckedAt: z.number().int().nonnegative(),
  local: z.object({
    valid: z.boolean(),
    field: z.enum(['mchid','appId','merchantCertificate','merchantPrivateKey','apiV3Key','trustMode','trustId','trustPem','configuration']).nullable(),
    merchantExpiring: z.boolean(),
    trustExpiring: z.boolean(),
  }).strict(),
  remoteAllowed: z.boolean(),
  nextAllowedAt: z.number().int().nonnegative().nullable(),
  running: z.boolean(),
  remote: remoteDiagnosisSchema.nullable(),
}).strict()
export type EchoEvidence = z.infer<typeof echoEvidenceSchema>
export type CallbackEvidence = z.infer<typeof callbackEvidenceSchema>
export type RemoteDiagnosis = z.infer<typeof remoteDiagnosisSchema>
export type PaymentDiagnosis = z.infer<typeof paymentDiagnosisSchema>
