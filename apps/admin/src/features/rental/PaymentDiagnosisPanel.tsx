import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Alert, Button, Collapse, Descriptions, Space, Spin, Tag, Typography } from 'antd'
import type { EchoEvidence, PaymentDiagnosis, Session } from '@starter/contracts'
import { api } from '../../shared/api'
import { RequestAlert, useSubmitGuard } from '../../shared/feedback'

type State = 'pass' | 'fail' | 'pending' | 'warning'
type Check = { title: string; state: State; hint: string }
const labels: Record<State, string> = { pass:'通过', fail:'需修复', pending:'待验证', warning:'需关注' }
const colors: Record<State, string> = { pass:'success', fail:'error', pending:'default', warning:'warning' }
const localItems = [
  { title:'商户身份格式', fields:['mchid','appId'], hint:'检查商户号及 AppID；尚不证明已授权绑定。' },
  { title:'商户 API 证书', fields:['merchantCertificate'], hint:'重新导入有效证书，检查生效及到期时间。' },
  { title:'商户私钥匹配', fields:['merchantPrivateKey'], hint:'重新导入与证书配套的商户 API 私钥。' },
  { title:'APIv3 密钥格式', fields:['apiV3Key'], hint:'核对商户平台已设置的 32 字节密钥；格式通过不代表可解密通知。' },
  { title:'微信验签凭据', fields:['trustMode','trustId','trustPem'], hint:'核对当前验签方式、对应公钥 ID 或有效平台证书。' },
]
const providerHints: Record<NonNullable<EchoEvidence['code']>, string> = {
  SIGN_ERROR:'检查商户号、商户 API 证书序列号、私钥及服务器时钟。',
  MCH_NOT_EXISTS:'核对微信支付商户平台上的商户号。',
  NO_AUTH:'请在商户平台核对接口权限及商户状态。',
  PARAM_ERROR:'接口参数异常，请联系系统管理员检查诊断实现。',
  INVALID_REQUEST:'请求规则不符，请联系系统管理员检查协议实现。',
  RULE_LIMIT:'商户或接口受到规则限制，请核对商户平台状态。',
  FREQUENCY_LIMITED:'微信接口请求过于频繁，请稍后重试。',
  SYSTEM_ERROR:'微信支付服务暂时异常，请稍后重试。',
  OTHER:'微信返回已验签但未识别的错误，请联系技术支持。',
}
function remoteCheck(diagnosis: PaymentDiagnosis): Check[] {
  const remote = diagnosis.remote
  if (!remote) return [
    { title:'微信服务通信与签名', state:'pending', hint:diagnosis.remoteAllowed ? '执行连接诊断，使用官方签名测试接口，不创建交易。' : '尚未获准访问真实微信服务。' },
    { title:'支付通知入口', state:'pending', hint:'尚未探测固定 HTTPS 通知路径。' },
  ]
  const echo = remote.echo
  const hints: Record<EchoEvidence['outcome'], string> = {
    verified:'微信已返回可信且匹配的签名测试应答；不代表 Native 已开通。',
    timeout:'请求超时，检查服务端网络后重试。',
    network_error:'无法完成请求，检查 DNS、网络、TLS 及服务端出口。',
    untrusted:'应答签名缺失或不匹配。检查微信公钥/证书 ID、时钟与签名配置；不采信错误正文。',
    unexpected_echo:'应答内容不符合本次测试，请联系技术支持。',
    provider_error:echo.code ? providerHints[echo.code] : providerHints.OTHER,
  }
  const callback = remote.callback
  return [
    { title:'微信服务通信与签名', state:echo.outcome === 'verified' ? 'pass' : 'fail', hint:hints[echo.outcome] },
    { title:'支付通知入口', state:callback.outcome === 'route_reachable' ? 'pass' : callback.outcome === 'https_only' ? 'warning' : 'fail',
      hint:callback.outcome === 'route_reachable' ? '固定 HTTPS 路径的探测标识正确，真实支付通知仍待验证。' :
        callback.outcome === 'https_only' ? 'HTTPS 已响应，但未确认通知路径进入当前应用；检查入口配置。' :
        callback.outcome === 'timeout' ? '通知入口请求超时，检查域名、证书及反向代理。' : '未能访问通知入口，检查 DNS、TLS 及反向代理。' },
  ]
}
function CheckRow({ check }: { check: Check }) {
  return <div className="payment-diagnosis-row">
    <Space wrap><Typography.Text strong>{check.title}</Typography.Text><Tag color={colors[check.state]}>{labels[check.state]}</Tag></Space>
    <Typography.Text type="secondary">{check.hint}</Typography.Text>
  </div>
}
export function PaymentDiagnosisPanel({ version, session, onStale }: { version:string; session:Session; onStale:()=>void }) {
  const guard=useSubmitGuard()
  const controller=useRef<AbortController|null>(null)
  const [error,setError]=useState<unknown>(null)
  useEffect(() => () => controller.current?.abort(), [])
  const query=useQuery({ queryKey:['account',session.user.id,'payment-diagnosis',version],
    queryFn:({signal})=>api.paymentDiagnosis(signal), gcTime:0,
    refetchInterval: q=>q.state.data?.nextAllowedAt ? 2000 : false,
  })
  const data=query.data?.version === version ? query.data : undefined
  async function run() {
    await guard.run(async()=>{
      setError(null)
      const active = new AbortController()
      controller.current=active
      try { await api.runPaymentDiagnosis(version,session.csrfToken,active.signal); await query.refetch() }
      catch (err) { if (!active.signal.aborted) { setError(err); await query.refetch() } }
      finally { if(controller.current===active) controller.current=null }
    })
  }
  const stale=Boolean(query.data && query.data.version!==version)
  const checks: Check[] = data ? localItems.map(item=>({
    title:item.title, state:data.local.valid ? 'pass' : item.fields.includes(data.local.field??'') ? 'fail' : 'pending',
    hint:data.local.valid ? '本地校验通过。'+(item.title==='APIv3 密钥格式'?' 密钥正确性仍待验证。':'') : item.hint,
  })) : []
  return <Space direction="vertical" size="middle" style={{width:'100%'}}>
      <div className="payment-diagnosis-toolbar">
        <Typography.Text strong>诊断结果</Typography.Text>
        <Button type="primary" loading={guard.pending || data?.running} disabled={!data?.remoteAllowed || !data?.local.valid || !!data?.nextAllowedAt || query.isError} onClick={()=>void run()}>{data?.remote?'重新诊断':'运行连接诊断'}</Button>
      </div>
      <RequestAlert error={query.error??error} onRetry={()=>void query.refetch()}/>
      {stale && <Alert type="warning" title="候选配置已更新，旧诊断不可用" action={<Button size="small" onClick={onStale}>刷新配置</Button>}/>}
      {!data && !stale && query.isPending && <Spin/>}
      {data && <>
        <Typography.Text type="secondary">本地检查：{new Date(data.localCheckedAt).toLocaleString()}（本地时间） · 当前候选版本</Typography.Text>
        {!data.remoteAllowed && <Alert type="info" showIcon title="真实微信连接尚未授权" description="本地校验已自动执行。连接诊断不产生订单，但需部署运维授权后才可调用真实微信接口。"/>}
        {data.local.field==='configuration' && <Alert type="error" showIcon title="候选配置无法通过完整校验，请重新保存商户资料"/>}
        {(data.local.merchantExpiring || data.local.trustExpiring) && <Alert type="warning" showIcon title="证书已过期或将在 30 天内到期" description="请及时准备有效证书并更新候选配置。"/>}
        <div className="payment-diagnosis-list">{checks.map(check=><CheckRow key={check.title} check={check}/>)}
          {remoteCheck(data).map(check=><CheckRow key={check.title} check={check}/>)}
          <CheckRow check={{title:'AppID 绑定与 Native 产品权限',state:'pending',hint:'需在商户平台核对，并通过授权的真实交易验证。'}}/>
          <CheckRow check={{title:'支付通知验签、解密与履约',state:'pending',hint:'需通过实际微信通知及真实支付验收；本卡不发起交易。'}}/>
        </div>
        {data.nextAllowedAt && <Typography.Text type="secondary">本轮请求限频：{new Date(data.nextAllowedAt).toLocaleTimeString()} 后可重试。</Typography.Text>}
        {data.remote && <Collapse items={[{key:'details',label:'高级诊断详情',children:<Descriptions column={1} size="small" items={[
          {key:'time',label:'连接检查时间',children:new Date(data.remote.checkedAt).toLocaleString()},
          {key:'http',label:'微信 HTTP 状态',children:data.remote.echo.httpStatus??'—'},
          {key:'code',label:'可信微信错误码',children:data.remote.echo.code??'—'},
          {key:'rid',label:'微信请求编号',children:data.remote.echo.requestId??'—'},
          {key:'callback',label:'通知入口 HTTP 状态',children:data.remote.callback.httpStatus??'—'},
          {key:'version',label:'候选版本',children:data.version},
        ]}/>}]}/>}
      </>}
  </Space>
}
