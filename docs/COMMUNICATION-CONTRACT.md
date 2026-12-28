# 前后端通信与反馈契约

## 目标与边界

面向 Agent 的应用生产基建。API、Admin 与 H5 共享接口、错误语义和处理规则，不共享框架特有 UI。后端 Hono 是权限与数据的唯一权威；前端使用统一 api-client，不在页面直接调用 fetch / uni.request。仅传输适配器访问平台网络接口。

## 单一真相源

- packages/contracts：Zod 请求/响应 Schema、分页、服务端错误码及 HTTP 状态、默认中文提示与错误语义。错误结构为 { error: { code, message, requestId, fields? } }。fields 是可选的 { field, message } 数组，仅用于已知输入字段，不返回原始输入或内部异常。
- packages/api-client：业务 API 方法、JSON/204 校验、CSRF 头、错误归类、请求超时和取消；不依赖 React、Vue、Ant Design 或 uni-app，不主动弹窗、不导航、不读写业务缓存。
- apps/api：通过契约生成错误状态与安全公开文案，验证每次权限和写请求。
- Admin：fetch，同源 /api，HttpOnly Cookie；TanStack Query 管理服务端状态，Ant Design App/Message/Modal/Form/Result/Alert 与已有 DataPanel 负责展示。
- H5：uni.request，同源 /api；当前仅验证真实健康请求。H5 业务会话、UI 反馈组件另行实现；小程序/App 需验证平台认证、地址、取消能力，不承诺兼容。

## 用户身份

- 登录与会话响应中的 user.avatarUrl 为可空字符串，默认 null；兼容旧响应缺省字段。只接受 HTTPS 图片地址或同源根相对路径，不接受 data/blob、带凭据地址或协议相对路径。服务端不代理、不抓取头像。
- 头像字段迁移（0001）保留原账户、密码和会话；账户角色迁移（0002）的会话处理见下一节。头像是展示信息，不参与鉴权。Admin 复用 UserAvatar，缺省或图片失败时显示用户名首字母；头像地址可在个人资料修改；文件上传与 H5 业务身份页面不在本次范围。

## 后台账户管理

- 固定角色：admin（超级管理员）、operator（运营员）。两者均可访问业务记录；只有 admin 可访问账户管理、运行环境与操作日志。旧 viewer 迁移为 operator，旧 viewer 会话撤销，其他账户、密码、资料与管理员会话保留。历史创建时间不可知时保持 null。
- GET /accounts 支持 search、role、status、page、pageSize；POST /accounts 新建；PUT /accounts/:id 编辑；PUT /accounts/:id/status 启停；PUT /accounts/:id/password 重置密码（204）。账号名不可修改，不提供物理删除入口。响应只返回公共账户字段。
- PUT /auth/profile 修改自己的昵称和头像地址；PUT /auth/password 验证当前密码并修改（204），清除会话后重新登录。所有写请求校验 Origin、CSRF。登录更新最后登录时间。
- 禁止管理员停用/降级自己、通过管理员接口重置自身密码；数据库约束保护最后一位启用的超级管理员。角色、启用状态、密码哈希变化由数据库触发器撤销全部会话。账号冲突使用 username_taken，受保护操作使用 account_protected。
- 账户管理与资料页复用 DataPanel、UserAvatar 和公共反馈体系。不得自造权限矩阵、密码默认值或绕过服务端鉴权。

## 操作日志

- GET /system/audit（外部 /api/system/audit）仅超级管理员可读；统一使用共享 auditListQuerySchema、auditListSchema 和 listAuditEvents，不提供日志写入或删除 API。
- 真实业务变更和成功审计原子提交；失败/拒绝按审计契约独立留痕。错误码复用 errors.ts，不记录凭证和任意业务正文。
- Admin 通过 DataPanel 使用服务端查询、分页和状态反馈；时间范围由本地日期转换成含首尾的 UTC epoch 毫秒，详情只读。范围和事务约束见 [审计契约](AUDIT.md)。

## 错误与行为

错误码的实际清单在 packages/contracts/src/errors.ts，本文不复制完整字典，防止漂移。
- invalid_input：已知字段错误进入 Form.Item；未知或非字段错误显示表单内 Alert，保留输入与请求编号。
- invalid_credentials：登录表单内提示，不触发会话失效处理。
- unauthenticated：会话边界重新验证登录，确认失效回登录页并清理账户缓存；保留原路径。不重复弹 Toast。
- forbidden：页面读取不可用用 Result 403；单项操作拒绝用当前位置的 Alert/Message。
- not_found：独立资源页用 Result 404；列表内操作保留页面并提示。
- csrf_denied / origin_denied：提示安全校验失败，不自动重放写操作。
- rate_limited / conflict / body_too_large：上下文内可读提示；由业务决定如何恢复。
- internal_error / database_unavailable：可恢复的读错误提供重试，写错误保留上下文并提示。
- 客户端 network_error / request_timeout / invalid_response / request_failed：共享安全默认提示。用户取消不弹错误。未知服务端码保留追踪号，使用通用文案，不直接展示任意服务端消息。

