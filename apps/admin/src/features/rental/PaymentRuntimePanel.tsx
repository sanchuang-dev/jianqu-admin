import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Alert, App, Button, Descriptions, Space, Spin, Tag, Typography } from 'antd'
import type { PaymentRuntime, PaymentRuntimeAction, Session } from '@starter/contracts'
import { api } from '../../shared/api'
import { RequestAlert, useSubmitGuard, useOperationFeedback } from '../../shared/feedback'

const blocks: Record<NonNullable<PaymentRuntime['activationBlock']>,string> = {
  deployment:'当前部署未授权界面启用真实收款，或正在使用 TEST 模拟／旧文件配置。',
  no_candidate:'请先保存商户候选配置。',
  storage:'无法读取安全凭据，请联系系统管理员。',
  local_invalid:'当前候选凭据未通过本地校验。',
  diagnosis_required:'请完成当前候选版本的可信连接与通知入口诊断（有效期一小时）。',
  legacy_orders:'存在旧文件式 Native 订单，需要人工核查迁移，不能自动绑定新凭据。',
  merchant_changed:'不允许直接切换商户身份，请联系维护者。',
  pending_orders:'还有未终结的 Native 订单。请先暂停新交易，等待原订单可信查单或关单完成。',
  history_limit:'历史凭据版本达到安全处理上限，请联系维护者核查。',
}
export function PaymentRuntimePanel({session,onChanged}:{session:Session;onChanged:()=>Promise<unknown>}) {
  const query=useQuery({queryKey:['account',session.user.id,'payment-runtime'],queryFn:({signal})=>api.paymentRuntime(signal),gcTime:0})
  const {modal}=App.useApp()
  const feedback=useOperationFeedback()
  const guard=useSubmitGuard()
  const [error,setError]=useState<unknown>(null)
  const data=query.data
  if(!data)return <Space direction="vertical"><RequestAlert error={query.error} onRetry={()=>void query.refetch()}/>{query.isPending&&<Spin/>}</Space>
  const action=(body:PaymentRuntimeAction)=>{
    const pause=body.action==='pause'
    modal.confirm({
      title:pause?'暂停微信支付新交易？':data.activeVersion?'确认启用候选配置？':'确认启用真实收款？',
      content:<Space direction="vertical">
        <Typography.Text>{pause?'不再发起或重新提交新支付；已有订单仍可通过可信通知或查单完成履约。':'该操作在已授权部署中允许发起真实支付。连接诊断不代表 Native 权限或真实资金交易已验证。'}</Typography.Text>
        {!pause&&<Typography.Text>候选版本：{body.version}</Typography.Text>}
      </Space>,
      okText:pause?'确认暂停':'确认启用',cancelText:'取消',okButtonProps:{danger:!pause},
      onOk:async()=>{await guard.run(async()=>{
        setError(null)
        try{await api.changePaymentRuntime(body,session.csrfToken);await query.refetch();await onChanged();feedback.success(pause?'已暂停新交易':'已启用候选配置')}
        catch(e){setError(e);await query.refetch();throw e}
      })},
    })
  }
  return <Space direction="vertical" size="middle" style={{width:'100%'}}>
    <RequestAlert error={query.error??error} onRetry={()=>void query.refetch()}/>
    <Descriptions column={1} items={[
      {key:'mode',label:'配置模式',children:data.mode==='managed'?'界面管理':data.mode==='legacy'?'旧文件配置':'未配置'},
      {key:'state',label:'新交易',children:<Tag color={data.accepting?'success':'default'}>{data.accepting?'已启用':data.requestedEnabled?'已阻断 · 检查部署及凭据':data.activeVersion?'已暂停':'未启用'}</Tag>},
      {key:'version',label:'生效版本',children:data.activeVersion??'未启用候选版本'},
      {key:'candidate',label:'候选版本',children:data.candidateVersion??'未保存'},
      {key:'merchant',label:'生效商户',children:data.activeMerchant?data.activeMerchant.mchid+' · '+data.activeMerchant.appId:'—'},
      {key:'pending',label:'待处理 Native 订单',children:data.pending},
      {key:'readiness',label:'候选启用检查',children:data.activationBlock?'尚未满足启用条件':'已满足启用条件 · 待人工确认'},
    ]}/>
    {data.activationBlock&&<Alert type="warning" showIcon title={blocks[data.activationBlock]}/>}
    <Space wrap>
      {data.mode==='managed'&&data.activeVersion&&<Button disabled={!data.requestedEnabled||guard.pending||query.isError} onClick={()=>action({action:'pause',revision:data.revision,confirmed:true})}>暂停新交易</Button>}
      <Button type="primary" disabled={!!data.activationBlock||!data.candidateVersion||guard.pending||query.isError||(data.accepting&&data.activeVersion===data.candidateVersion)} onClick={()=>action({action:'activate',version:data.candidateVersion!,revision:data.revision,confirmed:true})}>{data.activeVersion===data.candidateVersion&&data.activeVersion?'恢复新交易':data.activeVersion?'启用新版本':'启用真实收款'}</Button>
      <Button loading={query.isFetching} onClick={()=>void query.refetch()}>刷新运行状态</Button>
    </Space>
  </Space>
}
