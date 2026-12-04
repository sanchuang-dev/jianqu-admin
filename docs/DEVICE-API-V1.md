# 闺蜜机设备准入跨端契约 v1

日期：2026-12-04｜状态：**双方评审候选**（未实施、未验收）。
唯一共享评审位置：本文件所属 PR；后台拥有服务端 wire contract，Launcher 拥有 Android 集成。评审通过后合入 dev，后续变更必须先更新本契约及对应 Zod schema，不在客户端另写平行规范。

## 1. 范围、依赖与职责

- DEVICE-01（后台）：设备登记、配对、独立凭证、撤销/停用、准入查询、真实 SQLite 持久化和运营审计。
- ENV-02（Launcher）：运行环境会话、代次、Mock 隔离，可独立收口。ENV-03 消费本契约，真实注册/查询/失败恢复；不修改后台业务数据。
- 依据：[后台总体方案](JIANQU-ARCHITECTURE.md)、[通信契约](COMMUNICATION-CONTRACT.md)、[Launcher ENV-01 #49](https://github.com/sanchuang-dev/jianqu-senior-agent/issues/49)、[JQ-015 #46](https://github.com/sanchuang-dev/jianqu-senior-agent/issues/46)、[JQ-016 #47](https://github.com/sanchuang-dev/jianqu-senior-agent/issues/47)。当前 Launcher 工作线 feat/jq-product-client，基线 1e504b0，未提交 ENV-02 已有 EnvironmentSession、EnvironmentSelection、DeviceAccessSource.requestRefresh/close 和 fail-closed RemoteDeviceAccess；不是已验收状态。
- 不做支付、套餐、消费账户、家庭绑定、离线签名、系统锁机、生产部署。租赁授权仅来自真实后续租约；DEVICE-01 默认注册成功但未租赁。不得以登记/配对或开发开关直接发放商业租约。
- SOS 与商业授权独立；真实 SOS 尚未接通，不伪造已求助。即使未租赁，也应保留可靠求助说明/系统可用入口（具体 UI 由 Launcher 评审，不宣称已实现）。

## 2. 环境和传输

| 运行环境 | 业务后端 | 规则 |
| --- | --- | --- |
| MOCK | 无 | 只用本地模拟数据，不能访问公司真实业务 API |
| TEST | 独立 Proto API/库/凭证 | 真实注册、持久化和准入；后续测试支付才允许服务端模拟渠道 |
| PROD | 独立生产 API/库/凭证 | 禁用模拟渠道和开发种子身份；本轮不发版 |
| Preview | 无 | 历史演示，绝非商业授权 |

Dev 默认 MOCK，允许按既有白名单切换；Test/Prod 固定。每环境分别保存安装实例 ID、设备 ID、凭证及暂态状态；不可复用。服务端部署环境由显式配置决定，不信任客户端 header 或 buildType；响应 environment 必须匹配当前运行环境。独立数据库与凭证，禁止 TEST 访问 PROD。
外部 API base 为 HTTPS origin（不含 /api），以下 wire 路径含 /api；Launcher 必须只拼接一次。Hono 现有内部路径不含 /api，Admin 同源代理剥离前缀；部署 ingress 须验证此行为。当前本机 API 127.0.0.1:26400 是内部 HTTP，Admin 26401；非 Proto 地址。待共同确认受控 HTTPS 域名、访问范围、证书及独立 TEST 数据库；不允许 cleartext、跳过 TLS、任意域名输入、暴露带开发种子账号的后台。未配置保持明确不可用。Native 请求不依赖浏览器 Cookie/CSRF；工作人员写接口保持原 Cookie+Origin+CSRF，不能用设备 token 访问。
JSON UTF-8，camelCase，时间 Unix epoch ms 整数，ID UUID 字符串。成功直接 JSON（无 data 包装），204 无正文。请求 Content-Type: application/json（有 body）、Accept: application/json，响应 X-Request-Id；凭证响应 Cache-Control: no-store，所有设备状态响应 no-store。默认总时限 15s；客户端不得自动重放任何写请求。

## 3. 设备身份及配对（候选方案，需客户端共同确认）

- devices：服务端 UUID deviceId、唯一运营编号 assetCode、展示名 displayName、启用状态 enabled/disabled、创建更新时间。设备不等同于安装实例、使用者、付款人。
- 安装实例 installationId 由客户端安全随机 UUID v4 生成，每环境持久化；非硬件 ID、不采 IMEI/MAC、不把 UUID 当凭证。
- 工作人员登记设备后，超级管理员显式生成一次性配对码，建议 12 位 Crockford Base32 随机字符（显示 4-4-4，可输入大小写/连字符；规范化去空格/连字符后大写，歧义字母不做模糊替换），有效 10 分钟，服务端仅保存哈希/HMAC，响应仅一次。每设备最多一枚未消费码，签发新码撤销旧码；生成码必须使用 CSPRNG，冲突重试；禁止日志、审计正文、URL query、公共 fixture 中出现真实码。
- 配对码与设备绑定；凭证随机至少 256 bit、base64url 不透明字符串，服务端只存摘要；每设备一期一个有效凭证；凭证只在 enroll 成功响应中返回一次。设备凭证不可转作人员身份。已配对设备不得直接重发码覆盖凭证；超级管理员明确执行重置（撤销旧凭证及未消费码）后才能重新配对。停用设备原子撤销凭证与配对码，启用不恢复旧凭证。
- 注册原子事务：验证环境内码、有效期、未消费、设备启用、无有效凭证；消费码、创建凭证、记录设备安装实例及安全审计同一事务。并发仅一次成功；不因响应丢失重放原 token。注册结果不明时先由运营查询设备配对状态，必要时重置并重发新码，UI 不自动重试；此恢复策略为 v1 有意取舍。
- 防暴力尝试：服务端持久限流（建议每可信来源 IP 10 次/分钟、全局 120 次/分钟，按实测调整，返回 429 和 Retry-After 秒）；仅信任部署明确定义的代理来源，不相信任意 X-Forwarded-For。失败统一安全文案，不泄露码对应设备、过期/已用细节；运营可查看非敏感原因。凭证不进入日志、崩溃报告、备份明文或 URL。Launcher 用 Android Keystore 保护长期凭证，密文按环境存储且排除系统备份；失效或解密失败进入重新配对提示，不回退 Mock。
- v1 凭证长期有效至撤销/重置/停用，服务端每次查询验证；轮换协议、远程恢复及离线签名不在此轮。重大商用恢复规则另行批准。

## 4. Launcher wire API

### POST /api/device/v1/enroll
无需既有认证，仅 TLS + 一次性码 + 限流。请求：
```json
{"pairingCode":"<one-time-code>","installationId":"00000000-0000-4000-8000-000000000001"}
```
201：
```json
{"deviceId":"00000000-0000-4000-8000-000000000002","deviceToken":"<opaque-token>","environment":"TEST","serverTime":1796353200000}
```
示例仅占位，无可用秘密。先安全保存凭证，再查询 admission；enroll 201 本身绝不是 HOME 授权。400 invalid_input（格式），401 pairing_code_invalid（统一无效/过期/已消费/不可配对），429 rate_limited，5xx 通用失败。客户端遇到 401 提示重新获取码；超时/断网不判定未成功。

### GET /api/device/v1/admission
Authorization: Bearer <deviceToken>。不得在 query/body 传凭证。200：
```json
{"deviceId":"00000000-0000-4000-8000-000000000002","environment":"TEST","accessState":"NOT_RENTED","serverTime":1796353200000,"leaseExpiresAt":null,"revision":1}
```
- accessState 仅 NOT_RENTED / ACTIVE / EXPIRED。NOT_RENTED: null；ACTIVE: leaseExpiresAt > serverTime；EXPIRED: leaseExpiresAt <= serverTime。服务端以真实租约时间计算，边界 now >= expiresAt 为过期；没有租约为 NOT_RENTED。DEVICE-01 不建假租约，ACTIVE/EXPIRED 仅后续真实租赁与受控隔离契约测试使用。
- revision 为每设备持久非负安全整数，设备/凭证/租约授权事实写入时递增；时间自然到期可改变 accessState 而 revision 不变。因此不可只按 revision 去重，仍以当前请求归属、服务端时间和到期边界判定。响应 ID/environment 不符、未知枚举、字段不合法一律 invalid_response，不允许 HOME。
- 401 device_credential_invalid（缺失/未知/格式错误）；403 device_credential_revoked（已知撤销），403 device_disabled（已知停用，优先于撤销）。停用后即使旧 token 未清理也不能访问；错误不得泄露其他设备信息。429/5xx/超时/网络失败均不授权。服务端不返回 OFFLINE_VALID/CHECKING/PREVIEW_UNENFORCED。
- 错误统一既有 envelope：{"error":{"code":"device_credential_revoked","message":"Device credential revoked","requestId":"<id>"}}。新增 code/status/安全文案在 packages/contracts/src/errors.ts 注册，复用 invalid_input、rate_limited、internal_error、database_unavailable 等；字段错误只针对已知字段；未知码走通用安全失败，不展示原始 server message。

## 5. Launcher 状态映射及生命周期

| 事实 | 客户端行为 |
| --- | --- |
| 尚无本环境凭证 | UNREGISTERED（新增本地 UI 状态），显示配对入口 |
| 首次/切换待确认 | CHECKING |
| 200 NOT_RENTED/ACTIVE/EXPIRED | 对应现有枚举；只有 ACTIVE 可进入商业 HOME |
| 401 device_credential_invalid / 403 device_credential_revoked | AUTH_REQUIRED（新增本地状态），清除失效凭证并要求重新配对 |
| 403 device_disabled | DEVICE_DISABLED（新增本地状态），联系运营；不得进入 HOME 或自动重复配对 |
| 缺/非法配置、超时、断网、429、5xx、未知/非法响应 | OFFLINE_BLOCKED 或同等安全 gate，区别文案，可重试读；保留尚未证实无效的凭证 |

新增 UI 状态命名可由 Launcher 调整，但语义不可合并为“未租赁”或“网络错误”。沿用 EnvironmentSession 单一所有者、DeviceAccessSource.current 内存快照、requestRefresh 非阻塞、close 取消；主线程交付，验证 generation/environment/source；旧响应/旧 UI 不得解锁新会话。HOME/Back/resume/gate 重试走同一 admit() 判定。首次、恢复前台、注册成功及前台周期刷新（建议 60 秒，single-flight）；有效租约到期立即本地 gate，基于 serverTime + monotonic elapsed，不依赖设备可调墙钟；无离线凭证，明确网络失败即关闭商业 HOME，不永久使用历史 ACTIVE。取消旧读请求；写请求取消不代表服务端回滚。客户端不得自行推导或修改服务端租约，不因配对成功创建租约。仅 MOCK/PREVIEW 可使用既有模拟入口。

## 6. Admin 运营接口（后台内部，Launcher 不消费）

沿现有账号角色和 listQuerySchema，Admin 同源 /api；admin/operator 可读取列表详情，operator 可登记/编辑展示名，admin 才可签发配对码、重置/撤销、停用/启用。服务端鉴权及写 CSRF/Origin 必须实际验证。运营编号唯一，编辑不能换 ID；不物理删除。

| 方法和外部路径 | 行为 |
| --- | --- |
| GET /api/devices | search/status/page/pageSize，服务端分页；返回 deviceId/assetCode/displayName/status/paired/accessState/leaseExpiresAt/revision/createdAt/updatedAt（无凭证） |
| GET /api/devices/:id | 同上详情，可含非敏感配对状态及到期时间 |
| POST /api/devices | assetCode、displayName；201 创建启用未配对设备，无租约 |
| PUT /api/devices/:id | displayName；200 当前详情 |
| POST /api/devices/:id/pairing-code | 未配对、启用；201 {pairingCode,expiresAt}，仅此次显示 |
| POST /api/devices/:id/revoke | 撤销有效凭证及未使用配对码；204，重复安全 |
| PUT /api/devices/:id/status | {status:"enabled"/"disabled"}；200，停用撤销，重新启用不恢复凭证 |

配对码签发、撤销、状态修改需确认 UI、真实响应后提示成功。设备编号冲突使用 conflict，缺资源 not_found，已配对签发码 conflict，权限 forbidden。成功审计与写入同事务；拒绝/失败按既有 AUDIT.md，记录操作者/动作/目标/requestId/结果，不记录秘密。设备注册安全事件同样可追踪；不伪造 staff actor。Admin 复用 DataPanel/PageHeader、已有反馈体系，无空菜单。

## 7. 共同验收矩阵（两边都要给实际证据）

| 场景 | 后台证据 | Launcher 证据 |
| --- | --- | --- |
| 登记及首次配对 | 实际 SQLite + HTTP 201；并发码只消费一次 | 实际扫码或手工输入（v1 手工即可），安全保存，重启仍能查询 |
| 未租赁 | GET 200 NOT_RENTED | 真实 gate，不出现商业 HOME 或假二维码 |
| 错码、过期、重复、限流 | 401/429，无泄密 | 可理解提示，不自动重放 |
| 断网、5xx、无配置、异常 JSON | 独立测试环境故障注入 | OFFLINE_BLOCKED，重试恢复，绝不回退 MOCK |
| 撤销、停用、重新启用 | 旧凭证被拒绝，启用不恢复；新码可注册 | 按状态提示，重启仍拒绝，合法恢复 |
| 环境切换/迟到回调 | TEST/PROD 独立数据及凭证，交叉拒绝（隔离测试实例，不访问生产） | 切换时取消旧请求、忽略旧响应，环境独立存储 |
| 租期边界 | 隔离契约测试时钟及真实后续租约；本轮不造生产租约 | 受控测试映射 ACTIVE/EXPIRED；真实商业 HOME 待 RENT-01 |
| 权限/审计 | 真实浏览器登记、配对码、撤销、operator 越权失败；重启数据仍在 | 设备 bearer 不具有后台人员权限 |

后端先实现 Zod + error registry + 真实 SQLite/HTTP 测试，输出经验证的无秘密 JSON 样例；Launcher 使用 Kotlin 序列化及同一版本样例做契约测试。不要求共享 TS 运行时代码；不宣称 OpenAPI 已生成。真实联调报告记录两仓 SHA、APK 构建身份、环境、HTTP 状态/requestId、截图/重启与撤销证据，脱敏。仅本机 HTTP、Mock、CI 或样例不足以接受 ENV-03。测试不动生产、不真付款。

## 8. 双线程协作与裁决

后台线程负责本文件及 DEVICE-01；Launcher 线程先读实际本地代码与组织规范，针对接口/身份/状态/恢复/环境逐项在本 PR 评论，明确接受或提出具体修改。评审冲突由后台归并到本文件，双方回读同一 commit；禁止复制独立契约或在另一仓直接修改对方代码。未一致前允许 ENV-02 收口、后台内部设计与不依赖争议的准备；不得将候选接口当稳定线上 API。评审合入后，各自建立独立任务合同、feat -> dev，并用同一契约 SHA 开发，ENV-03 由双方联调验收。任务卡、PR、实际代码及测试各自拥有对应事实，不用 PR 评论替代最终合同。

本轮尚待确认：一次性配对/重置恢复是否符合现场发放流程；运营角色范围；Proto HTTPS 域名与隔离入口；SOS 未租赁状态 UI；后续租赁政策与真实付款授权不属于本契约。以上均不得假装已经批准。