## UI 规范

| 场景 | Admin 实现 | H5 目标 |
| --- | --- | --- |
| 操作成功/轻量失败 | App.useApp().message | uni.showToast 或统一轻量反馈 |
| 首次加载 | Spin/Skeleton，DataPanel loading | 页面骨架/加载状态 |
| 空数据 | DataPanel/Empty | Empty 状态 |
| 读取失败 | 页面 Result 或局部 Alert + 重试 | 页面/局部错误 + 重试 |
| 无权限/资源不存在 | Result 403/404（整页）；局部错误保留上下文 | 同语义页面/局部提示 |
| 表单错误 | Form.setFields + 表单 Alert（非字段错误） | 字段与表单内提示 |
| 危险写操作 | Modal.confirm，等待实际 Promise | 原生确认弹窗，等待实际结果 |
| 提交中 | Button/Modal loading，锁定表单，防重复 | 禁用提交按钮、防重复 |
| 会话失效 | Session boundary，原路由保留 | 后续按平台适配 |

不要创建与 Ant Design 平行的 Button、Input、Modal、Toast 或设计 token。只抽取错误到 UI 的语义桥接与确有重复的逻辑；页面拥有反馈位置和操作文案，DataPanel 继续拥有列表展示状态。一个失败只由一个场景负责展示。认证失效由会话边界消费，页面不额外弹失效消息。成功提示必须在实际成功后出现。

## 请求策略

默认总时限 15 秒，支持调用方 AbortSignal；适配器必须在取消时停止传输。请求库不默认重试任何请求；后续可按读操作显式配置有限重试，不允许自动重放写操作。写操作超时可能已提交，提示先确认状态后再操作；防重复点击不等同于服务端幂等键。现有 Cookie / Origin / CSRF 安全模型不变。分页继续复用 listQuerySchema。成功无内容要求 HTTP 204；不得把 HTML fallback 当成成功。

## 本轮验收

先实现后端错误契约、共享客户端及 Admin 的真实登录/列表/表单/删除反馈；H5 只迁移健康检查。验证错误码/HTTP 状态、未知码与异常响应、超时取消、字段错误、会话失效、非重复反馈，以及两端真实连通。后续才实现 H5 完整反馈组件和业务页。测试样例可供组件验收，但不得冒充真实业务数据。


## 历史实施与验收记录（通信契约初次落地，非当前回归结果）

- Windows：全工作区类型检查、Oxlint（0 错误、0 警告）、API/Admin/H5 生产构建通过。
- 回归测试：服务端 13 项、共享客户端 6 项、Admin 52 项，合计 71 项全部通过。
- Edge 测试响应：字段错误落入实际表单、保留输入、不重复提示、403 Result、会话失效返回登录页。
- Edge 真实 H5：通过 uni.request 适配器与共享客户端访问真实 Hono/SQLite 健康接口。
- Edge 生产 Admin：在独立临时 SQLite 与随机测试账号、临时本地 HTTP 端口上使用实际构建产物，完成登录失败/成功、深链接、创建/编辑/刷新/删除、移动导航、退出和只读角色验证；测试数据已清除，未停止原有预览服务。
- 未改变 Cookie/Origin/CSRF 权限规则、数据库结构、设计配色。未引入第三方依赖，仅增加 workspace package。
- 仍待完成：H5 业务身份与反馈组件，小程序/App 适配，Linux CI 和正式部署；保留既有 H5 编译器兼容警告、Admin 大包体提示、jsdom 兼容诊断。未验证生产环境部署。

## BCM Compute 常驻 TEST

[通信与验收约定](COMPUTE-RESIDENT.md)。管理端沿用 packages/contracts/src/compute-admin.ts。启用时 overview 可附 runtime.queueReady、runtime.certificateUntil 和节点 certificateUntil，时间为毫秒时间戳。常驻控制请求 sync/grant 必须绑定当前证书指纹。续签只允许同密钥持有者，消息绑定节点 ID、原指纹和候选指纹。异步回收只针对固定样例，工作机仅接受 mTLS 私有控制通道的已确认回执。

## 在线对话模型

[小暖管理](XIAONUAN-ADMIN.md#大模型管理) 使用 `packages/contracts/src/llm.ts` 的严格契约。管理员通过 `/api/llms` 读取列表或登记，`/{id}/trial` 发起一次试聊，`/{id}` 删除。写入要求同源与 CSRF，返回 ID，列表仅含模型元数据、试聊时间和引用状态。试聊仅返回回复、耗时与可空用量。客户端超时 18 秒，取消会中止上游，不自动重试。密钥和上游原始错误不回传。

`/api/voice/settings` 沿用版本号与终端覆盖，候选只含试聊成功的在线模型。`/api/voice/usage` 增加可选 `tokens`，仅汇总实际已上报的轮次，包含 `input`、`output` 和 `reportedTurns`。缺少字段代表没有可用报告。
