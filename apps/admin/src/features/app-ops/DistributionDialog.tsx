import {useState} from 'react'
import {Alert,Button,Checkbox,Descriptions,Drawer,Empty,Input,List,Modal,Pagination,Space,Spin,Tag,Typography} from 'antd'
import {useQuery,useQueryClient} from '@tanstack/react-query'
import {appOpsDistributionPublishSchema,type AppOpsApp,type AppOpsDistribution,type AppOpsDistributionPublish,type Session} from '@starter/contracts'
import {api} from '../../shared/api'
import {RequestAlert,useOperationFeedback,useSubmitGuard} from '../../shared/feedback'
import {date,reasonLabels,taskLabels,terminal} from './display'

type Device=Awaited<ReturnType<typeof api.getDevice>>
type Detail=Awaited<ReturnType<typeof api.getDeviceAppOps>>
type Item=AppOpsDistribution['items'][number]
type Choice={appId:string;versionId:string;packageName:string;name:string}

export function distributionItemLabel(item:Item,distribution:AppOpsDistribution){
 if(item.task)return taskLabels[item.task.status]
 if(item.reason)return reasonLabels[item.reason]
 if(distribution.stoppedAt!==null)return '已停止，未领取'
 if(!distribution.authorized)return '授权已失效，未领取'
 return '待领取'
}
const retryable=(item:Item)=>item.reason!==null||item.task!==null&&terminal(item.task.status)&&item.task.status!=='SUCCEEDED'
const choice=(item:Item):Choice=>({appId:item.appId,versionId:item.versionId,packageName:item.packageName,name:item.packageName})

