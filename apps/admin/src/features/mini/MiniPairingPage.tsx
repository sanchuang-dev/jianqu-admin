import { useEffect, useId, useState, type ReactNode } from 'react'
import { Alert, Button, Checkbox, Input, Pagination, Radio, Spin } from 'antd'
import { useLocation, useNavigate } from 'react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { miniPairingInputSchema, type Device, type MiniPairingInput, type Session } from '@starter/contracts'
import { LoginForm, type LoginPageProps } from '../../pages/LoginPage'
import { ApiError, api } from '../../shared/api'
import { RequestAlert, useSubmitGuard } from '../../shared/feedback'
import { RegisterMini } from './RegisterMini'
import { MiniScene } from './MiniScene'
import './mini-pairing.css'

function parseScan(fragment: string) {
  const match = /^#([a-f0-9]{64})\.([0-9]{10})$/.exec(fragment)
  if (!match) return null
  const parsed = miniPairingInputSchema.safeParse({ challenge: match[1], expires: Number(match[2]) })
  return parsed.success ? parsed.data : null
}

function Message({ title, children }: { title: string; children: ReactNode }) {
  return <section className="mini-message" role="status"><h1>{title}</h1><p>{children}</p></section>
}

const expired = <Message title="绑定码已过期">请在小暖上刷新二维码，再用手机扫描。无需重新配网。</Message>
const unauthorized = <Message title="需要管理员权限">请让 BCM 管理员用手机扫描设备上的二维码，并确认绑定。</Message>

export function MiniPairingPage({ session, login }: { session: Session | null; login: LoginPageProps }) {
  const { hash } = useLocation()
  const navigate = useNavigate()
  // Keep the public challenge only in the mounted page, including across login.
  const [scan, setScan] = useState<MiniPairingInput | null>(null)
  useEffect(() => {
    if (!hash) return
    setScan(parseScan(hash))
    void navigate('/mini', { replace: true })
  }, [hash, navigate])

  return <main className="mini-page" lang="zh-CN">
    <article className="mini-content">
      <header><strong>小暖 <i>设备绑定</i></strong><span>BCM · TEST</span></header>
      <MiniScene />
      {hash ? <Spin /> : scan ? <Pairing scan={scan} session={session} login={login} />
        : <Message title="重新扫描绑定码">请扫描小暖联网后显示的绑定二维码。刷新页面后，需要重新扫码。</Message>}
    </article>
  </main>
}

type PairingProps = { session: Session | null; login: LoginPageProps; scan: MiniPairingInput }

function Pairing({ scan, session, login }: PairingProps) {
  const [canceled, setCanceled] = useState(false)
  const [now, setNow] = useState(Date.now)
  const expiresAt = scan.expires * 1000
  const left = Math.max(0, Math.ceil((expiresAt - now) / 1000))
  const ended = !left || canceled
  useEffect(() => {
    if (ended) return
    const interval = window.setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(interval)
  }, [ended])
  if (canceled) return <Message title="已取消绑定">没有提交配对授权。已登记的设备会保留，需要绑定时请重新扫码。</Message>
  if (session && session.user.role !== 'admin') return unauthorized
  if (!session && !left) return expired
  if (left > 150) return <Message title="请检查手机时间">开启自动校时后，重新扫描设备上的二维码。</Message>
  const cancel = <Button block size="large" type="text" onClick={() => setCanceled(true)} disabled={login.busy}>取消绑定</Button>
  const clock = <span className="mini-time">剩余 {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}</span>
  if (!session) return <>
    <div className="mini-heading"><h1>登录后绑定</h1>{clock}</div>
    <p>使用 BCM 管理员账号登录，再核对身边的小暖。</p>
    <LoginForm {...login} />
    {cancel}
  </>
  return <Authorization key={session.user.id} session={session} scan={scan}
    clock={clock} cancel={cancel} ended={ended} />
}

type AuthorizationProps = {
  session: Session; scan: MiniPairingInput; clock: ReactNode; cancel: ReactNode; ended: boolean
}

function Authorization({ session, scan, clock, cancel, ended }: AuthorizationProps) {
  const client = useQueryClient()
  const submit = useSubmitGuard()
  const key = ['account', session.user.id, 'devices'] as const
  const pairing = useMutation({
    gcTime: 0,
    retry: false,
    mutationFn: (device: Device) => api.approveMiniPairing(device.deviceId, scan, session.csrfToken),
    onSettled: () => { void client.invalidateQueries({ queryKey: key }) },
  })
  const runtime = useQuery({
    queryKey: ['account', session.user.id, 'mini-environment'],
    queryFn: ({ signal }) => api.runtime(signal),
    select: snapshot => snapshot.deploymentEnvironment,
    enabled: pairing.isIdle && !ended,
  })

  if (pairing.isPending) return <Message title="正在提交确认">请保持设备联网。</Message>
  if (pairing.isError) {
    const code = pairing.error instanceof ApiError ? pairing.error.code : ''
    if (code === 'conflict') return <Message title="无法重复绑定">这台设备或绑定码已不可用。请核对设备状态，再扫描新的二维码。</Message>
    if (code === 'forbidden') return unauthorized
    if (code === 'invalid_input') return <Message title="绑定码无效或已过期">请在设备上刷新二维码，再次扫码。</Message>
    if (pairing.error instanceof ApiError && pairing.error.status >= 400 && pairing.error.status < 500) {
      return <><Message title="未能授权">请核对设备和管理员账号后重新扫码。</Message><RequestAlert error={pairing.error} /></>
    }
  }
  // Even with a lost response a write may have committed. Only query its status.
  if (pairing.isSuccess || pairing.isError) return <Receipt session={session} scan={scan} device={pairing.variables}
    unknown={pairing.isError} ended={ended} />
  if (ended) return expired
  if (runtime.isError) return <RequestAlert error={runtime.error} onRetry={() => void runtime.refetch()} />
  if (runtime.isPending) return <Spin />
  if (runtime.data !== 'TEST') return <Message title="当前环境不支持绑定">请扫描小暖在 BCM TEST 环境下显示的绑定码。</Message>
  return <>
    <div className="mini-heading"><h1>核对设备</h1>{clock}</div>
    <div className="mini-code"><span>设备标记</span><strong>{scan.challenge.slice(-4).toUpperCase()}</strong></div>
    <p>管理员 {session.user.username}，请核对小暖屏幕上的四位标记，再选择对应的设备。</p>
    <DevicePicker session={session} busy={submit.pending}
      approve={device => {
        if (Date.now() >= scan.expires * 1000) return
        void submit.run(() => pairing.mutateAsync(device).catch(() => undefined))
      }} />
    {cancel}
  </>
}

