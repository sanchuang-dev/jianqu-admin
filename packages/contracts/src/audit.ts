import { z } from 'zod'
import { terminalTypeSchema } from './devices.js'
import { voiceGrantActionSchema } from './voice-grant.js'
import { roleSchema } from './identity.js'

export const auditActionSchema = z.enum([
  'compute.create', 'compute.action', 'compute.approve', 'compute.pause', 'compute.resume', 'compute.revoke',
  'llm.create', 'llm.trial', 'llm.delete',
  'device.voice_grant', 'voice.settings_save', 'voice.probe',
  'sos.handle', 'sos.drill_bind', 'sos.drill_revoke', 'sos.drill_accept', 'sos.drill_progress', 'sos.drill_close',
  'account.create', 'account.edit', 'account.status', 'account.password_reset',
  'record.create', 'record.update', 'record.delete', 'profile.update', 'profile.password_change',
  'device.create', 'device.edit', 'device.status', 'device.pairing_code', 'device.revoke', 'device.enroll',
  'rental_plan.create', 'rental_plan.edit', 'rental_plan.status',
  'rental_order.create', 'rental_order.cancel', 'rental_order.close', 'rental_order.payment', 'rental_order.fulfill', 'rental_order.reconcile', 'rental_order.channel_close_request', 'payment_channel.save_candidate', 'payment_channel.diagnose', 'payment_channel.runtime_change',
  'app.create', 'app.edit', 'app.version.upload', 'app.version.status', 'app.distribution',
  'app.category.create','app.category.edit','app.category.delete',
  'device.app_ops','app.task.create','app.task.stop','app.task.resolve','app.distribution.publish','app.distribution.stop',
])
export const auditActionLabels = {
  'compute.create': '登记计算节点', 'compute.action': '变更计算节点', 'compute.approve': '审批计算节点',
  'compute.pause': '暂停计算节点', 'compute.resume': '恢复计算节点', 'compute.revoke': '撤销计算节点',
  'llm.create': '新增对话模型', 'llm.trial': '模型试聊', 'llm.delete': '删除对话模型',
  'device.voice_grant': '变更语音授权',
  'voice.settings_save': '保存语音服务选择', 'voice.probe': '检测语音服务连通性',
  'sos.drill_bind': '绑定演练老人', 'sos.drill_revoke': '撤销演练绑定',
  'sos.drill_accept': '演练接警', 'sos.drill_progress': '记录演练处置', 'sos.drill_close': '演练办结',
  'sos.handle': '标记求助已处理',
  'account.create': '创建账户', 'account.edit': '编辑账户', 'account.status': '账户启停',
  'account.password_reset': '重置密码', 'record.create': '创建记录', 'record.update': '编辑记录',
  'record.delete': '删除记录', 'profile.update': '修改个人资料', 'profile.password_change': '修改个人密码',
  'device.create': '登记设备', 'device.edit': '编辑设备', 'device.status': '设备启停', 'device.pairing_code': '签发配对码', 'device.revoke': '撤销设备配对', 'device.enroll': '设备注册',
  'rental_plan.create': '创建租赁套餐', 'rental_plan.edit': '编辑租赁套餐', 'rental_plan.status': '租赁套餐上下架',
  'rental_order.create': '创建设备租赁订单', 'rental_order.cancel': '取消租赁订单', 'rental_order.close': '关闭租赁订单', 'rental_order.payment': '确认租赁支付', 'rental_order.fulfill': '履约租赁订单', 'rental_order.reconcile': '发起微信查单', 'rental_order.channel_close_request': '发起微信关单请求',
  'payment_channel.runtime_change': '变更支付渠道运行状态',
  'payment_channel.diagnose': '发起支付接入诊断',
  'payment_channel.save_candidate': '保存支付候选配置',
  'app.create': '创建应用档案', 'app.edit': '编辑应用档案',
  'app.version.upload': '上传应用版本', 'app.version.status': '批准或撤回应用版本',
  'app.distribution': '变更应用分发状态',
  'app.category.create':'新增应用分类','app.category.edit':'编辑应用分类','app.category.delete':'删除应用分类',
  'device.app_ops':'变更设备运维授权','app.task.create':'创建应用任务','app.task.stop':'停止应用任务','app.task.resolve':'现场核实并结案','app.distribution.publish':'发布应用分发清单','app.distribution.stop':'停止应用分发清单',
} as const
export const auditOutcomeSchema = z.enum(['success', 'denied', 'failed'])
export const auditOutcomeLabels = { success: '成功', denied: '拒绝', failed: '失败' } as const
export const auditResourceSchema = z.enum(['account', 'record', 'device', 'rental_plan', 'rental_order', 'lease', 'payment_channel', 'app', 'sos', 'voice_settings', 'compute_node'])
export const auditDetailsSchema = z.object({
  role: roleSchema.optional(),
  enabled: z.boolean().optional(),
  terminalType: terminalTypeSchema.nullable().optional(),
  listed: z.boolean().optional(),
  revision: z.int().positive().optional(),
  voiceAction: voiceGrantActionSchema.optional(),
  voiceExpiresAt: z.int().positive().optional(),
  kind: z.enum(['chat', 'speech', 'transcription']).optional(),
  reachable: z.boolean().optional(),
  versionStatus: z.enum(['STAGED', 'APPROVED', 'WITHDRAWN']).optional(),
}).strict()
export const auditEventSchema = z.object({
  id: z.uuid(), occurredAt: z.number().int().nonnegative(),
  actorId: z.uuid().nullable(), actorUsername: z.string().nullable(), actorRole: roleSchema.nullable(),
  action: auditActionSchema, resourceType: auditResourceSchema, resourceId: z.uuid().nullable(),
  outcome: auditOutcomeSchema, errorCode: z.string().max(64).nullable(), requestId: z.uuid(),
  details: auditDetailsSchema,
}).strict()
export const auditListSchema = z.object({ rows: z.array(auditEventSchema), total: z.number().int().nonnegative() })
export const auditListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  action: auditActionSchema.optional(), outcome: auditOutcomeSchema.optional(),
  actorUsername: z.string().trim().toLowerCase().max(64).optional(),
  resourceId: z.uuid().optional(), requestId: z.uuid().optional(),
  from: z.coerce.number().int().nonnegative().max(8640000000000000).optional(),
  to: z.coerce.number().int().nonnegative().max(8640000000000000).optional(),
}).strict().refine(q => q.from === undefined || q.to === undefined || q.from <= q.to, { message: 'Invalid time range', path: ['to'] })
export type AuditAction = z.infer<typeof auditActionSchema>
export type AuditEvent = z.infer<typeof auditEventSchema>
export type AuditDetails = z.infer<typeof auditDetailsSchema>
export type AuditListQuery = z.infer<typeof auditListQuerySchema>
