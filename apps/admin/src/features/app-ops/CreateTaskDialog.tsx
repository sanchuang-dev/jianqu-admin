import {useState} from 'react'
import {Alert,Button,Checkbox,Descriptions,Form,Modal,Pagination,Select,Space,Typography} from 'antd'
import {useQuery,useQueryClient} from '@tanstack/react-query'
import {appOpsTaskCreateSchema,type AppOpsApp,type AppOpsTaskCreate,type AppOpsVersion,type Session} from '@starter/contracts'
import {api} from '../../shared/api'
import {RequestAlert,useOperationFeedback,useSubmitGuard} from '../../shared/feedback'
import {actionLabels,observationLabels,date} from './display'

type DeviceDetail=Awaited<ReturnType<typeof api.getDeviceAppOps>>
type Device=Awaited<ReturnType<typeof api.getDevice>>
type Choice={action:AppOpsTaskCreate['action'];appId:string;versionId?:string;forcePrompt?:boolean}
export function CreateTaskDialog({session,device,detail,onClose}:{session:Session;device:Device;detail:DeviceDetail;onClose:()=>void}){
 const qc=useQueryClient(),feedback=useOperationFeedback(),guard=useSubmitGuard()
 const key=['account',session.user.id,'app-ops'] as const
 const [form]=Form.useForm<Choice>()
 const [error,setError]=useState<unknown>(null)
 const [search,setSearch]=useState('')
 const [app,setApp]=useState<AppOpsApp|null>(null)
 const [version,setVersion]=useState<AppOpsVersion|null>(null)
 const [draft,setDraft]=useState<AppOpsTaskCreate|null>(null)
 const [attempted,setAttempted]=useState(false)
 const [versionPage,setVersionPage]=useState(1)
 const [appPage,setAppPage]=useState(1)
 const watchedAction=Form.useWatch('action',form)
 const action=draft?.action??watchedAction??'INSTALL'
 const apps=useQuery({queryKey:[...key,'choose-app',search,appPage],queryFn:({signal})=>api.listAppOpsApps({page:appPage,pageSize:20,search:search.trim()||undefined},signal)})
 const versions=useQuery({queryKey:[...key,'choose-version',app?.appId,versionPage],enabled:!!app&&action!=='UNINSTALL',queryFn:({signal})=>api.listAppOpsVersions(app!.appId,{page:versionPage,pageSize:20},signal)})
 const observation=detail.observations?.find(o=>o.packageName===app?.packageName)
 const compatible=!!detail.capabilities
 const reason=action==='SELF_UPDATE'&&!detail.capabilities?.owner?'设备未报告 Device Owner 能力，不能发起自身升级。':null
 const canWrite=session.user.role==='admin'&&device.status==='enabled'&&device.paired&&detail.appOpsEnabled&&!reason
 const options=(apps.data?.rows??[]).filter(a=>action==='SELF_UPDATE'?a.kind==='LAUNCHER'&&a.listed:a.kind==='THIRD_PARTY'&&(action==='UNINSTALL'||a.listed))
 const versionOptions=(versions.data?.rows??[]).filter(v=>v.status==='APPROVED')
 function clearApp(){setApp(null);setVersion(null);setVersionPage(1);form.setFieldsValue({appId:undefined,versionId:undefined})}
 function prepare(values:Choice){
  if(!canWrite||!app||values.appId!==app.appId||!values.action)return
  if(values.action!=='UNINSTALL'&&(!version||version.versionId!==values.versionId||version.status!=='APPROVED'))return
  const result=appOpsTaskCreateSchema.safeParse({taskId:crypto.randomUUID(),deviceId:device.deviceId,action:values.action,appId:app.appId,versionId:values.action==='UNINSTALL'?null:values.versionId,...(values.action==='SELF_UPDATE'&&values.forcePrompt?{forcePrompt:true}:{})})
  if(result.success){setError(null);setAttempted(false);setDraft(result.data)}
 }
 async function submit(){
  if(!draft||!canWrite)return
  await guard.run(async()=>{setAttempted(true);setError(null);try{
   const task=await api.createAppOpsTask(draft,session.csrfToken)
   feedback.success('任务已创建 · '+taskLabelsSafe(task.status));await qc.invalidateQueries({queryKey:key});onClose()
  }catch(e){setError(e)}})
 }
 return <Modal title={draft?'确认创建单设备任务':'创建运维任务'} open onCancel={()=>{if(!guard.pending)onClose()}} okText={draft?'确认创建':'下一步'} cancelText="取消" onOk={()=>draft?void submit():form.submit()} confirmLoading={guard.pending} closable={!guard.pending} keyboard={!guard.pending} maskClosable={!guard.pending} cancelButtonProps={{disabled:guard.pending}} okButtonProps={{disabled:!canWrite||guard.pending}} footer={(_, {OkBtn,CancelBtn})=><Space>{draft&&!attempted&&<Button onClick={()=>{setDraft(null);setError(null)}}>返回编辑</Button>}<CancelBtn/><OkBtn/></Space>}>
 <RequestAlert error={error}/><Descriptions size="small" column={1} items={[{key:'device',label:'目标设备',children:device.displayName+' · '+device.assetCode},{key:'contact',label:'最后联系',children:date(detail.lastContactAt)}]}/>
 {!compatible&&<Alert type="warning" showIcon title="设备能力尚未上报"/>}
 {reason&&<Alert type="warning" showIcon title={reason}/>}
 <div hidden={!!draft}><Form form={form} layout="vertical" initialValues={{action:'INSTALL'}} onFinish={prepare}>
 <Form.Item name="action" label="操作" rules={[{required:true}]}><Select options={Object.entries(actionLabels).map(([value,label])=>({value,label}))} onChange={()=>{clearApp();setSearch('');setAppPage(1)}}/></Form.Item>

 <RequestAlert error={apps.error} onRetry={()=>void apps.refetch()}/>
 <Form.Item name="appId" label="目标应用" rules={[{required:true,message:'请选择应用'}]}><Select virtual={false} showSearch={{filterOption:false,onSearch:v=>{setSearch(v);setAppPage(1)}}} placeholder="搜索名称或包名" loading={apps.isFetching} popupRender={menu=><>{menu}{(apps.data?.total??0)>20&&<div style={{padding:8}} onMouseDown={e=>e.preventDefault()}><Pagination simple size="small" current={appPage} pageSize={20} total={apps.data?.total??0} onChange={setAppPage}/></div>}</>} options={options.map(a=>({value:a.appId,label:a.displayName+' · '+a.packageName}))} onChange={id=>{setApp(options.find(a=>a.appId===id)??null);setVersion(null);form.setFieldValue('versionId',undefined);setVersionPage(1)}}/></Form.Item>

 {action!=='UNINSTALL'&&<><RequestAlert error={versions.error} onRetry={()=>void versions.refetch()}/><Form.Item name="versionId" label="目标版本" rules={[{required:true,message:'请选择已批准版本'}]}><Select virtual={false} disabled={!app} loading={versions.isFetching&&!!app} popupRender={menu=><>{menu}{(versions.data?.total??0)>20&&<div style={{padding:8}} onMouseDown={e=>e.preventDefault()}><Pagination simple size="small" current={versionPage} pageSize={20} total={versions.data?.total??0} onChange={setVersionPage}/></div>}</>} options={versionOptions.map(v=>({value:v.versionId,label:v.versionName+' ('+v.versionCode+')'}))} onChange={id=>setVersion(versionOptions.find(v=>v.versionId===id)??null)}/></Form.Item></>}
 {action==='SELF_UPDATE'&&<Form.Item name="forcePrompt" valuePropName="checked" preserve={false}><Checkbox>即使是补丁版本，也强制提示升级</Checkbox></Form.Item>}
 {app&&<Typography.Paragraph>最近观测：{observation?observationLabels[observation.state]+(observation.versionCode?' · '+observation.versionCode:''):'暂无记录'}</Typography.Paragraph>}
 {action==='UNINSTALL'&&<Alert type="warning" title="仅可卸载平台托管的应用。"/>}
 </Form></div>{draft&&<><Descriptions column={1} size="small" items={[{key:'action',label:'操作',children:actionLabels[draft.action]},{key:'app',label:'应用',children:app?.displayName},{key:'target',label:'目标',children:version?version.versionName+' ('+version.versionCode+')':'受控卸载'},...(draft.action==='SELF_UPDATE'?[{key:'prompt',label:'升级提示',children:draft.forcePrompt?'强制提示':'按版本自动判断'}]:[])]} style={{marginTop:12}}/><Typography.Text type="secondary">只创建任务，不代表设备执行成功</Typography.Text></>}
 </Modal>
}
function taskLabelsSafe(status:string){return status==='QUEUED'?'待领取':'请查看任务状态'}
