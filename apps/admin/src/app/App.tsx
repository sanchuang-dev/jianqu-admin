import { lazy, Suspense, useEffect, useRef } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Result, Spin } from 'antd'
import { Navigate, Route, Routes, useMatch } from 'react-router'
import type { Session } from '@starter/contracts'
import { LoginPage, type LoginPageProps } from '../pages/LoginPage'
import { readSession, login, logout } from '../features/auth/api'
import { sessionKey } from './query'
import { AppShell } from './shell/AppShell'
import { AdminAuthProvider } from './auth-context'
import { resetWorkTabs } from './shell/work-tabs'
import { OverviewPage } from '../pages/OverviewPage'
import { RecordsPage } from '../features/records/RecordsPage'
import { DataPanelPreviewPage } from '../pages/DataPanelPreviewPage'
import { FeedbackPreviewPage } from '../pages/FeedbackPreviewPage'
import { errorMessage } from '../shared/api'
import { RequestPageError, shouldPresentError } from '../shared/feedback'

const LlmPage = lazy(() => import('../features/llm/LlmPage').then(module => ({ default: module.LlmPage })))
const VoiceSettingsPage = lazy(() => import('../features/voice-settings/VoiceSettingsPage').then(module => ({ default: module.VoiceSettingsPage })))
const VoiceUsagePage = lazy(() => import('../features/voice-usage/VoiceUsagePage').then(module => ({ default: module.VoiceUsagePage })))
const SosPage = lazy(() => import('../features/sos/SosPage').then(module => ({ default: module.SosPage })))
const MiniPairingPage = lazy(() => import('../features/mini/MiniPairingPage').then(module => ({ default: module.MiniPairingPage })))
const DevicesPage = lazy(() => import('../features/devices/DevicesPage').then(module => ({ default: module.DevicesPage })))
const ComputePage = lazy(() => import('../features/compute/ComputePage').then(module => ({ default: module.ComputePage })))
const AccountsPage = lazy(() => import('../features/accounts/AccountsPage').then(module => ({ default: module.AccountsPage })))
const ProfilePage = lazy(() => import('../features/accounts/ProfilePage').then(module => ({ default: module.ProfilePage })))
const RuntimePage = lazy(() => import('../features/system/RuntimePage').then(module => ({ default: module.RuntimePage })))
const AuditPage = lazy(() => import('../features/system/AuditPage').then(module => ({ default: module.AuditPage })))
const ChartPreviewPage = lazy(() => import('../pages/ChartPreviewPage').then(module => ({ default: module.ChartPreviewPage })))
const PlansPage = lazy(() => import('../features/rental/PlansPage').then(module => ({ default: module.PlansPage })))
const OrdersPage = lazy(() => import('../features/rental/OrdersPage').then(module => ({ default: module.OrdersPage })))
const PaymentChannelPage = lazy(() => import('../features/rental/PaymentChannelPage').then(module => ({ default: module.PaymentChannelPage })))
const LeasesPage = lazy(() => import('../features/rental/LeasesPage').then(module => ({ default: module.LeasesPage })))

const AppAssetsPage = lazy(() => import('../features/app-ops/AppAssetsPage').then(m => ({ default: m.AppAssetsPage })))
const DeviceOpsPage = lazy(() => import('../features/app-ops/DeviceOpsPage').then(m => ({ default: m.DeviceOpsPage })))

