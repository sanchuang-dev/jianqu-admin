import {useRef,useState} from 'react'
import {Alert,App,Button,Card,Descriptions,Drawer,Empty,Input,List,Modal,Space,Spin,Tag,Typography} from 'antd'
import {useQuery,useQueryClient} from '@tanstack/react-query'
import {useNavigate,useSearchParams} from 'react-router'
import {appOpsTaskListQuerySchema,type AppOpsTaskStatus,type Session} from '@starter/contracts'
import {api,errorMessage} from '../../shared/api'
import {RequestAlert,RequestPageError,useOperationFeedback,useSubmitGuard} from '../../shared/feedback'
import {DataPanel,type PanelColumn,type PanelQuery} from '../../shared/components/DataPanel'
import {PageHeader} from '../../components/PageHeader'
import {CreateTaskDialog} from './CreateTaskDialog'
import {DistributionDialog} from './DistributionDialog'
import {actionLabels,date,observationLabels,reasonLabels,taskLabels,terminal} from './display'

type Task=Awaited<ReturnType<typeof api.getAppOpsTask>>
type Filters={status?:AppOpsTaskStatus}
const initialFilters:Filters={}
export function DeviceOpsPage({session}:{session:Session}){
 const [params]=useSearchParams()
 return <DeviceOpsContent key={params.get('deviceId')??''} session={session}/>
}
function DeviceOpsContent({session}:{session:Session}){
 const admin=session.user.role==='admin'
 const [params,setParams]=useSearchParams()
 const deviceId=params.get('deviceId')??''
 const navigate=useNavigate(),qc=useQueryClient(),feedback=useOperationFeedback(),guard=useSubmitGuard()
 const {modal}=App.useApp()
 const confirmOpen=useRef(false)
 const key=['account',session.user.id,'app-ops'] as const
 const parsed=appOpsTaskListQuerySchema.safeParse({deviceId,status:params.get('status')||undefined,page:params.get('page')||1,pageSize:params.get('pageSize')||20})
 const query:PanelQuery<Filters,never>=parsed.success?{page:parsed.data.page,pageSize:parsed.data.pageSize,filters:{status:parsed.data.status}}:{page:1,pageSize:20,filters:{}}
 const device=useQuery({queryKey:['account',session.user.id,'devices','detail',deviceId],enabled:parsed.success,queryFn:({signal})=>api.getDevice(deviceId,signal)})
 const detail=useQuery({queryKey:[...key,'device',deviceId],enabled:parsed.success,queryFn:({signal})=>api.getDeviceAppOps(deviceId,signal),refetchInterval:15000})
 const list=useQuery({queryKey:[...key,'tasks',parsed.success?parsed.data:null],enabled:parsed.success,queryFn:({signal})=>api.listAppOpsTasks(appOpsTaskListQuerySchema.parse({deviceId,...query.filters,page:query.page,pageSize:query.pageSize}),signal),refetchInterval:15000})
 const [creating,setCreating]=useState(false)
 const [distributionOpen,setDistributionOpen]=useState(false)
 const [observationsOpen,setObservationsOpen]=useState(false)
 const [selected,setSelected]=useState<string|null>(null)
 const [resolve,setResolve]=useState<Task|null>(null)
 const [note,setNote]=useState('')
 const [error,setError]=useState<unknown>(null)
 const task=useQuery({queryKey:[...key,'task',selected],enabled:!!selected,queryFn:({signal})=>api.getAppOpsTask(selected!,signal),refetchInterval:15000})
 async function refresh(){await qc.invalidateQueries({queryKey:key})}
 function confirm(title:string,content:string,action:()=>Promise<unknown>,danger=false){
  if(!admin||confirmOpen.current)return
  confirmOpen.current=true
  modal.confirm({title,content,okText:'确认',cancelText:'取消',okButtonProps:{danger},afterClose:()=>{confirmOpen.current=false},onOk:async()=>{try{await action();feedback.success('操作已保存');await refresh()}catch(e){feedback.failure(e);throw e}}})
 }
 async function finishUnknown(){
  if(!admin||!resolve||!note.trim())return
  await guard.run(async()=>{setError(null);try{await api.resolveAppOpsTask(resolve.taskId,note.trim(),session.csrfToken);setResolve(null);feedback.success('已记录现场核实，任务终止');await refresh()}catch(e){setError(e)}})
 }
 const columns:PanelColumn<Task,never>[]=[
  {key:'app',title:'应用包名',dataIndex:'packageName',width:220,hideable:false,ellipsis:true},
  {key:'action',title:'操作',width:130,render:(_,r)=>actionLabels[r.action]},
  {key:'status',title:'任务状态',width:155,render:(_,r)=><Space wrap><Tag color={r.status==='SUCCEEDED'?'success':r.status==='FAILED'?'error':r.status==='UNKNOWN'?'warning':undefined}>{taskLabels[r.status]}</Tag>{r.stopRequested&&!terminal(r.status)&&<Tag>停止请求</Tag>}</Space>},
  {key:'target',title:'目标版本',width:125,render:(_,r)=>r.target?.versionName??r.expectedInstalledVersionCode??'—'},
  {key:'receipt',title:'回执序号',dataIndex:'lastEventSeq',width:100},
  {key:'time',title:'更新时间',dataIndex:'updatedAt',width:175,render:date},
 ]
 if(!parsed.success)return <div className="page"><PageHeader title="设备运维" description="从设备管理选择单台设备。"/><Button onClick={()=>navigate('/devices')}>返回设备管理</Button></div>
 const d=device.data,info=detail.data
 return <div className="page">
 <PageHeader title="设备运维" description={d?d.displayName+' · '+d.assetCode:'单台设备的任务和实际回执'} extra={<Button onClick={()=>navigate('/devices')}>返回设备管理</Button>}/>
 {device.isError?<RequestPageError error={device.error} onRetry={()=>void device.refetch()}/>:device.isPending?<Spin/>:<>
 <RequestAlert error={detail.error} onRetry={()=>void detail.refetch()}/>
 {info&&d&&<Card size="small" title="设备状态" extra={<Button type="link" onClick={()=>setObservationsOpen(true)}>最近应用观测（{info.observations?.length??0}）</Button>} style={{flexShrink:0,marginBottom:12}}><Descriptions size="small" column={{xs:1,sm:2,lg:3}} items={[
 {key:'enabled',label:'运维授权',children:<Space wrap><Tag>{info.appOpsEnabled?'已启用':'未启用'}</Tag>{admin&&<Button size="small" disabled={!info.appOpsEnabled&&(!d.paired||d.status!=='enabled')} onClick={()=>confirm(info.appOpsEnabled?'停用设备运维？':'启用设备运维？',info.appOpsEnabled?'停止新的执行许可；已经提交系统的任务不能保证取消。':'仅允许经授权的单设备运维任务，不会自动分发应用。',()=>api.setDeviceAppOps(deviceId,!info.appOpsEnabled,session.csrfToken),info.appOpsEnabled)}>{info.appOpsEnabled?'停用':'启用'}</Button>}</Space>},
 {key:'contact',label:'最后联系',children:date(info.lastContactAt)},
 {key:'owner',label:'Device Owner',children:info.capabilities?info.capabilities.owner?'有':'无':'尚未上报'},
 {key:'home',label:'HOME',children:info.capabilities?info.capabilities.home?'当前默认桌面':'不是默认桌面':'尚未上报'},
 {key:'launcher',label:'Launcher 版本号',children:info.capabilities?.launcherVersionCode??'尚未上报'},
 {key:'android',label:'Android API',children:info.capabilities?.androidApi??'尚未上报'},
 ]}/></Card>}
 <Drawer aria-label="最近应用观测" title="最近应用观测" open={observationsOpen&&!!info} onClose={()=>setObservationsOpen(false)} size="large" extra={<Button onClick={()=>void detail.refetch()} loading={detail.isFetching}>刷新</Button>}>
 <RequestAlert error={detail.error} onRetry={()=>void detail.refetch()}/>
 {info?.observations?.length?<List dataSource={info.observations} renderItem={o=><List.Item key={o.packageName}><Space orientation="vertical" size={4} style={{width:'100%'}}><Typography.Text strong style={{overflowWrap:'anywhere'}}>{o.packageName}</Typography.Text><Space wrap><Tag color={o.state==='INSTALLED'?'success':o.state==='UNKNOWN'?'warning':undefined}>{observationLabels[o.state]}</Tag>{o.versionCode!==null&&<Typography.Text>版本号 {o.versionCode}</Typography.Text>}</Space><Typography.Text type="secondary">观测时间：{date(o.observedAt)}</Typography.Text></Space></List.Item>}/>:<Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无观测，不能推断未安装。"/>}
 </Drawer>
 <DataPanel<Task,Filters,never> id="app-ops-device-tasks" label="运维任务" rowKey={r=>r.taskId} query={query} initialFilters={initialFilters} filters={[{key:'status',kind:'select',label:'任务状态',options:Object.entries(taskLabels).map(([value,label])=>({value,label}))}]} onQueryChange={q=>{const p=appOpsTaskListQuerySchema.safeParse({deviceId,...q.filters,page:q.page,pageSize:q.pageSize});if(!p.success)return false;setParams(new URLSearchParams(Object.entries(p.data).filter(([,v])=>v!==undefined).map(([k,v])=>[k,String(v)])),{replace:true})}} columns={columns} data={{rows:list.data?.rows??[],total:list.data?.total??0,loading:list.isFetching,error:list.isError?new Error(errorMessage(list.error)):undefined}} onRefresh={()=>{void refresh()}} toolbarExtra={<Space wrap><Button disabled={!info||!d} onClick={()=>setDistributionOpen(true)}>批量分发</Button>{admin&&<Button type="primary" disabled={!info?.appOpsEnabled||d?.status!=='enabled'||!d?.paired} onClick={()=>setCreating(true)}>创建任务</Button>}</Space>} renderCard={r=><Space orientation="vertical"><Typography.Text strong>{r.packageName}</Typography.Text><Tag>{taskLabels[r.status]}</Tag>{actionLabels[r.action]} · {date(r.updatedAt)}</Space>} rowActions={r=>[{key:'details',label:'详情',onClick:()=>setSelected(r.taskId)},...(admin&&!terminal(r.status)&&!r.stopRequested?[{key:'stop',label:'停止',danger:true,onClick:()=>confirm('停止任务？','未提交系统的操作将停止；已提交的系统操作仍可能完成，请等待实际回执。',()=>api.stopAppOpsTask(r.taskId,session.csrfToken),true)}]:[]),...(admin&&r.status==='UNKNOWN'?[{key:'resolve',label:'现场核实',onClick:()=>{setNote('');setError(null);setResolve(r)}}]:[])]}/>
 </>}
 {distributionOpen&&info&&d&&<DistributionDialog session={session} device={d} detail={info} onClose={()=>setDistributionOpen(false)} onTask={setSelected}/>}
 {creating&&info&&d&&<CreateTaskDialog session={session} device={d} detail={info} onClose={()=>setCreating(false)}/>}
 <Drawer aria-label="任务详情" title="任务详情" open={!!selected} onClose={()=>setSelected(null)} size="large">
 {task.isPending?<Spin/>:task.isError?<RequestAlert error={task.error} onRetry={()=>void task.refetch()}/>:task.data&&<Space orientation="vertical" size="large" style={{width:'100%'}}>
 <Space wrap align="center"><Typography.Title level={4} style={{margin:0}}>{taskLabels[task.data.status]}</Typography.Title>{task.data.stopRequested&&<Tag>停止请求</Tag>}</Space>
 <Card size="small" title="基本信息"><Descriptions size="small" column={1} items={[
 {key:'package',label:'应用包名',children:task.data.packageName},{key:'action',label:'操作',children:actionLabels[task.data.action]},
 {key:'target',label:'目标版本',children:task.data.target?.versionName??task.data.expectedInstalledVersionCode??'—'},
 {key:'env',label:'环境',children:task.data.environment},{key:'id',label:'任务 ID',children:<Typography.Text copyable style={{overflowWrap:'anywhere'}}>{task.data.taskId}</Typography.Text>}
 ]}/></Card>
 <Card size="small" title="执行回执"><Descriptions size="small" column={1} items={[
 {key:'receipt',label:'最后回执序号',children:task.data.lastEventSeq},{key:'reason',label:'原因',children:task.data.failureReason?reasonLabels[task.data.failureReason]:'—'},
 {key:'observed',label:'实际包观测',children:task.data.lastObserved?observationLabels[task.data.lastObserved.state]+' · '+(task.data.lastObserved.versionCode??'—'):'暂无回执观测'},
 {key:'claimed',label:'领取时间',children:date(task.data.claimedAt)},{key:'updated',label:'更新时间',children:date(task.data.updatedAt)}
 ]}/></Card>
 </Space>}
 </Drawer>
 <Modal title="现场核实后终止未知任务" open={!!resolve} onCancel={()=>{if(!guard.pending)setResolve(null)}} okText="确认终止" cancelText="取消" confirmLoading={guard.pending} closable={!guard.pending} keyboard={!guard.pending} maskClosable={!guard.pending} okButtonProps={{danger:true,disabled:!note.trim()}} onOk={()=>void finishUnknown()}><Alert type="warning" title="仅当现场已经确认不存在未完成的系统操作，才可终止。不会将未知结果改成成功。"/><RequestAlert error={error}/><Input.TextArea aria-label="现场核实依据" value={note} onChange={e=>setNote(e.target.value)} maxLength={1000} rows={4} disabled={guard.pending}/></Modal>
 </div>
}
