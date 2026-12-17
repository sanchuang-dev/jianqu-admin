import {useState} from 'react'
import {Button, Form, Input, InputNumber, Modal, Select, Space, Tag, Typography} from 'antd'
import {useQuery,useQueryClient} from '@tanstack/react-query'
import {useSearchParams} from 'react-router'
import {appOpsAppCreateSchema,appOpsAppEditSchema,appOpsAppListQuerySchema,type AppOpsApp,type AppOpsAppCreate,type Session} from '@starter/contracts'
import {api,errorMessage} from '../../shared/api'
import {RequestAlert,RequestPageError,fieldErrorsFor,useOperationFeedback,useSubmitGuard} from '../../shared/feedback'
import {DataPanel,type PanelColumn,type PanelQuery} from '../../shared/components/DataPanel'
import {PageHeader} from '../../components/PageHeader'
import {CategoryDialog} from './CategoryDialog'
import {BatchListingDialog} from './BatchListingDialog'
import {VersionsDialog} from './VersionsDialog'
import {date} from './display'

type Filters={search?:string;functionalCategoryId?:string}
const initialFilters:Filters={}
const columns:PanelColumn<AppOpsApp,never>[]=[
 {key:'name',title:'应用名称',dataIndex:'displayName',hideable:false,width:180},
 {key:'package',title:'包名',dataIndex:'packageName',width:250,ellipsis:true},
 {key:'kind',title:'类型',width:110,render:(_,r)=>r.kind==='LAUNCHER'?'Launcher':'第三方应用'},
 {key:'benefits',title:'生活福利',width:110,render:(_,r)=>r.category==='LIFE_BENEFITS'?'是':'—'},
 {key:'listed',title:'分发状态',width:100,render:(_,r)=><Tag color={r.listed?'blue':'default'}>{r.listed?'已上架':'未上架'}</Tag>},
 {key:'updated',title:'更新时间',dataIndex:'updatedAt',width:180,render:date},
]
export function AppAssetsPage({session}:{session:Session}){
 const admin=session.user.role==='admin'
 const key=['account',session.user.id,'app-ops'] as const
 const qc=useQueryClient(),feedback=useOperationFeedback(),guard=useSubmitGuard()
 const [params,setParams]=useSearchParams()
 const categories=useQuery({queryKey:[...key,'categories'],queryFn:({signal})=>api.listAppOpsCategories(signal)})
 const [manageCategories,setManageCategories]=useState(false)
 const categoryOptions=(categories.data?.rows??[]).map(c=>({value:c.categoryId,label:c.name}))
 const classifiedColumns:PanelColumn<AppOpsApp,never>[]=[...columns.slice(0,3),{key:'category',title:'功能分类',width:140,render:(_,r)=>r.functionalCategoryId?(categoryOptions.find(c=>c.value===r.functionalCategoryId)?.label??'分类待加载'):'—'},...columns.slice(3)]
 const parsed=appOpsAppListQuerySchema.safeParse({search:params.get('search')||undefined,functionalCategoryId:params.get('functionalCategoryId')||undefined,page:params.get('page')||1,pageSize:params.get('pageSize')||20})
 const query:PanelQuery<Filters,never>=parsed.success?{page:parsed.data.page,pageSize:parsed.data.pageSize,filters:{search:parsed.data.search,functionalCategoryId:parsed.data.functionalCategoryId}}:{page:1,pageSize:20,filters:{}}
 const list=useQuery({queryKey:[...key,'apps',parsed.success?parsed.data:null],enabled:parsed.success,queryFn:({signal})=>api.listAppOpsApps(appOpsAppListQuerySchema.parse({...query.filters,page:query.page,pageSize:query.pageSize}),signal)})
 const [editor,setEditor]=useState<AppOpsApp|'new'|null>(null)
 const [listing,setListing]=useState(false)
 const [versions,setVersions]=useState<AppOpsApp|null>(null)
 const [error,setError]=useState<unknown>(null)
 const [form]=Form.useForm<AppOpsAppCreate>()
 const kind=Form.useWatch('kind',form)
 function open(row:AppOpsApp|'new'){
  setError(null);form.resetFields();setEditor(row)
  form.setFieldsValue(row==='new'?{kind:'THIRD_PARTY',category:'LIFE_BENEFITS',sortOrder:0,description:'',iconUrl:null}: {kind:row.kind,packageName:row.packageName,displayName:row.displayName,category:row.category,functionalCategoryId:row.functionalCategoryId,sortOrder:row.sortOrder,description:row.description,source:row.source,distributionAuthorization:row.distributionAuthorization,iconUrl:row.iconUrl})
 }
 async function save(values:AppOpsAppCreate){
  if(!admin||!editor)return
  await guard.run(async()=>{
   setError(null)
   const {kind,packageName,...editable}=values
   const body={...editable,category:kind==='LAUNCHER'?null:editable.category??null,functionalCategoryId:kind==='LAUNCHER'?null:editable.functionalCategoryId??null,iconUrl:editable.iconUrl?.trim()||null}
   const validated=editor==='new'?appOpsAppCreateSchema.safeParse({...body,kind,packageName}):appOpsAppEditSchema.safeParse(body)
   if(!validated.success){form.setFields(validated.error.issues.map(i=>({name:String(i.path[0]) as keyof AppOpsAppCreate,errors:['输入格式无效']})));return}
   try{
    if(editor==='new')await api.createAppOpsApp(appOpsAppCreateSchema.parse(validated.data),session.csrfToken)
    else await api.editAppOpsApp(editor.appId,appOpsAppEditSchema.parse(validated.data),session.csrfToken)
    setEditor(null);feedback.success('应用档案已保存');await qc.invalidateQueries({queryKey:key})
   }catch(e){setError(e);form.setFields(fieldErrorsFor(e,['packageName','displayName','source','distributionAuthorization','category','functionalCategoryId','sortOrder','description','iconUrl'] as const))}
  })
 }
 return <div className="page"><PageHeader title="应用管理" description="登记授权分发的应用、验证 APK、审核版本及管理上架。"/>
 {!parsed.success?<RequestPageError title="查询条件无效" error={new Error('Invalid query')} onRetry={()=>setParams({})}/>:<DataPanel<AppOpsApp,Filters,never> id="app-ops-assets" label="应用档案" rowKey={r=>r.appId} query={query} initialFilters={initialFilters} filters={[{key:'search',kind:'text',label:'名称 / 包名'},{key:'functionalCategoryId',kind:'select',label:'功能分类',options:[{value:'UNCLASSIFIED',label:'未归类'},...categoryOptions]}]} onQueryChange={q=>{const p=appOpsAppListQuerySchema.safeParse({...q.filters,page:q.page,pageSize:q.pageSize});if(!p.success)return false;setParams(new URLSearchParams(Object.entries(p.data).filter(([,v])=>v!==undefined).map(([k,v])=>[k,String(v)])),{replace:true})}} columns={classifiedColumns} data={{rows:list.data?.rows??[],total:list.data?.total??0,loading:list.isFetching,error:list.isError?new Error(errorMessage(list.error)):undefined}} onRefresh={()=>void list.refetch()} toolbarExtra={<Space wrap>{admin&&<Button onClick={()=>setListing(true)}>批量上架</Button>}<Button onClick={()=>setManageCategories(true)}>分类管理</Button>{admin&&<Button type="primary" onClick={()=>open('new')}>登记应用</Button>}</Space>} renderCard={r=><Space orientation="vertical"><Typography.Text strong>{r.displayName}</Typography.Text><Typography.Text>{r.packageName}</Typography.Text><Tag>{r.listed?'已上架':'未上架'}</Tag></Space>} rowActions={r=>[{key:'versions',label:'版本管理',onClick:()=>setVersions(r)},...(admin?[{key:'edit',label:'编辑',onClick:()=>open(r)}]:[])]}/>}
 <Modal title={editor==='new'?'登记应用':'编辑应用'} open={editor!==null} onCancel={()=>{if(!guard.pending)setEditor(null)}} onOk={()=>form.submit()} okText="保存" cancelText="取消" confirmLoading={guard.pending} maskClosable={!guard.pending} closable={!guard.pending} keyboard={!guard.pending} cancelButtonProps={{disabled:guard.pending}} forceRender>
 <RequestAlert error={error}/><Form form={form} layout="vertical" disabled={guard.pending} onFinish={v=>void save(v)}>
 <Form.Item name="kind" label="应用类型" rules={[{required:true}]}><Select disabled={editor!=='new'} options={[{value:'THIRD_PARTY',label:'第三方应用'},{value:'LAUNCHER',label:'Launcher'}]}/></Form.Item>
 <Form.Item name="packageName" label="包名" rules={[{required:true}]}><Input disabled={editor!=='new'} maxLength={255}/></Form.Item>
 <Form.Item name="displayName" label="应用名称" rules={[{required:true,whitespace:true}]}><Input maxLength={160}/></Form.Item>
 <RequestAlert error={categories.error} onRetry={()=>void categories.refetch()}/>
 <Form.Item name="functionalCategoryId" label="功能分类"><Select disabled={kind==='LAUNCHER'||categories.isError||categories.isPending} allowClear options={categoryOptions}/></Form.Item>
 <Form.Item name="category" label="生活福利栏目"><Select disabled={kind==='LAUNCHER'} allowClear options={[{value:'LIFE_BENEFITS',label:'生活福利'}]}/></Form.Item>
 <Form.Item name="source" label="应用来源" rules={[{required:true,whitespace:true}]}><Input.TextArea maxLength={1000}/></Form.Item>
 <Form.Item name="distributionAuthorization" label="分发授权依据" rules={[{required:true,whitespace:true}]}><Input.TextArea maxLength={1000}/></Form.Item>
 <Form.Item name="description" label="简介"><Input.TextArea maxLength={1000}/></Form.Item>
 <Form.Item name="iconUrl" label="图标路径"><Input maxLength={500} placeholder="同源路径，可留空"/></Form.Item>
 <Form.Item name="sortOrder" label="排序"><InputNumber min={0} precision={0}/></Form.Item>
 </Form></Modal>
 {admin&&listing&&<BatchListingDialog session={session} onClose={()=>setListing(false)}/>}
 {manageCategories&&<CategoryDialog session={session} onClose={()=>setManageCategories(false)}/>}
 {versions&&<VersionsDialog session={session} appId={versions.appId} initial={versions} onClose={()=>setVersions(null)}/>}
 </div>
}