export function App() {
  const mini = useMatch('/mini')
  const client = useQueryClient()
  const session = useQuery({ queryKey: sessionKey, queryFn: ({ signal }) => readSession(signal) })
  const previousIdentity = useRef<string | undefined>(undefined)
  const id = session.data?.user.id
  useEffect(() => {
    if (previousIdentity.current && previousIdentity.current !== id) {
      client.removeQueries({ queryKey: ['account', previousIdentity.current] })
      resetWorkTabs()
    }
    previousIdentity.current = id
  }, [id, client])
  const signIn = useMutation({ mutationFn: login, gcTime: 0, onSuccess: async (value: Session) => {
    await client.cancelQueries()
    client.removeQueries({ queryKey: ['account'] })
    resetWorkTabs()
    client.setQueryData(sessionKey, value)
  } })
  const signOut = useMutation({ mutationFn: logout, onSuccess: async () => {
    await client.cancelQueries()
    client.removeQueries({ queryKey: ['account'] })
    resetWorkTabs()
    client.setQueryData(sessionKey, null)
  } })
  if (session.isPending) return <div className="page-loading"><Spin size="large" /></div>
  if (session.isError) return <RequestPageError title="无法读取登录状态" error={session.error} onRetry={() => void session.refetch()} />
  const loginProps: LoginPageProps = {
    busy: signIn.isPending, error: signIn.error,
    onLogin: async values => { await signIn.mutateAsync(values).catch(() => undefined) },
  }
  if (mini) return <Suspense fallback={<div className="page-loading"><Spin /></div>}>
    <MiniPairingPage session={session.data} login={loginProps} />
  </Suspense>
  if (!session.data) return <LoginPage {...loginProps} />
  const value = session.data
  return <AdminAuthProvider value={{ session: value, busy: signOut.isPending, error: shouldPresentError(signOut.error) ? errorMessage(signOut.error) : null, onLogout: async () => { await signOut.mutateAsync(value.csrfToken).catch(() => undefined) } }}>
    <Routes><Route element={<AppShell key={value.user.id} />}>
      <Route index element={<OverviewPage session={value} />} />
      <Route path="apps" element={<Suspense fallback={<Spin />}><AppAssetsPage session={value} /></Suspense>} />
      <Route path="device-ops" element={<Suspense fallback={<Spin />}><DeviceOpsPage key={value.user.id} session={value} /></Suspense>} />
      <Route path="devices" element={<Suspense fallback={<div className="page-loading"><Spin /></div>}><DevicesPage session={value} /></Suspense>} />
      <Route path="xiaonuan/models" element={value.user.role === 'admin' ? <Suspense fallback={<Spin />}><LlmPage session={value} /></Suspense> : <Result status="403" title="没有访问权限" />} />
      <Route path="xiaonuan/settings" element={value.user.role === 'admin' ? <Suspense fallback={<Spin />}><VoiceSettingsPage session={value} /></Suspense> : <Result status="403" title="没有访问权限" />} />
      <Route path="xiaonuan/usage" element={<Suspense fallback={<Spin />}><VoiceUsagePage session={value} /></Suspense>} />
      <Route path="xiaonuan/sos" element={<Suspense fallback={<Spin />}><SosPage session={value} /></Suspense>} />
      <Route path="rental/plans" element={<Suspense fallback={<div className="page-loading"><Spin /></div>}><PlansPage session={value} /></Suspense>} />
      <Route path="rental/orders" element={<Suspense fallback={<div className="page-loading"><Spin /></div>}><OrdersPage session={value} /></Suspense>} />
      <Route path="rental/payment-channel" element={value.user.role === 'admin' ? <Suspense fallback={<div className="page-loading"><Spin /></div>}><PaymentChannelPage session={value} /></Suspense> : <Result status="403" title="没有访问权限" />} />
      <Route path="rental/leases" element={<Suspense fallback={<div className="page-loading"><Spin /></div>}><LeasesPage session={value} /></Suspense>} />
      <Route path="records" element={<RecordsPage session={value} />} />
      <Route path="components/data-panel" element={<DataPanelPreviewPage />} />
      <Route path="components/charts" element={<Suspense fallback={<div className="page-loading"><Spin /></div>}><ChartPreviewPage /></Suspense>} />
      <Route path="components/feedback" element={<FeedbackPreviewPage />} />
      <Route path="profile" element={<Suspense fallback={<div className="page-loading"><Spin /></div>}><ProfilePage key={value.user.id} session={value} /></Suspense>} />
      <Route path="system/accounts" element={value.user.role === 'admin' ? <Suspense fallback={<div className="page-loading"><Spin /></div>}><AccountsPage session={value} /></Suspense> : <Result status="403" title="没有访问权限" />} />
      <Route path="compute" element={value.user.role === 'admin' ? <Suspense fallback={<Spin />}><ComputePage key={value.user.id} session={value} /></Suspense> : <Result status="403" title="没有访问权限" />} />
      <Route path="system/runtime" element={value.user.role === 'admin' ? <Suspense fallback={<div className="page-loading"><Spin /></div>}><RuntimePage key={value.user.id} session={value} /></Suspense> : <Result status="403" title="没有访问权限" />} />
      <Route path="system/audit" element={value.user.role === 'admin' ? <Suspense fallback={<div className="page-loading"><Spin /></div>}><AuditPage key={value.user.id} session={value} /></Suspense> : <Result status="403" title="没有访问权限" />} />
      <Route path="system/components" element={<Navigate to="/components/data-panel" replace />} />
      <Route path="*" element={<Result status="404" title="页面不存在" />} />
    </Route></Routes>
  </AdminAuthProvider>
}