function DevicePicker({ session, busy, approve }: { session: Session; busy: boolean; approve: (row: Device) => void }) {
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [created, setCreated] = useState('')
  const [id, setId] = useState<string>()
  const [checked, setChecked] = useState(false)
  const query = { page, pageSize: 100, status: 'enabled', search: search.trim() } as const
  const { data, error, isPending, refetch } = useQuery({
    queryKey: ['account', session.user.id, 'devices', 'list', query],
    queryFn: ({ signal }) => api.listDevices(query, signal),
  })
  const rows = data?.rows.filter(d => d.terminalType === 'esp32' && d.status === 'enabled' && !d.paired && d.pairingAvailable)
  const device = rows?.find(d => d.deviceId === id)
  function choose(value?: string) { setId(value); setChecked(false) }
  return <>
    {created && <Alert type="success" title={created + ' 已登记，请选中设备并核对标记。'} />}
    <Input size="large" allowClear value={search} maxLength={160} aria-label="搜索设备" placeholder="搜索运营编号或名称"
      onChange={event => { choose(); setPage(1); setSearch(event.target.value) }} />
    {error ? <RequestAlert error={error} onRetry={() => void refetch()} />
      : isPending ? <Spin /> : rows?.length ?
        <Radio.Group className="mini-devices" aria-label="登记设备" value={id} onChange={event => choose(event.target.value)}>
          {rows.map(row => <Radio key={row.deviceId} value={row.deviceId}>
            <strong>{row.displayName}</strong><small>{row.assetCode}</small>
          </Radio>)}
        </Radio.Group>
      : <p>{search ? '没有匹配的可绑定设备。' : '本页没有可绑定的设备。请确认已登记为实体小暖、已启用且未配对。'}</p>}
    {data && !error && !created && !rows?.length && <RegisterMini session={session} onRegistered={code => {
      setCreated(code); setSearch(code); setPage(1); choose()
    }} />}
    {data && data.total > query.pageSize && <Pagination simple={{ readOnly: true }} current={page}
      pageSize={query.pageSize} total={data.total} onChange={p => { choose(); setPage(p) }} showSizeChanger={false} />}
    {device && <div className="mini-confirm">
      {device.pairingCodeExpiresAt !== null && <Alert type="warning" title="确认后，原有未使用的配对码会失效。" />}
      <Checkbox checked={checked} onChange={event => setChecked(event.target.checked)}>已核对四位标记和编号 {device.assetCode}</Checkbox>
    </div>}
    {!!rows?.length && <Button type="primary" size="large" block loading={busy} disabled={!checked || !device || !!error || busy}
      onClick={() => { if (checked && device && !error) approve(device) }}>确认绑定</Button>}
  </>
}

function Receipt({ session, device, scan, unknown, ended }: {
  session: Session; device: Device; scan: MiniPairingInput; unknown: boolean; ended: boolean
}) {
  const client = useQueryClient()
  const id = useId()
  const status = useQuery({
    queryKey: ['account', session.user.id, 'mini-receipt', device.deviceId, id],
    gcTime: 0,
    queryFn: ({ signal }) => api.getMiniPairingStatus(device.deviceId, scan, session.csrfToken, signal),
    refetchOnWindowFocus: false,
    retry: false,
    refetchInterval: q => !q.state.error && q.state.data?.state === 'waiting' && !ended ? 4000 : false,
  })
  const state = status.data?.state
  useEffect(() => {
    if (state === 'paired') void client.invalidateQueries({ queryKey: ['account', session.user.id, 'devices'] })
  }, [state, client, session.user.id])
  if (state === 'paired') return <Message title="绑定成功">{device.displayName}（{device.assetCode}）已领取设备凭证。语音服务是否开通，请查看小暖屏幕。</Message>
  if (state === 'expired') return expired
  if (state === 'replaced') return <Message title="本次授权已失效">配对码已被替换或撤销，请核对登记设备后重新扫码。</Message>
  if (status.error) return <>
    <Message title="绑定结果待核实">请查看小暖屏幕或稍后查询。不要重复提交绑定。</Message>
    <RequestAlert error={status.error} onRetry={() => void status.refetch()} />
  </>
  if (ended && state === 'waiting') return <>
    <Message title="已到期，等待核实">请查询本次授权结果。</Message>
    <Button block size="large" onClick={() => void status.refetch()} loading={status.isFetching}>查询结果</Button>
  </>
  return <Message title={unknown && !state ? '正在核实绑定结果' : '等待设备领取'}>
    {device.displayName}（{device.assetCode}）<br />请保持设备联网，页面会自动更新。
  </Message>
}