export function DistributionDialog({session,device,detail,onClose,onTask}:{session:Session;device:Device;detail:Detail;onClose:()=>void;onTask:(id:string)=>void}){
 const key=['account',session.user.id,'app-ops'] as const
 const qc=useQueryClient(),feedback=useOperationFeedback(),guard=useSubmitGuard()
 const [historyPage,setHistoryPage]=useState<number|null>(null)
 const archive=useQuery({queryKey:[...key,'distribution-history',device.deviceId,historyPage],enabled:historyPage!==null,
  queryFn:({signal})=>api.listAppOpsDistributions(device.deviceId,historyPage!,signal)})
 const [history,setHistory]=useState<string|null>(null)
 const [publishing,setPublishing]=useState<Choice[]|null>(null)
 const [stopping,setStopping]=useState<string|null>(null)
 const [error,setError]=useState<unknown>(null)
 const current=useQuery({queryKey:[...key,'distribution-current',device.deviceId],queryFn:({signal})=>api.getCurrentAppOpsDistribution(device.deviceId,signal),refetchInterval:3000})
 const past=useQuery({queryKey:[...key,'distribution',history],enabled:!!history,queryFn:({signal})=>api.getAppOpsDistribution(history!,signal),refetchInterval:3000})
 const shown=history?past.data:current.data?.distribution
 const canPublish=session.user.role==='admin'&&device.status==='enabled'&&device.paired&&detail.appOpsEnabled&&!current.isPending&&!current.isError
 const currentId=current.data?.distribution?.distributionId??null
 const shownError=history?past.error:current.error
 const loading=history?past.isPending:current.isPending
 const succeeded=shown?.items.filter(i=>i.task?.status==='SUCCEEDED').length??0
 const failed=shown?.items.filter(retryable).length??0
 const unknown=shown?.items.filter(i=>i.task?.status==='UNKNOWN').length??0
 const pending=shown?.items.filter(i=>!i.task&&!i.reason&&shown.authorized&&shown.stoppedAt===null).length??0
 const active=shown?.items.filter(i=>i.task&&!terminal(i.task.status)&&i.task.status!=='UNKNOWN').length??0
 async function stop(){
  if(!stopping||session.user.role!=='admin')return
  const id=stopping
  await guard.run(async()=>{setError(null);try{
   const result=await api.stopAppOpsDistribution(id,session.csrfToken)
   qc.setQueryData([...key,'distribution',id],result)
   setHistory(id);setStopping(null);feedback.success('分发清单已停止')
   await qc.invalidateQueries({queryKey:key})
  }catch(e){setError(e)}})
 }
 return <>
 <Drawer title="批量分发" aria-label="批量分发" open size="large" onClose={onClose} extra={<Space wrap><Button loading={current.isFetching||(!!history&&past.isFetching)} onClick={()=>{void current.refetch();if(history)void past.refetch()}}>刷新</Button>{canPublish&&<Button type="primary" onClick={()=>setPublishing([])}>发布清单</Button>}</Space>}>
 <Space orientation="vertical" size="middle" style={{width:'100%'}}>
 <Descriptions size="small" column={1} items={[{key:'device',label:'目标设备',children:device.displayName+' · '+device.assetCode}]}/>
 <Space wrap><Button onClick={()=>setHistoryPage(1)}>历史清单</Button>
 {history&&<Button onClick={()=>setHistory(null)}>返回当前清单</Button>}</Space>
 <RequestAlert error={shownError} onRetry={()=>void (history?past.refetch():current.refetch())}/>
 {loading?<Spin/>:shown?<><Descriptions size="small" column={{xs:1,sm:2}} items={[
 {key:'status',label:'清单状态',children:<Tag color={shown.stoppedAt===null&&shown.authorized?'processing':undefined}>{shown.stoppedAt!==null?'已停止':shown.authorized?'已发布':'授权已失效'}</Tag>},
 {key:'time',label:'发布时间',children:date(shown.createdAt)},
 {key:'result',label:'执行结果',children:<Space wrap><Tag color="success">成功 {succeeded}</Tag><Tag color={failed?'error':undefined}>失败/终止 {failed}</Tag><Tag color={unknown?'warning':undefined}>未知 {unknown}</Tag><Tag>待领取 {pending}</Tag><Tag color={active?'processing':undefined}>执行中 {active}</Tag><Typography.Text type="secondary">共 {shown.items.length} 项</Typography.Text></Space>},
 {key:'id',label:'清单 ID',children:<Typography.Text copyable style={{overflowWrap:'anywhere'}}>{shown.distributionId}</Typography.Text>},
 ]}/>
 <Space wrap>{shown.replaceDistributionId&&<Button onClick={()=>setHistory(shown.replaceDistributionId)}>上一份清单</Button>}
 {session.user.role==='admin'&&shown.stoppedAt===null&&<Button danger onClick={()=>{setError(null);setStopping(shown.distributionId)}}>停止清单</Button>}
 {canPublish&&failed>0&&<Button onClick={()=>setPublishing(shown.items.filter(retryable).map(choice))}>选择失败项重试</Button>}</Space>
 {unknown>0&&<Alert type="warning" showIcon title="存在结果未知的任务，设备不会领取下一项，需在运维任务中现场核实。"/>}
 <List dataSource={shown.items} renderItem={item=><List.Item key={item.appId} actions={item.task?[<Button type="link" key="details" onClick={()=>{onTask(item.task!.taskId);onClose()}}>任务详情</Button>]:undefined}>
 <Space orientation="vertical" size={4} style={{minWidth:0}}>
 <Typography.Text strong style={{overflowWrap:'anywhere'}}>{item.packageName}</Typography.Text>
 <Space wrap><Tag color={item.task?.status==='SUCCEEDED'?'success':item.task?.status==='FAILED'||item.reason?'error':item.task?.status==='UNKNOWN'?'warning':undefined}>{distributionItemLabel(item,shown)}</Tag>{item.task?.target&&<Typography.Text>版本 {item.task.target.versionName} ({item.task.target.versionCode})</Typography.Text>}{item.task?.stopRequested&&!terminal(item.task.status)&&<Tag>停止请求</Tag>}</Space>
 {item.task?.failureReason&&<Typography.Text type="secondary">{reasonLabels[item.task.failureReason]}</Typography.Text>}
 </Space></List.Item>}/>
 </>:!shownError&&<Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无分发清单"/>}
 </Space></Drawer>
 <Modal title="历史清单" open={historyPage!==null} footer={null} onCancel={()=>setHistoryPage(null)}>
 <RequestAlert error={archive.error} onRetry={()=>void archive.refetch()}/>
 <List loading={archive.isPending} dataSource={archive.data?.rows??[]} locale={{emptyText:'暂无分发记录'}}
  renderItem={row=><List.Item key={row.distributionId} actions={[<Button key="view" type="link" onClick={()=>{setHistory(row.distributionId);setHistoryPage(null)}}>查看详情</Button>]}>
   <Space orientation="vertical" size={4} style={{minWidth:0}}>
    <Space wrap>{date(row.createdAt)}<Tag>{row.stoppedAt!==null?'已停止':'当前清单'}</Tag></Space>
    <Typography.Text type="secondary" style={{overflowWrap:'anywhere'}}>{row.distributionId}</Typography.Text>
    {row.stoppedAt!==null&&<Typography.Text type="secondary">停止于 {date(row.stoppedAt)}</Typography.Text>}
   </Space>
  </List.Item>}/>
 <Pagination simple hideOnSinglePage pageSize={10} current={historyPage??1} total={archive.data?.total??0} onChange={p=>setHistoryPage(p)}/>
 </Modal>
 {publishing!==null&&<PublishDistribution session={session} device={device} replaceId={currentId} initial={publishing} canPublish={canPublish}
 onClose={()=>setPublishing(null)} onPublished={async result=>{qc.setQueryData([...key,'distribution-current',device.deviceId],{distribution:result});setPublishing(null);setHistory(null);await qc.invalidateQueries({queryKey:key})}}/>}
 <Modal title="停止分发清单？" open={stopping!==null} onCancel={()=>{if(!guard.pending)setStopping(null)}} onOk={()=>void stop()} okText="确认停止" cancelText="取消" confirmLoading={guard.pending} closable={!guard.pending} keyboard={!guard.pending} maskClosable={!guard.pending} okButtonProps={{danger:true}}>
 <RequestAlert error={error}/><Typography.Paragraph>停止未领取项和新的执行许可；已经提交系统的任务仍以实际回执为准。</Typography.Paragraph>
 </Modal></>
}

function PublishDistribution({session,device,replaceId,initial,canPublish,onClose,onPublished}:{session:Session;device:Device;replaceId:string|null;initial:Choice[];canPublish:boolean;onClose:()=>void;onPublished:(result:AppOpsDistribution)=>Promise<void>}){
 const feedback=useOperationFeedback(),guard=useSubmitGuard()
 const key=['account',session.user.id,'app-ops'] as const
 const [selected,setSelected]=useState<Choice[]>(initial)
 const [expectedReplaceId]=useState(replaceId)
 const [search,setSearch]=useState('')
 const [page,setPage]=useState(1)
 const [error,setError]=useState<unknown>(null)
 const [draft,setDraft]=useState<AppOpsDistributionPublish|null>(null)
 const [attempted,setAttempted]=useState(false)
 const apps=useQuery({queryKey:[...key,'choose-distribution',search,page],queryFn:({signal})=>api.listAppOpsApps({page,pageSize:20,search:search.trim()||undefined},signal)})
 const options=(apps.data?.rows??[]).filter(a=>a.kind==='THIRD_PARTY'&&a.listed&&a.currentVersionId!==null)
 function toggle(app:AppOpsApp,checked:boolean){
  setSelected(old=>checked&&app.currentVersionId&&old.length<50?[...old.filter(i=>i.appId!==app.appId),{appId:app.appId,versionId:app.currentVersionId,packageName:app.packageName,name:app.displayName}]:old.filter(i=>i.appId!==app.appId))
 }
 function prepare(){
  const result=appOpsDistributionPublishSchema.safeParse({distributionId:crypto.randomUUID(),deviceId:device.deviceId,replaceDistributionId:expectedReplaceId,items:selected.map(({appId,versionId})=>({appId,versionId}))})
  if(result.success){setDraft(result.data);setError(null);setAttempted(false)}
 }
 async function submit(){
  if(!draft||!canPublish)return
  await guard.run(async()=>{setAttempted(true);setError(null);try{
   const result=await api.publishAppOpsDistribution(draft,session.csrfToken)
   feedback.success('清单已发布，等待设备执行')
   await onPublished(result)
  }catch(e){setError(e)}})
 }
 return <Modal title={draft?'确认发布分发清单':'选择分发应用'} open width={720} onCancel={()=>{if(!guard.pending)onClose()}} okText={draft?'确认发布':'下一步'} cancelText="取消" confirmLoading={guard.pending} closable={!guard.pending} keyboard={!guard.pending} maskClosable={!guard.pending} cancelButtonProps={{disabled:guard.pending}} okButtonProps={{disabled:!canPublish||selected.length===0||(!draft&&expectedReplaceId!==replaceId)}} onOk={()=>draft?void submit():prepare()}
 footer={(_, {OkBtn,CancelBtn})=><Space>{draft&&!attempted&&<Button onClick={()=>{setDraft(null);setError(null)}}>返回编辑</Button>}<CancelBtn/><OkBtn/></Space>}>
 <Space orientation="vertical" size="middle" style={{width:'100%'}}>
 <Descriptions size="small" column={1} items={[{key:'device',label:'目标设备',children:device.displayName+' · '+device.assetCode}]}/>
 <RequestAlert error={error}/>
 {!draft&&expectedReplaceId!==replaceId&&<Alert type="warning" title="当前清单已变化，请关闭后重新选择。"/>}
 {draft?<>{draft.replaceDistributionId&&<Alert type="warning" showIcon title="将替换当前清单，停止旧清单尚未执行的项目。"/>}
 <Typography.Text>共 {selected.length} 项，发布成功不代表安装成功。</Typography.Text>
 <List size="small" dataSource={selected} renderItem={item=><List.Item key={item.appId}><Space orientation="vertical" size={0}><Typography.Text strong>{item.name}</Typography.Text><Typography.Text type="secondary" style={{overflowWrap:'anywhere'}}>{item.packageName} · 版本 ID {item.versionId}</Typography.Text></Space></List.Item>}/></>:<>
 <Input.Search aria-label="搜索分发应用" placeholder="搜索应用名称或包名" allowClear onSearch={v=>{setSearch(v);setPage(1)}}/>
 <RequestAlert error={apps.error} onRetry={()=>void apps.refetch()}/>
 <Typography.Text type="secondary">可选已上架应用的当前批准版本，最多 50 项。</Typography.Text>
 <List size="small" loading={apps.isFetching} dataSource={options} locale={{emptyText:'本页没有可分发应用'}} renderItem={app=><List.Item key={app.appId}><Checkbox checked={selected.some(i=>i.appId===app.appId)} disabled={!selected.some(i=>i.appId===app.appId)&&selected.length>=50} onChange={e=>toggle(app,e.target.checked)}><Space orientation="vertical" size={0}><Typography.Text strong>{app.displayName}</Typography.Text><Typography.Text type="secondary">{app.packageName}</Typography.Text></Space></Checkbox></List.Item>}/>
 <Pagination size="small" current={page} pageSize={20} total={apps.data?.total??0} showSizeChanger={false} onChange={setPage}/>
 <Space wrap><Typography.Text strong>已选 {selected.length} 项</Typography.Text>{selected.map(item=><Tag key={item.appId} closable onClose={()=>setSelected(old=>old.filter(i=>i.appId!==item.appId))}>{item.name}</Tag>)}</Space></>}
 </Space></Modal>
}
