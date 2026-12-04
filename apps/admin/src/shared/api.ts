import { createApiClient, type Transport } from '@starter/api-client'

const fetchTransport: Transport = async ({ url, method, headers, body, signal }) => {
  const response = await fetch(url, { method, headers, signal, credentials: 'same-origin', ...(method === 'GET' ? {} : { body }) })
  return {
    status: response.status,
    body: await response.text(),
    requestId: response.headers.get('x-request-id') ?? undefined,
  }
}

export const api = createApiClient(fetchTransport)
export const request = api.request
export { ApiError, errorMessage, isCanceled, isSessionExpired } from '@starter/api-client'
