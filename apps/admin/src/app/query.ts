import { QueryClient, QueryCache, MutationCache } from '@tanstack/react-query'
import { isSessionExpired } from '../shared/api'
export const sessionKey = ['session'] as const

function onError(error: unknown) {
  // The session query itself maps the known 401 to null. Other requests may
  // invalidate it; no global toast or automatic replay here.
  if (isSessionExpired(error)) void queryClient.invalidateQueries({ queryKey: sessionKey })
}

export const queryClient = new QueryClient({
  queryCache: new QueryCache({ onError }),
  mutationCache: new MutationCache({ onError }),
  defaultOptions: { queries: { retry: false, staleTime: 0 }, mutations: { retry: false } },
})
