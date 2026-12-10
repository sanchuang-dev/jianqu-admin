import type { AppOpsTaskStatus, AppOpsReason, AppOpsTaskCreate, AppOpsVersionStatus } from '@starter/contracts'
export const taskLabels: Record<AppOpsTaskStatus,string> = {QUEUED:'待领取',CLAIMED:'已领取',DOWNLOADING:'下载中',READY:'已准备',AUTHORIZED:'已授权',AWAITING_USER:'待现场确认',SUBMITTED:'已提交系统',VERIFYING:'核验中',UNKNOWN:'结果未知',SUCCEEDED:'已成功',FAILED:'失败',CANCELLED:'已取消',ABANDONED:'现场核实后终止'}
export const actionLabels: Record<AppOpsTaskCreate['action'],string> = {INSTALL:'安装',UPDATE:'升级',UNINSTALL:'受控卸载',SELF_UPDATE:'桌面自身升级'}
export const versionLabels: Record<AppOpsVersionStatus,string> = {STAGED:'待审核',APPROVED:'已批准',WITHDRAWN:'已撤回'}
export const reasonLabels: Record<AppOpsReason,string> = {NO_CHANGE:'目标版本已存在，无变更',INVALID_APK:'APK 无效',HASH_MISMATCH:'文件摘要不一致',SIGNATURE_MISMATCH:'签名不一致',VERSION_CONFLICT:'版本冲突',INCOMPATIBLE:'设备不兼容',INSUFFICIENT_STORAGE:'存储空间不足',PERMISSION_REQUIRED:'需要设备权限',USER_CANCELLED:'现场取消',NOT_MANAGED:'不是平台托管应用',NETWORK:'网络异常',STOP_REQUESTED:'已请求停止',AUTH_REVOKED:'授权已撤销',SYSTEM_FAILURE:'系统执行失败',STATE_UNKNOWN:'结果无法确定'}
export const terminal = (status:AppOpsTaskStatus) => ['SUCCEEDED','FAILED','CANCELLED','ABANDONED'].includes(status)
export const date = (v:number|null|undefined) => v==null?'暂无记录':new Date(v).toLocaleString('zh-CN',{hour12:false})
export const observationLabels = {INSTALLED:'已安装',ABSENT:'未安装',UNKNOWN:'无法确认'} as const
