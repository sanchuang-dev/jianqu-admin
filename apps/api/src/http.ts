import type { Context } from 'hono'
import { serverErrors, type ServerErrorCode, type FieldError } from '@starter/contracts'
export type Env = { Variables: { requestId: string } }

export function fail(c: Context<Env>, code: ServerErrorCode, fields?: FieldError[]) {
  const definition = serverErrors[code]
  return c.json({
    error: {
      code, message: definition.message, requestId: c.get('requestId'),
      ...(code === 'invalid_input' && fields?.length ? { fields } : {}),
    },
  }, definition.status)
}

type InputIssue = { path: readonly PropertyKey[]; code: string }
export function invalidInput(c: Context<Env>, issues: readonly InputIssue[]) {
  const fields = new Map<string, FieldError>()
  for (const issue of issues) {
    const field = issue.path[0]
    if (issue.path.length !== 1 || typeof field !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_]{0,127}$/.test(field)) continue
    if (fields.has(field)) continue
    const message = issue.code === 'too_small' ? '内容过短或不能为空'
      : issue.code === 'too_big' ? '内容超出允许长度或范围' : '输入格式无效'
    fields.set(field, { field, message })
  }
  return fail(c, 'invalid_input', [...fields.values()].slice(0, 50))
}

export async function jsonInput(c: Context<Env>): Promise<unknown> {
  if ((c.req.header('content-type') ?? '').split(';')[0]?.trim().toLowerCase() !== 'application/json') return undefined
  try { return await c.req.json() } catch { return undefined }
}
