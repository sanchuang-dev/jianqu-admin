import {App} from 'antd'
import {QueryClient,QueryClientProvider} from '@tanstack/react-query'
import {MemoryRouter} from 'react-router'
import {fireEvent,render,screen} from '@testing-library/react'
import {afterEach,describe,expect,it,vi} from 'vitest'
import type {Session} from '@starter/contracts'
import {api} from '../../shared/api'
import {DeviceOpsPage} from './DeviceOpsPage'
const deviceId='2b2740c2-c8b9-4f30-8af7-3ac882b332db'
const appId='8b2740c2-c8b9-4f30-8af7-3ac882b332db'
const taskId='9b2740c2-c8b9-4f30-8af7-3ac882b332db'
const session:Session={user:{id:deviceId,username:'fixture',role:'operator',nickname:null,avatarUrl:null},csrfToken:'a'.repeat(64)}
afterEach(()=>vi.restoreAllMocks())
function setup(role:'admin'|'operator',enabled:boolean){
 vi.spyOn(api,'getDevice').mockResolvedValue({deviceId,assetCode:'ISOLATED',displayName:'验收设备',terminalType:null,status:'enabled',paired:true,revision:1,createdAt:1,updatedAt:1,pairedAt:1,lastPairedAt:1,lastRevokedAt:null,pairingCodeExpiresAt:null,pairingAvailable:true})
 vi.spyOn(api,'getDeviceAppOps').mockResolvedValue({deviceId,appOpsEnabled:enabled,appOpsRevision:1,lastContactAt:null,capabilities:null,observations:null})
 const task={taskId,deviceId,appId,environment:'TEST',packageName:'com.example.appops',action:'INSTALL',versionId:appId,target:null,expectedInstalledVersionCode:null,expectedSignerSha256:null,status:'UNKNOWN',stopRequested:false,lastEventSeq:2,createdAt:1,updatedAt:1,claimedAt:1,lastObserved:null,failureReason:'STATE_UNKNOWN'} as const
 vi.spyOn(api,'listAppOpsTasks').mockResolvedValue({rows:[task],total:1})
 vi.spyOn(api,'getAppOpsTask').mockResolvedValue(task)
 const client=new QueryClient({defaultOptions:{queries:{retry:false}}})
 render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/device-ops?deviceId='+deviceId]}><App><DeviceOpsPage session={{...session,user:{...session.user,role}}}/></App></MemoryRouter></QueryClientProvider>)
}
describe('device operations',()=>{
 it('opens observation drawer and preserves uncertainty for empty observations',async()=>{
  setup('operator',true)
  await screen.findByText('结果未知',{exact:true})
  fireEvent.click(screen.getByRole('button',{name:'最近应用观测（0）'}))
  expect(await screen.findByText('最近应用观测',{exact:true})).toBeTruthy()
  expect(await screen.findByText('暂无观测，不能推断未安装。')).toBeTruthy()
 })
 it('shows grouped task details and the unknown receipt reason',async()=>{
  setup('operator',true)
  await screen.findByText('结果未知',{exact:true})
  fireEvent.click(screen.getByRole('button',{name:/^详\s*情$/}))
  expect(await screen.findByRole('heading',{name:'结果未知'})).toBeTruthy()
  expect(screen.getByText('基本信息')).toBeTruthy()
  expect(screen.getByText('执行回执')).toBeTruthy()
  expect(screen.getByText('结果无法确定')).toBeTruthy()
 })
 it('shows real unknown outcome to operator without write controls',async()=>{
  setup('operator',true)
  expect(await screen.findByText('结果未知',{exact:true})).toBeTruthy()
  expect(screen.queryByRole('button',{name:'创建任务'})).toBeNull()
  expect(screen.queryByRole('button',{name:/^停\s*用$/})).toBeNull()
  expect(screen.queryByText('已成功',{exact:true})).toBeNull()
 })
 it('blocks creation when the device has not been authorized',async()=>{
  setup('admin',false)
  expect(await screen.findByText('未启用',{exact:true})).toBeTruthy()
  expect((screen.getByRole('button',{name:'创建任务'}) as HTMLButtonElement).disabled).toBe(true)
 })
 it('opens read-only batch distribution and does not expose publication to operators',async()=>{
  vi.spyOn(api,'getCurrentAppOpsDistribution').mockResolvedValue({distribution:null})
  setup('operator',true)
  await screen.findByText('结果未知',{exact:true})
  fireEvent.click(screen.getByRole('button',{name:'批量分发'}))
  expect(await screen.findByText('暂无分发清单')).toBeTruthy()
  expect(screen.queryByRole('button',{name:'发布清单'})).toBeNull()
 })
 it('blocks publication until the device is authorized',async()=>{
  vi.spyOn(api,'getCurrentAppOpsDistribution').mockResolvedValue({distribution:null})
  setup('admin',false)
  await screen.findByText('未启用',{exact:true})
  fireEvent.click(screen.getByRole('button',{name:'批量分发'}))
  expect(await screen.findByText('暂无分发清单')).toBeTruthy()
  expect(screen.queryByRole('button',{name:'发布清单'})).toBeNull()
 })
})
