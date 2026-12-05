# 闺蜜机设备准入跨端契约 v1

日期：2026-12-04｜修订 R2｜状态：**双方确认冻结**（[Launcher R2 接受](https://github.com/sanchuang-dev/jianqu-admin/pull/1#issuecomment-7401612453)，固定 wire 基线 e2296ef）。
唯一共享评审位置：[PR #1](https://github.com/sanchuang-dev/jianqu-admin/pull/1)。后台拥有服务端 wire contract，Launcher 拥有 Android 集成。已合入 dev；后续变更先更新本契约与对应 Zod schema，不另写平行规范。本文件定义共同实施行为；实际完成和验收以 DEVICE-01C PR #7 及 ENV-03 的证据为准。

## 1. 范围、依赖与职责

- DEVICE-01A 已合入后台 dev（[PR #3](https://github.com/sanchuang-dev/jianqu-admin/pull/3)，merge 471bcc11458cce1109e29d8375f2b8d6c124a550）：设备登记、编辑、启停、查询和审计；01B 消费现有运营 API；01C 实现本文件中的配对、独立凭证、撤销及准入。01A/01B 不依赖配对接口冻结。
- ENV-02（Launcher）：运行环境会话、代次、Mock 隔离，可独立收口；ENV-03 消费本契约，真实注册、准入、失败恢复。Launcher R1 已报告 ENV-02 自验；不等同真实联调。
- 依据：[后台总体方案](JIANQU-ARCHITECTURE.md)、[通信契约](COMMUNICATION-CONTRACT.md)、[Launcher ENV-01 #49](https://github.com/sanchuang-dev/jianqu-senior-agent/issues/49)、[JQ-015 #46](https://github.com/sanchuang-dev/jianqu-senior-agent/issues/46)、[JQ-016 #47](https://github.com/sanchuang-dev/jianqu-senior-agent/issues/47)、[Launcher R1 意见](https://github.com/sanchuang-dev/jianqu-admin/pull/1#issuecomment-7400555793)。
- 不做支付、套餐、消费账户、家庭绑定、离线签名、系统锁机、生产部署。租赁授权仅来自真实后续租约；DEVICE-01 默认注册成功但未租赁。不得以登记/配对或开发开关直接发放商业租约。
- SOS 与商业授权独立。Launcher 负责在所有准入 gate 和已授权 HOME 提供无需租赁、配对、网络的真实求助说明（联系现场人员；仅已核实可靠的电话才显示；存在系统拨号能力时允许用户主动打开拨号，不自动呼叫）。不保证通话、送达、定位；当前客服二维码占位不能冒充有效入口。真实 SOS 服务、电话配置及机构响应另立合同。租约不授予隐私权限；普通 APK 不宣称系统级锁机或限制外部应用。

## 2. 环境和传输

| 运行环境 | 业务后端 | 规则 |
| --- | --- | --- |
| MOCK | 无 | 只用本地模拟数据，不能访问公司真实业务 API |
| TEST | 独立 Proto API/库/凭证 | 真实注册、持久化和准入；后续测试支付才允许服务端模拟渠道 |
| PROD | 独立生产 API/库/凭证 | 禁用模拟渠道和开发种子身份；本轮不发版 |
| Preview | 无 | 历史演示，绝非商业授权 |

- Dev 默认 MOCK，按既有白名单切换；Test/Prod 固定。TEST 与 PROD 的 canonical HTTPS origin 必须不同；只允许明确配置的域名，保留现有禁止 IP、本地地址等规则。URL path 仅空或 /，禁止 userinfo、query、fragment、/api 或任意路径；按标准 URL 规范化 scheme/host/port，去除默认端口及尾斜杠。平台默认 TLS 及 hostname 校验；禁止 cleartext、trust-all、跳过证书验证、任意域名输入。
- 两条设备 API 每次请求必须带唯一的 `X-Jianqu-Environment: TEST` 或 `PROD`。服务端以显式部署配置为权威，不能靠客户端 header、buildType 或用户输入切库。缺失、重复、非法 header 返回 400 invalid_input；合法值与部署环境不符返回 409 environment_mismatch；在查码、消费码、处理 bearer、业务限流与业务写入前拒绝。边缘层通用防滥用限流可更早执行，但不能执行设备业务。此 header 是防串线断言，不是认证，也不能保护秘密免于被错误的可信域名接收；发送前仍必须校验 origin 与凭证绑定。
- DEVICE-01C 在 config.ts 明确验证设备 API 环境、独立绝对 DATABASE_PATH 和部署绑定；本地普通 development 运行不自动开放设备 API。当前 NODE_ENV/test 与 databasePath 默认值不是部署隔离的证明。启用设备 API 时必须明确 TEST/PROD 身份并验证库的环境归属，拒绝误接现有其他环境的库；生产仍执行现有安全配置与 seed 禁令。
- 客户端禁用所有 30x 自动跳转（包括同 origin），服务端和 ingress 不对设备 API 重定向。30x 视为异常响应，不转发 bearer、配对码或重试写操作。响应 environment 必须匹配当前会话，admission 的 deviceId 必须匹配本地凭证。
- 外部路径包含 /api；客户端从 origin 拼接一次。Hono 内部路径不含 /api，ingress 精确剥离一次。Native 不依赖 Cookie/CSRF；Admin 保持 Cookie+Origin+CSRF，设备 bearer 不得访问人员资源。请求/响应 JSON UTF-8、camelCase；时间为非负 JS 安全整数 Unix epoch ms，ID 为 UUID 字符串。成功直接 JSON，无 data 包装；204 无正文。请求 Accept: application/json，有 body 时 Content-Type: application/json；响应 X-Request-Id；设备 API 成功和错误均 Cache-Control: no-store。总时限 15s（含连接与读取），禁止自动重放写请求。
- 本机 127.0.0.1:26400（API）和 26401（Admin）仅内部 HTTP，不是 Proto 地址。TEST 联调要求专用 HTTPS origin、有效域名证书、可信 ingress、独立 TEST SQLite、随机测试身份、访问范围受控，设备入口只允许 POST /api/device/v1/enroll 与 GET /api/device/v1/admission（拒绝其他路径/方法，不暴露 Admin、seed、调试或人员认证接口）。防滥用策略不得要求原生客户端模拟浏览器登录或绕开证书校验。Admin 另走受控入口。
- **TEST 入口交付门槛（尚未满足）：** 具体 origin、访问范围、部署配置及证书目前未确定，不将示例地址当实际服务。后台在本 PR 留存获准后的真实 origin、两端配置 SHA、TLS/hostname、路由前缀、仅允许设备路径、独立库与错误环境拒绝的验证证据（不提交秘密）。Android 先验证 TLS/hostname、requestId/no-store、JSON envelope、环境拒绝和无 Cookie 依赖，再 enroll。不使用 adb reverse HTTP、10.0.2.2 明文或随意公网 tunnel。缺入口可独立验证后端 HTTP，但不能接受 ENV-03。

## 3. 设备身份、配对与凭证

- RENT-01 后准入读取 `rental_leases` 的最新 `ends_at`，返回 NOT_RENTED/ACTIVE/EXPIRED；租约只由可信支付确认后的唯一履约事务生成。
- 现有 devices：服务端 UUID deviceId、唯一运营编号 assetCode（已实现：1–64 位 ASCII，字母数字起始，其他字母数字/点/下划线/连字符，trim 后转大写，登记后不变）、displayName、enabled/disabled、revision、createdAt/updatedAt。设备不同于安装实例、员工、使用者、付款人。
- installationId 由客户端 CSPRNG 生成 UUID v4，按环境和 canonical origin 独立持久化；非硬件 ID，不采 IMEI/MAC，不充当凭证。每个凭证绑定设备及注册时 installationId，installationId 不作为第二密码。
- admin 为已登记启用、无有效凭证的设备生成一次性 12 位 Crockford Base32 随机码（显示 4-4-4，输入可去空格/连字符并转大写，不模糊替换歧义字母；字符集 0123456789ABCDEFGHJKMNPQRSTVWXYZ），10 分钟有效，服务端仅保存摘要（配对码使用环境独立 HMAC 密钥），仅在签发响应显示一次。每设备最多一枚可用码；签发新码原子废止旧码，生成使用 CSPRNG，摘要碰撞重试。码、token、密钥不得出现在日志、审计正文、URL、公共 fixture 或错误响应。v1 手工输入，不依赖扫码。
- 凭证使用至少 256 bit CSPRNG 随机 base64url 不透明 token，仅存摘要（完整 token 不落库），每设备至多一个有效凭证，成功 enroll 201 仅返回一次。不得转作员工身份。注册事务验证当前环境内码、时效（now >= expiresAt 为过期）、未消费、设备启用且无有效凭证；消费码、写凭证、记录安装实例、revision 递增及注册安全审计原子完成。并发同码最多一次成功；审计失败须回滚整个事务。
- 撤销/重置为同一运营动作 revoke：原子撤销当前有效凭证和未消费码、记录重置时间及操作者；重复调用在无有效凭证/码时为无业务变更的成功，不恢复历史凭证，不重复制造授权变更。停用同事务撤销凭证和码；重新启用不恢复。设备级唯一性与条件更新/事务需防 enroll/revoke/disable 竞态。已配对设备不得直接通过新签码覆盖有效凭证。
- 服务端保留已撤销 token 摘要及设备关联、撤销时间与安全原因，v1 不自动清理这些拒绝证据。已知摘要对应停用设备优先返回 device_disabled；设备启用后该历史 token 返回 device_credential_revoked。未知摘要统一 device_credential_invalid；不能靠 token 查询任意设备资料。未来清理/保留期另有安全与数据治理合同，不能悄悄改变错误语义。备份恢复须保持撤销事实，若恢复旧快照可能复活旧凭证，必须先失效所有设备凭证并重新配对，再开放入口。
- 凭证长期有效至撤销/重置/停用。凭证维护不得改变既有合法租约的状态、时间或归属；回收设备、转移使用者、退款、重新分配及租期政策单独授权。自动轮换、远程恢复及离线签名不在此轮。
- Launcher 用 Android Keystore AES-GCM 保护长期凭证，按环境与 canonical HTTPS origin 隔离 alias/密文；deviceId、token、environment、origin 原子保存，安装 ID 独立存储。排除系统备份及迁移；不写日志或崩溃报告。origin 变化不发送旧 token、不迁移旧凭证。不同逻辑 TEST 后端或重建库原则上更换 origin；若经批准复用同一 origin，必须先停用接入并明确通知/重置客户端身份、旧 token 不可被新库接受，不把新库当原授权主体；仅凭 origin 无法自动识别同域换库，不承诺自动探测。Keystore 解密失败视为无可用凭证，清除不可用密文、进入恢复提示，不回退 MOCK。
- 配对提交前持久化无秘密、按环境/origin 区分的“结果待确认”标记，绑定一次操作和环境代次；配对输入不持久化。正在提交禁止环境切换；进程退出、请求取消、超时、断连、5xx、异常成功响应、201 后安全写入失败、迟到响应丢弃均不能证明事务未提交，保留标记并提示联系运营确认，不自动重放。未知结果可离开当前环境，但回到该环境须恢复标记。成功安全保存凭证后才清除标记；崩溃发生在保存与清标记之间时，先验证已保存凭证，再判断是否恢复。已知未消费的当前请求可清标记，不能凭后来一次失败自动清除此前未确认操作。运营查看真实配对事实，必要时明确 revoke 后签发新码；客户端经用户确认该恢复事实后才能新提交。401 可能代表码已被此前请求消费，统一提示联系运营核实或获取新码，避免反复撞码。
- 防暴力：服务端持久限流，起始阈值每可信来源 IP 10 次/分钟、全局 120 次/分钟（后续基于实测调整），429 返回 Retry-After 整数秒；只信任明确配置的代理，不相信任意 X-Forwarded-For。不得泄露码是否存在、对应设备、过期或消费等细节。运营可查看非敏感配对事实与安全审计；不保存原始输入。

## 4. Launcher wire API

两条路由均遵循 §2 请求环境头及传输要求。

### POST /api/device/v1/enroll

无需既有认证，仅 TLS + 环境断言 + 一次性码 + 限流。请求：
```json
{"pairingCode":"<one-time-code>","installationId":"00000000-0000-4000-8000-000000000001"}
```
201：
```json
{"deviceId":"00000000-0000-4000-8000-000000000002","deviceToken":"<opaque-token>","environment":"TEST","serverTime":1796353200000}
```
示例为占位，不含可用秘密。201 不授权 HOME；先安全保存凭证，再查询 admission。

| HTTP / code | 语义 |
| --- | --- |
| 400 invalid_input | 格式或必需环境头不合法；本次未消费 |
| 401 pairing_code_invalid | 无效/过期/已消费/不可配对；本次未消费，不暴露具体原因 |
| 409 environment_mismatch | 环境断言不符；本次未消费 |
| 429 rate_limited | 本次未消费，尊重 Retry-After |
| 5xx、超时、断网、30x、非契约响应 | 结果不明；遵循 §3 恢复 |

只有可信 origin 的、HTTP 状态与已定义错误码一致、符合 JSON envelope 的前四类响应可确定本次未消费；服务端必须确保这些拒绝发生在事务提交前。其他错误即使看起来像 4xx 也不得擅自推断配对结果。不得重放返回旧 token。

### GET /api/device/v1/admission

Authorization: Bearer <deviceToken>。不得在 query/body 传凭证。200：
```json
{"deviceId":"00000000-0000-4000-8000-000000000002","environment":"TEST","accessState":"NOT_RENTED","serverTime":1796353200000,"leaseExpiresAt":null,"revision":1}
```

- accessState 仅 NOT_RENTED / ACTIVE / EXPIRED。NOT_RENTED：null；ACTIVE：leaseExpiresAt > serverTime；EXPIRED：leaseExpiresAt <= serverTime。serverTime 是服务端同一次准入判定的时钟采样，与设备/凭证/租约事实及 leaseExpiresAt 来自同一一致性读取快照；now >= expiresAt 即过期。没有租约为 NOT_RENTED。DEVICE-01 不建假租约；ACTIVE/EXPIRED 仅后续真实租赁与隔离契约测试使用。
- revision 是每设备持久安全整数（0..2^53-1；01A 创建从 1 起），设备/凭证/租约相关事实变更时递增，禁止溢出；自然到期可以不改 revision。不得用 revision 替代请求序号或仅凭其去重。ID/environment 不符、未知枚举、非安全整数、字段不合法或状态时间矛盾一律 invalid_response，不授权。
- 401 device_credential_invalid：缺失/未知/格式错误；403 device_credential_revoked：已知撤销；403 device_disabled：已知停用（优先于撤销）；400 invalid_input/409 environment_mismatch 同 §2。429/5xx/异常响应/网络失败均不授权。服务端不返回 OFFLINE_VALID/CHECKING/PREVIEW_UNENFORCED。
- 只有匹配状态与错误码、来自绑定可信 origin 的合法 envelope 才触发清理凭证。未知 401/403、代理 HTML、错误环境、限流、网络失败等保留尚未证实失效的凭证，不开放商业路径。

### 错误 envelope

沿用现有通信契约。新增 code/status/安全文案在 packages/contracts/src/errors.ts 统一注册，复用 invalid_input、rate_limited、internal_error、database_unavailable 等。以下为 01C 错误定义：

| code | HTTP | message |
| --- | --- | --- |
| pairing_code_invalid | 401 | Pairing code invalid |
| device_credential_invalid | 401 | Device credential invalid |
| device_credential_revoked | 403 | Device credential revoked |
| device_disabled | 403 | Device disabled |
| environment_mismatch | 409 | Environment mismatch |

```json
{"error":{"code":"environment_mismatch","message":"Environment mismatch","requestId":"00000000-0000-4000-8000-000000000003"}}
```
X-Request-Id 与 envelope requestId 一致；字段错误仅针对已知字段，不泄露原输入。客户端本地映射安全中文文案，不显示原始 server message；不将人员会话失效码当设备凭证撤销。

## 5. Launcher 状态映射及生命周期

| 事实 | 客户端行为 |
| --- | --- |
| 无本环境凭证且无待确认/停用标记 | UNREGISTERED，输入配对码 |
| 配对结果待确认 | PAIRING_UNCERTAIN（本地语义），联系运营确认/重置，禁止自动重放 |
| 首次、切换或恢复前台待复查 | CHECKING |
| 200 NOT_RENTED/EXPIRED | 显示真实未租赁/到期状态；租赁功能未接入时明确说明，不展示样例价格、二维码、付款成功 |
| 200 ACTIVE | 满足本节时效条件才开放商业 HOME/业务内页 |
| 可信 401 device_credential_invalid / 403 device_credential_revoked | AUTH_REQUIRED，清除失效凭证，提示重新配对 |
| 可信 403 device_disabled | DEVICE_DISABLED，清除已撤销凭证，保留非秘密停用标记和 deviceId；联系运营，不自动配对 |
| 缺/非法配置、环境不匹配、超时、断网、限流、5xx、未知/非法响应 | OFFLINE_BLOCKED 或等价 gate，分别给出可理解原因与恢复路径；保留尚未证实失效的凭证 |

- 停用恢复：只有明确“已联系运营，重新配对”的用户操作才进入配对入口，运营须重新启用并签发新码，成功取得新凭证再查询；新凭证安全保存前保持停用事实，不能通过重启/重试清掉 gate。没有旧凭证时不得假装可以查询服务端启用状态。
- 状态命名由 Launcher 自定，语义不可合并为“未租赁”或统一“检查网络”。429 尊重 Retry-After，限制对应操作的重试，不自动提交写请求；配置/环境错误引导检查配置，解析错误提示服务异常，网络错误才提示网络。
- EnvironmentSession 单一所有者、DeviceAccessSource.current 内存快照、requestRefresh 非阻塞、close 取消；主线程交付。核对 generation、environment/origin、source/provider、请求序号及 credential epoch；旧 token/旧响应/旧 UI 不得覆盖新状态。Activity 销毁/重建、前后台及切换应解绑旧订阅并清理不再授权的业务内页；快照与错误原因共同驱动 UI，不只按枚举决定是否重绘。HOME/Back/resume/gate 重试与商业内页统一 admit()。
- 首次、每次恢复前台、配对成功后即时复查；恢复前台未获得当前可信响应前不消费旧 ACTIVE。前台 single-flight，最长 60 秒从上次请求开始计时启动复查，总请求期限 15 秒。已授权且仍前台的快照只可在上次请求开始后最多 75 秒内使用（包括请求期限），并受租期到期限制；任何确认失败、连接明确断开、超时、非法响应立即关闭商业 gate。无离线凭证，无无限期历史 ACTIVE；此轮轮询不承诺零延迟撤销或后台推送，真实业务 API 每次仍须服务端验权。
- ACTIVE 的本地截止单调时刻 = min(本次请求开始单调时刻 + (leaseExpiresAt - serverTime), 本次请求开始单调时刻 + 75000ms)。即将整个往返耗时从租期剩余中保守扣除；若响应到达即超截止，不授权。使用 monotonic elapsed（包含休眠），不用可调设备墙钟；到期定时关 gate，恢复前台/每次进入受限路径再检查。不得用旧 revision 或客户端时间延长租约。取消读请求不产生新可信快照，取消写不代表回滚。
- 上述只是在线复查工程策略，不是商用离线授权；强实时撤销、离线授权另行批准。仅 MOCK/PREVIEW 可使用明确模拟入口。§1 的真实求助说明不受商业 gate 限制。

## 6. Admin 运营接口（后台内部，Launcher 不消费）

角色：现有 admin/operator 均可读取、登记、编辑展示名；仅 admin 签码、重置/撤销、启停。维持 Cookie+Origin+CSRF、实际 DML 的 actorGuard、唯一运营编号，不物理删除。

| 方法和外部路径 | 行为 / 阶段 |
| --- | --- |
| GET /api/devices | 01A 已实现：search/status/page/pageSize，{rows,total}；行字段 deviceId/assetCode/displayName/status/revision/createdAt/updatedAt |
| GET /api/devices/:id | 01A 已实现：同一基础 DTO |
| POST /api/devices | 01A 已实现：assetCode、displayName；201 启用设备，无租约/凭证 |
| PUT /api/devices/:id | 01A 已实现：displayName；200 基础 DTO |
| PUT /api/devices/:id/status | 01A 已实现：{status:"enabled"/"disabled"}；200；01C 必须同步原子撤销凭证/码 |
| POST /api/devices/:id/pairing-code | 01C：启用且无有效凭证；201 {pairingCode,expiresAt}；仅此次显示，no-store |
| POST /api/devices/:id/revoke | 01C：撤销有效凭证和未使用配对码，204，重复安全 |

01B 不伪造配对或租赁字段；01C 后 Admin DTO 额外返回 pairingAvailable（本部署是否配置配对服务），只用于后台操作可达性，不是设备 wire 字段。01C 扩展共享 schema，列表/详情及基础写响应一致返回真实 paired（当前是否有有效凭证）、pairedAt（当前有效凭证签发时间，无则 null）、lastPairedAt、lastRevokedAt（最近实际配对/撤销或重置时间，未发生 null）；详情可通过审计追溯 requestId、配对码有效期（无可用码为 null）。字段须由真实数据库导出，不能用状态推断。真实租约接入时再按 RENT-01 扩展 accessState/leaseExpiresAt；01C 准入在无租约情况下返回真实 NOT_RENTED，但不在 01B UI 提前假装存在租赁模块。

配对码签发、撤销、启停需确认 UI、实际成功后反馈。编号冲突/已配对签码用 conflict，资源不存在 not_found，权限 forbidden。配对码与凭证绝不出现在列表/详情/审计。成功审计与业务事务原子，拒绝/失败遵循 AUDIT.md；现有 auditSuccess 仅适用单行 DML，01C 多行事务不能照搬 changes() 模式，须显式维护原子性并增加安全事件主体，不伪造 staff actor。复用 DataPanel/PageHeader/反馈体系。

## 7. 共同验收矩阵（两边都要给实际证据）

| 场景 | 后台证据 | Launcher 证据 |
| --- | --- | --- |
| HTTPS 入口 | 真实证书/hostname、路由剥离、只允许设备路径、独立库、无人员接口暴露 | 实际 Android TLS/hostname、no-store/requestId/envelope，无 Cookie 依赖；拒绝 30x |
| 环境串线 | 两个隔离实例，错误/缺失环境头不查码、不验 token、不消费、不写；跨环境凭证拒绝 | 发送前严格 origin 校验，TEST/PROD 不同，origin 更换不传旧 token，错误环境不清凭证、不解锁 |
| 登记及首次配对 | 真实 SQLite + HTTP 201；并发码只消费一次 | 手工配对、安全保存、重启仍能查询；201 不解锁 |
| 配对结果不明 | 事务成功但响应丢失、审计回滚、运营可查事实、重复 revoke 安全 | 超时/断连/进程死亡/密文保存失败/迟到响应，重启标记仍在，不重放；运营重置后新码恢复 |
| 未租赁 | GET 200 NOT_RENTED，无假租约 | 真实 gate，无商业 HOME、样例价格/支付二维码 |
| 错码、过期、重复、限流 | 401/429，无泄密，拒绝前无消费；Retry-After | 可理解提示，等待限流、不自动重放 |
| 弱网、5xx、异常 JSON、未配置 | 隔离故障注入 | gate 关闭；不同原因正确展示，重试恢复，不回退 MOCK，不误清凭证 |
| 撤销/停用/启用与并发 | 旧摘要可判别，重启后仍拒绝；并发 enroll/revoke/disable 不留活凭证；恢复旧备份不复活 | 区分已知拒绝与未知错误；停用标记跨重启；显式恢复，新凭证才复查 |
| 生命周期/迟到回调 | 不同环境、独立库和凭证 | 旧 generation/request/credential epoch 响应不解锁；前后台、Activity 重建、横竖屏及业务内页重新准入 |
| 租期与时效 | 单一快照、同 revision 自然到期、状态时间一致；隔离测试时钟 | RTT 保守折算，60s/15s/75s 上限、单调到期/断网关 gate、恢复前台不消费旧 ACTIVE |
| SOS 边界 | 不声称真实 SOS 服务接通 | TEST 无网/无凭证/停用及 HOME 可达真实求助说明；无假二维码、无自动呼叫/成功 |
| 权限/审计 | 浏览器真实登记/签码/撤销、operator 越权失败；旧审计保留、写审计失败回滚 | 设备 bearer 不能获取后台权限 |

后端先实现 Zod + error registry + 真实 SQLite/HTTP 测试，输出无秘密样例；Launcher 使用 Kotlin 序列化及同版本样例做契约测试，不共享 TS 运行时代码，不宣称 OpenAPI 已生成。真实联调报告记录两仓 SHA、APK 身份、环境、HTTP 状态/requestId、截图、重启与撤销证据，脱敏。仅本机 HTTP、Mock、CI 或样例不足以接受 ENV-03。测试不访问生产、不真实付款。

## 8. 双线程协作与裁决

后台负责本文件及 DEVICE-01；Launcher 按同一 commit 复审并在 PR 回复明确接受或剩余具体分歧。R2 接受 R1 B1–B6 的方向，补充环境库绑定、同域换库、恢复备份、确定未消费范围与保守时效细节；双方已确认 R2，后续实质变更仍须共同复审。评审一致、合入 dev 后，各自建立任务合同、feat -> dev、以同一 SHA 开发；ENV-03 由双方真实联调验收。冻结仅代表实施基线，不代表线上接口已部署或真实联调通过。

剩余实际授权：TEST HTTPS 域名/部署及访问范围、现场运营电话及真实 SOS 服务、设备回收/换人及后续商业租赁/退款政策、真实资金操作与生产发布。契约设计可复审冻结；具体部署未获授权、未验证，仍阻塞 ENV-03 真实联调而非 01B 或 01C 的隔离开发。
