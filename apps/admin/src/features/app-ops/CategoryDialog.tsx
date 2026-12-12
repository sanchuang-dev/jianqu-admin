import {useState} from 'react'
import {App,Button,Form,Input,InputNumber,Modal,Select,Space,Table} from 'antd'
import {useQuery,useQueryClient} from '@tanstack/react-query'
import {appOpsFunctionalCategoryInputSchema,type AppOpsFunctionalCategory,type AppOpsFunctionalCategoryInput,type Session} from '@starter/contracts'
import {api,errorMessage} from '../../shared/api'
import {RequestAlert,useSubmitGuard,useOperationFeedback} from '../../shared/feedback'

const columns=[{value:'CONTENT_AV',label:'影音娱乐'},{value:'CONTENT_NEWS',label:'建政栏目'},{value:'STOREFRONT',label:'本地生活'},{value:'SERVICES',label:'我的服务'},{value:'CONTENT_HEALTH',label:'健康中心'}] as const
export function CategoryDialog({session,onClose}:{session:Session;onClose:()=>void}){
 const admin=session.user.role==='admin',key=['account',session.user.id,'app-ops'] as const
 const qc=useQueryClient(),feedback=useOperationFeedback(),guard=useSubmitGuard(),{modal}=App.useApp()
 const list=useQuery({queryKey:[...key,'categories'],queryFn:({signal})=>api.listAppOpsCategories(signal)})
 const [editing,setEditing]=useState<AppOpsFunctionalCategory|'new'|null>(null)
 const [error,setError]=useState<unknown>(null)
 const [form]=Form.useForm<AppOpsFunctionalCategoryInput>()
 function edit(row:AppOpsFunctionalCategory|'new'){
  setError(null);setEditing(row);form.resetFields();form.setFieldsValue(row==='new'?{name:'',column:null,sortOrder:0}:{name:row.name,column:row.column,sortOrder:row.sortOrder})
 }
 async function save(values:AppOpsFunctionalCategoryInput){
  if(!admin||!editing)return
  await guard.run(async()=>{
   setError(null);const body=appOpsFunctionalCategoryInputSchema.safeParse({...values,column:values.column??null})
   if(!body.success){form.setFields(body.error.issues.map(i=>({name:String(i.path[0]) as keyof AppOpsFunctionalCategoryInput,errors:['输入格式无效']})));return}
   try{
    if(editing==='new')await api.createAppOpsCategory(body.data,session.csrfToken)
    else await api.editAppOpsCategory(editing.categoryId,body.data,session.csrfToken)
    setEditing(null);feedback.success('分类已保存');await qc.invalidateQueries({queryKey:key})
   }catch(e){setError(e)}
  })
 }
 function remove(row:AppOpsFunctionalCategory){
  modal.confirm({title:'删除分类',content:'确定删除「'+row.name+'」？有应用引用时必须先调整归类。',okText:'删除',okButtonProps:{danger:true},cancelText:'取消',onOk:async()=>{
   try{await api.deleteAppOpsCategory(row.categoryId,session.csrfToken);feedback.success('分类已删除');await qc.invalidateQueries({queryKey:key})}
   catch(e){setError(e);throw new Error(errorMessage(e))}
  }})
 }
 return <Modal title="应用分类管理" open width={720} onCancel={()=>{if(!guard.pending)onClose()}} footer={<Button onClick={onClose} disabled={guard.pending}>关闭</Button>} maskClosable={!guard.pending}>
 <RequestAlert error={list.error??error} onRetry={list.isError?()=>void list.refetch():undefined}/>
 {admin&&<Button type="primary" onClick={()=>edit('new')} disabled={guard.pending}>新增分类</Button>}
 <Table size="small" rowKey="categoryId" dataSource={list.data?.rows??[]} loading={list.isFetching} pagination={false} columns={[
 {title:'名称',dataIndex:'name',key:'name'},
 {title:'桌面栏目',key:'column',render:(_,r)=>columns.find(c=>c.value===r.column)?.label??'不映射'},
 {title:'排序',dataIndex:'sortOrder',key:'sortOrder'},
 ...(admin?[{title:'操作',key:'actions',render:(_:unknown,r:AppOpsFunctionalCategory)=><Space><Button type="link" onClick={()=>edit(r)} disabled={guard.pending}>编辑</Button><Button type="link" danger onClick={()=>remove(r)} disabled={guard.pending}>删除</Button></Space>}]:[]),
 ]}/>
 {editing&&<Form form={form} layout="vertical" onFinish={v=>void save(v)} disabled={guard.pending}>
 <Form.Item name="name" label="分类名称" rules={[{required:true,whitespace:true}]}><Input maxLength={80}/></Form.Item>
 <Form.Item name="column" label="桌面栏目"><Select allowClear options={[...columns]} placeholder="不映射"/></Form.Item>
 <Form.Item name="sortOrder" label="排序" rules={[{required:true}]}><InputNumber min={0} precision={0}/></Form.Item>
 <Space><Button type="primary" htmlType="submit" loading={guard.pending}>保存分类</Button><Button onClick={()=>{setEditing(null);setError(null)}}>取消编辑</Button></Space>
 </Form>}
 </Modal>
}
