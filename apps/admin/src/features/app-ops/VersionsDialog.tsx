import {useState} from 'react'
import {App,Button,Descriptions,Modal,Space,Tag,Typography,Upload} from 'antd'
import {useQuery,useQueryClient} from '@tanstack/react-query'
import type {AppOpsApp,AppOpsVersion,Session} from '@starter/contracts'
import {api,errorMessage} from '../../shared/api'
import {RequestAlert,useOperationFeedback,useSubmitGuard} from '../../shared/feedback'
import {DataPanel,type PanelColumn,type PanelQuery} from '../../shared/components/DataPanel'
import {date,versionLabels} from './display'

type Filters=Record<string,never>
const initialFilters:Filters={}
export function VersionsDialog({session,appId,initial,onClose}:{session:Session;appId:string;initial:AppOpsApp;onClose:()=>void}){
 const admin=session.user.role==='admin'
 const key=['account',session.user.id,'app-ops'] as const
 const qc=useQueryClient(),feedback=useOperationFeedback(),guard=useSubmitGuard()
 const {modal}=App.useApp()
 const [query,setQuery]=useState<PanelQuery<Filters,never>>({filters:{},page:1,pageSize:20})
 const [app,setApp]=useState(initial)
 const [file,setFile]=useState<File|null>(null)
 const [error,setError]=useState<unknown>(null)
 const [selected,setSelected]=useState<AppOpsVersion|null>(null)
 const list=useQuery({queryKey:[...key,'versions',appId,query.page,query.pageSize],queryFn:({signal})=>api.listAppOpsVersions(appId,{page:query.page,pageSize:query.pageSize},signal)})
 async function refresh(){await qc.invalidateQueries({queryKey:key})}
 async function upload(){
  if(!admin||!file)return
  await guard.run(async()=>{setError(null);try{await api.uploadAppOpsVersion(appId,file,session.csrfToken);setFile(null);feedback.success('APK 已校验并进入待审核');await refresh()}catch(e){setError(e)}})
 }
 function confirm(title:string,content:string,action:()=>Promise<unknown>,danger=false){
  if(!admin||guard.pending)return
  modal.confirm({title,content,okText:'确认',cancelText:'取消',okButtonProps:{danger},onOk:async()=>{try{await action();feedback.success('操作已保存');await refresh()}catch(e){feedback.failure(e);throw e}}})
 }
 function distribution(v:AppOpsVersion|null){
  confirm(v?'上架此版本？':'下架应用？',v?'仅分发已批准的版本；上架不会自动安装。':'下架会阻止新的安装或升级许可，已提交系统的操作不保证撤销。',async()=>{const next=await api.updateAppOpsDistribution(appId,{listed:!!v,currentVersionId:v?.versionId??null},session.csrfToken);setApp(next)},!v)
 }
 const columns:PanelColumn<AppOpsVersion,never>[]=[
  {key:'version',title:'版本',width:125,hideable:false,render:(_,r)=><Space orientation="vertical" size={0}><Typography.Text strong>{r.versionName}</Typography.Text><Typography.Text type="secondary">{r.versionCode}</Typography.Text></Space>},
  {key:'status',title:'审核状态',width:120,render:(_,r)=><Space wrap><Tag color={r.status==='APPROVED'?'blue':r.status==='WITHDRAWN'?'default':'orange'}>{versionLabels[r.status]}</Tag>{app.currentVersionId===r.versionId&&app.listed&&<Tag>当前上架</Tag>}</Space>},
  {key:'size',title:'文件大小',width:95,render:(_,r)=>(r.sizeBytes/1048576).toFixed(2)+' MB'},
  {key:'minSdk',title:'最低 API',dataIndex:'minSdk',width:90},
  {key:'date',title:'上传时间',dataIndex:'createdAt',width:175,render:date},
 ]
 return <Modal title={app.displayName+' · 版本管理'} open width={1000} onCancel={()=>{if(!guard.pending)onClose()}} footer={<Button disabled={guard.pending} onClick={onClose}>关闭</Button>} closable={!guard.pending} maskClosable={!guard.pending} keyboard={!guard.pending}>
 <Descriptions size="small" column={1} items={[{key:'package',label:'包名',children:app.packageName},{key:'distribution',label:'分发状态',children:app.listed?'已上架':'未上架'},{key:'source',label:'来源',children:app.source},{key:'permission',label:'分发授权',children:app.distributionAuthorization}]}/>
 <RequestAlert error={error}/>
 <DataPanel<AppOpsVersion,Filters,never> id="app-ops-versions" label="APK 版本" rowKey={r=>r.versionId} query={query} onQueryChange={setQuery} initialFilters={initialFilters} filters={[]} columns={columns} data={{rows:list.data?.rows??[],total:list.data?.total??0,loading:list.isFetching,error:list.isError?new Error(errorMessage(list.error)):undefined}} onRefresh={()=>void list.refetch()} fillRemainingHeight={false}
 toolbarExtra={admin&&<Space wrap><Upload accept=".apk" maxCount={1} disabled={guard.pending} beforeUpload={f=>{if(!f.name.toLowerCase().endsWith('.apk')||f.size>268435456||f.size===0){setError(new Error('请选择不超过 256 MiB 的 APK'));return Upload.LIST_IGNORE}setFile(f);setError(null);return false}} fileList={file?[{uid:'local',name:file.name,size:file.size}]:[]} onRemove={()=>{if(guard.pending)return false;setFile(null);return true}}><Button disabled={guard.pending}>选择 APK</Button></Upload><Button type="primary" disabled={!file||guard.pending} loading={guard.pending} onClick={()=>void upload()}>上传校验</Button>{app.listed&&<Button danger onClick={()=>distribution(null)}>下架</Button>}</Space>}
 rowActions={r=>[{key:'details',label:'详情',onClick:()=>setSelected(r)},...(admin?[...(r.status==='STAGED'?[{key:'approve',label:'批准',onClick:()=>confirm('批准版本？','确认签名、版本及分发授权已核对。',()=>api.setAppOpsVersionStatus(r.versionId,'APPROVED',session.csrfToken))}]:[]),...(r.status==='APPROVED'&&(!app.listed||app.currentVersionId!==r.versionId)?[{key:'list',label:'上架',onClick:()=>distribution(r)}]:[]),...(r.status!=='WITHDRAWN'&&app.currentVersionId!==r.versionId?[{key:'withdraw',label:'撤回',danger:true,primary:false,onClick:()=>confirm('撤回版本？','撤回后不可重新批准；新任务无法使用该版本。',()=>api.setAppOpsVersionStatus(r.versionId,'WITHDRAWN',session.csrfToken),true)}]:[])]:[])]}/>
 <Modal title="APK 校验详情" open={selected!==null} onCancel={()=>setSelected(null)} footer={<Button onClick={()=>setSelected(null)}>关闭</Button>}><Descriptions column={1} size="small" items={selected?[{key:'code',label:'版本号',children:selected.versionCode},{key:'name',label:'版本名称',children:selected.versionName},{key:'size',label:'文件字节数',children:selected.sizeBytes},{key:'sha',label:'SHA-256',children:<Typography.Text copyable style={{overflowWrap:'anywhere'}}>{selected.sha256}</Typography.Text>},{key:'signer',label:'签名 SHA-256',children:<Typography.Text copyable style={{overflowWrap:'anywhere'}}>{selected.signerSha256}</Typography.Text>},{key:'api',label:'最低 API',children:selected.minSdk},{key:'abi',label:'ABI',children:selected.abis.join(', ')||'无原生库限制'},{key:'approved',label:'批准时间',children:date(selected.approvedAt)}]:[]}/></Modal>
 </Modal>
}
