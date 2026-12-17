import {useState} from 'react'
import {Checkbox,List,Modal,Pagination,Space,Tag,Typography} from 'antd'
import {useQuery,useQueryClient} from '@tanstack/react-query'
import type {Session} from '@starter/contracts'
import {api,errorMessage} from '../../shared/api'
import {RequestAlert,useSubmitGuard} from '../../shared/feedback'

type Candidate=Awaited<ReturnType<typeof api.listAppOpsListingCandidates>>['rows'][number]

export function BatchListingDialog({session,onClose}:{session:Session;onClose:()=>void}){
 const key=['account',session.user.id,'app-ops'] as const
 const qc=useQueryClient(),guard=useSubmitGuard()
 const [page,setPage]=useState(1)
 const [selected,setSelected]=useState<Candidate[]>([])
 const [stage,setStage]=useState<'choose'|'confirm'|'result'>('choose')
 const [results,setResults]=useState<Record<string,string|null>>({})
 const list=useQuery({queryKey:[...key,'listing-candidates',page],enabled:stage==='choose',
  queryFn:({signal})=>api.listAppOpsListingCandidates(page,signal)})
 const pending=selected.filter(row=>results[row.versionId]!==null)
 const choosing=stage==='choose'
 function toggle(row:Candidate,checked:boolean){
  setSelected(old=>{
   const rest=old.filter(i=>i.appId!==row.appId)
   return checked?[...rest,row]:rest
  })
 }
 async function submit(){
  if(session.user.role!=='admin'||guard.pending)return
  if(choosing){setStage('confirm');return}
  if(!pending.length){onClose();return}
  await guard.run(async()=>{
   setStage('result')
   for(const row of pending){
    let failure:string|null=null
    try{
     await api.updateAppOpsDistribution(row.appId,{listed:true,currentVersionId:row.versionId,requireUnlisted:true},session.csrfToken)
    }catch(e){failure=errorMessage(e)}
    setResults(old=>({...old,[row.versionId]:failure}))
   }
   await qc.invalidateQueries({queryKey:key})
  })
 }
 return <Modal open width={680} title={choosing?'批量上架':stage==='confirm'?'确认批量上架':'上架结果'}
  okText={choosing?'下一步':stage==='confirm'?'确认上架':pending.length?'重试未成功项':'返回应用管理'}
  cancelText={stage==='confirm'?'返回':'关闭'} onCancel={()=>{if(!guard.pending){if(stage==='confirm')setStage('choose');else onClose()}}}
  mask={{closable:!guard.pending}} keyboard={!guard.pending} closable={!guard.pending} confirmLoading={guard.pending}
  cancelButtonProps={{disabled:guard.pending}} okButtonProps={{disabled:!selected.length}} onOk={()=>void submit()}>
  {choosing&&<RequestAlert error={list.error} onRetry={()=>void list.refetch()}/>}
  <Typography.Text>{stage==='result'?'已上架 '+(selected.length-pending.length)+' / '+selected.length:'已选 '+selected.length+' / 50 个应用'}</Typography.Text>
  <List loading={choosing&&list.isPending} locale={{emptyText:'暂无可上架的已批准版本'}}
   dataSource={choosing?list.data?.rows??[]:selected} renderItem={row=>{
    const choice=selected.find(i=>i.appId===row.appId)
    const result=results[row.versionId]
    const label=<Space orientation="vertical" size={0} style={{minWidth:0,overflowWrap:'anywhere'}}>
     <Typography.Text strong>{row.displayName} · {row.versionName} ({row.versionCode})</Typography.Text>
     <Typography.Text type="secondary">{row.packageName}</Typography.Text>
    </Space>
    return <List.Item key={row.versionId} style={{flexWrap:'wrap',gap:8}}>
     {choosing?<Checkbox checked={choice?.versionId===row.versionId} disabled={!choice&&selected.length>=50}
      onChange={e=>toggle(row,e.target.checked)}>{label}</Checkbox>:label}
     {stage==='result'&&(result===null?<Tag color="success">已上架</Tag>:result===undefined?<Tag>待处理</Tag>:<Typography.Text type="danger">{result}</Typography.Text>)}
    </List.Item>
   }}/>
  {choosing&&<Pagination simple hideOnSinglePage current={page} total={list.data?.total??0} pageSize={20} onChange={setPage}/>}
 </Modal>
}
