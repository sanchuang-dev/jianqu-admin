# 闺蜜机设备准入跨端契约 v1

日期：2026-12-04｜修订 R2｜状态：**双方确认冻结**（[Launcher R2 接受](https://github.com/sanchuang-dev/jianqu-admin/pull/1#issuecomment-7401612453)，固定 wire 基线 e2296ef）。
准入 R2 历史共享评审位置：[PR #1](https://github.com/sanchuang-dev/jianqu-admin/pull/1)。后台拥有服务端 wire contract，Launcher 拥有 Android 集成。已合入 dev；后续变更先更新本契约与对应 Zod schema，不另写平行规范。本文件定义共同实施行为；实际完成和验收以 DEVICE-01C PR #7 及 ENV-03 的证据为准。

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
- 本文件的设备 API（含后续扩展）每次请求必须带唯一的 `X-Jianqu-Environment: TEST` 或 `PROD`。服务端以显式部署配置为权威，不能靠客户端 header、buildType 或用户输入切库。缺失、重复、非法 header 返回 400 invalid_input；合法值与部署环境不符返回 409 environment_mismatch；在查码、消费码、处理 bearer、业务限流与业务写入前拒绝。边缘层通用防滥用限流可更早执行，但不能执行设备业务。此 header 是防串线断言，不是认证，也不能保护秘密免于被错误的可信域名接收；发送前仍必须校验 origin 与凭证绑定。
- DEVICE-01C 在 config.ts 明确验证设备 API 环境、独立绝对 DATABASE_PATH 和部署绑定；本地普通 development 运行不自动开放设备 API。当前 NODE_ENV/test 与 databasePath 默认值不是部署隔离的证明。启用设备 API 时必须明确 TEST/PROD 身份并验证库的环境归属，拒绝误接现有其他环境的库；生产仍执行现有安全配置与 seed 禁令。
- 客户端禁用所有 30x 自动跳转（包括同 origin），服务端和 ingress 不对设备 API 重定向。30x 视为异常响应，不转发 bearer、配对码或重试写操作。响应 environment 必须匹配当前会话，admission 的 deviceId 必须匹配本地凭证。
- 外部路径包含 /api；客户端从 origin 拼接一次。Hono 内部路径不含 /api，ingress 精确剥离一次。Native 不依赖 Cookie/CSRF；Admin 保持 Cookie+Origin+CSRF，设备 bearer 不得访问人员资源。请求/响应 JSON UTF-8、camelCase；时间为非负 JS 安全整数 Unix epoch ms，ID 为 UUID 字符串。成功直接 JSON，无 data 包装；204 无正文。请求 Accept: application/json，有 body 时 Content-Type: application/json；响应 X-Request-Id；设备 API 成功和错误均 Cache-Control: no-store。总时限 15s（含连接与读取），禁止自动重放写请求。
- 本机 127.0.0.1:26400（API）和 26401（Admin）仅内部 HTTP，不是 Proto 地址。TEST 联调要求专用 HTTPS origin、有效域名证书、可信 ingress、独立 TEST SQLite、随机测试身份、访问范围受控，设备入口按实际已批准功能采用精确路径/方法 allowlist（初始 enroll/admission，后续租赁及 APP-OPS 按各自契约扩展；拒绝其他路径/方法，不暴露 Admin、seed、调试或人员认证接口）。防滥用策略不得要求原生客户端模拟浏览器登录或绕开证书校验。Admin 另走受控入口。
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

本节两条准入路由均遵循 §2；APP-OPS 新增路由见 §9。

### POST /api/device/v1/sos

设备求助仅登记到当前环境数据库。沿用设备 Bearer、X-Jianqu-Environment、JSON 和 no-store 约定。凭据有效且设备启用即可，租期、语音服务及用户登录状态均不参与判定。当前无派单、外呼或联系人通知。

请求对象仅含 eventId（端侧生成的 UUIDv4）和 source（screen、button 或 voice）。首次发送前持久化，两者在重试期间保持不变。服务端由凭据取得 deviceId，事务提交后首次返回 201。相同设备重放同一事件得到 200 和原回执，来源发生变化返回 409。不同设备的事件相互隔离。

响应含 eventId、source、deviceId、environment、receiptId（UUID）、receivedAt（首次入库的 Unix 毫秒）和 status（received）。仅在状态码、设备、事件、环境和来源全部匹配后结束重试。未收到可验证的回执时保留原事件。401、403 或环境不符应先检查设备绑定。禁止用本接口做线上探活。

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

### Mini 扫码授权（仅 TEST）

此流程保留 §2 的 HTTPS、环境头、禁止重定向与 no-store 约束。只建立设备身份，不分配个人账号、发放租约或开通语音。原 12 位码仍可使用。两种方式共用一台设备至多一份待用授权的约束，签发新授权会使旧授权失效。

1. 设备联网并校时后取 32 字节安全随机数，编码成 64 个小写十六进制字符 `miniProof`，只保留在设备内存。对这段 ASCII 文本做 SHA-256，结果转小写 hex 得到 `challenge`。生成时 Unix 整秒加 120 得到 `expires`。二维码为 `https://bcm-admin.proto.3cgroup.cn/mini#<challenge>.<expires>`，不包含证明、设备凭证或 Wi-Fi 密码。手机和设备均以 challenge 末四位大写作为人工核对标记。
2. 由已登录的管理员核实标记、选择已登记启用且尚无有效凭证的实体小暖后显式确认。见 §6。服务端只保存独立命名空间的 HMAC 摘要及本次授权的截止时间。摘要按挑战唯一，修改时限、换一台设备或撤销后都不能重新签发同一个挑战。手机不会取得设备凭证。
3. 设备对 `POST /api/device/v1/enroll` 发送严格对象 `{miniCheck, expires}`，其中 miniCheck 等于 challenge。200 只返回 `{ready: boolean}`。仅本次挑战与有效期精确匹配、尚未消费且仍允许配对时返回 true。检查不消费授权、不变更设备信息。
4. 就绪后向同一路径发送一次严格对象 `{miniProof, expires, installationId}`，installationId 为 UUIDv4。服务端重算挑战，校验截至时间和设备资格，在原配对事务内消费授权。201 响应和未知结果恢复均沿用上面的 enroll 契约。超时、断线或存储失败不得重放证明。管理员核实后按需撤销，再由设备生成全新的证明。

设备和手机的两种状态查询独立计数，均建议每 4 秒一次。设备检查按直连来源、手机检查按管理员限 30 次/分钟，各自全局 120 次/分钟。领取和传统注册仍共用 §3 的原有限流，429 需遵守 Retry-After。轮询至截止时间或明确终态即停止。设备不在日志、URL 和非易失存储中记录证明。保留的配对审计以管理员签发和设备领取分开记录。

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
- **旧版在线 admission 客户端兼容规则**（新版使用下述 lease-license 契约）：首次、每次恢复前台、配对成功后即时复查；恢复前台未获得当前可信响应前不消费旧 ACTIVE。前台 single-flight，最长 60 秒从上次请求开始计时启动复查，总请求期限 15 秒。已授权且仍前台的快照只可在上次请求开始后最多 75 秒内使用（包括请求期限），并受租期到期限制；任何确认失败、连接明确断开、超时、非法响应立即关闭商业 gate。无离线凭证，无无限期历史 ACTIVE；此轮轮询不承诺零延迟撤销或后台推送，真实业务 API 每次仍须服务端验权。
- 旧版 ACTIVE 的本地截止单调时刻 = min(本次请求开始单调时刻 + (leaseExpiresAt - serverTime), 本次请求开始单调时刻 + 75000ms)。即将整个往返耗时从租期剩余中保守扣除；若响应到达即超截止，不授权。使用 monotonic elapsed（包含休眠），不用可调设备墙钟；到期定时关 gate，恢复前台/每次进入受限路径再检查。不得用旧 revision 或客户端时间延长租约。取消读请求不产生新可信快照，取消写不代表回滚。
- 上述只是在线复查工程策略，不是商用离线授权；强实时撤销、离线授权另行批准。仅 MOCK/PREVIEW 可使用明确模拟入口。§1 的真实求助说明不受商业 gate 限制。


### DEVICE-AUTH：离线租赁许可证（新客户端，旧 admission 保持兼容）

- 新接口 GET /api/device/v1/lease-license，沿用 §2 的 HTTPS、环境头、设备 bearer、no-store、15s 时限及禁止重定向。额外请求头 X-Jianqu-License-Nonce 为每次请求独立随机 UUIDv4；响应为严格对象 { admission: 原 admission JSON, nonce: 请求 nonce, license: compact JWT 或 null }。从同一 SQL 快照读取凭证、安装实例、租约、revision 和服务端时间。NOT_RENTED/EXPIRED 返回 null；停用、撤销、无效凭证、环境错误沿用现有错误。ACTIVE 仅返回有效签名许可；缺签名配置、时钟回退至身份更新时间之前、剩余不足一秒时返回 device_license_unavailable (503)，不表示欠费。旧 GET /admission 响应与行为完全不变。
- 标准 compact JWS/JWT，固定 ES256（P-256），protected header 只允许 alg、typ=jianqu-lease+jwt、kid=SHA256(SPKI DER) 的 base64url。信任根由受控 Launcher 构建按环境和 origin 固定，拒绝未知 kid、其他算法、jwk/jku/x5u 或自带公钥。服务端私钥由 DEVICE_LICENSE_PRIVATE_KEY_FILE 指定绝对路径，部署权限保护，独立 TEST/PROD 密钥，不入 Git、APK、日志。启动拒绝错误配置；未配置仍兼容旧端。公钥线下交付，轮换先让客户端同时信任旧/新公钥，再切服务端签发密钥；旧许可自然到期后去掉旧公钥。未经授权不配置生产密钥。
- 严格 claims 见 packages/contracts/src/devices.ts 的 deviceLicenseClaimsSchema：iss=jianqu-bcm，aud=jianqu-home，sub=设备 UUID，installationId=配对安装 UUID，environment，credentialBinding=hex SHA256(UTF-8('jianqu-lease-v1:'+bearer))，nonce，revision，serverTime、leaseExpiresAt（epoch ms），iat、exp（整数 NumericDate 秒）。iat=floor(serverTime/1000)，exp=floor(min(serverTime+86400000,leaseExpiresAt)/1000)；向下取整绝不延长租期。签名内外快照必须完全对应。绑定当前凭证代次、环境/origin、设备、安装实例。nonce 必须与当前唯一在途请求匹配，拒绝迟到、旧 revision、回退 serverTime；缓存许可证不得重新锚定时间。可信 TLS 上当前关联请求明确返回真实 NOT_RENTED/EXPIRED 或凭证停用/撤销/无效时持久失效；网络/429/5xx/无效响应仅同步失败，不把仍有效许可变成欠费。
- 客户端保守 deadline = 请求开始 elapsedRealtime + (exp*1000-serverTime)，扣除全 RTT；同 boot 以原始单调锚点和启动计数原子持久化，休眠/进程重启可继续。未知或不同 boot 必须在线核验，不依赖可修改墙钟；实机 01 已验证 app-context BOOT_COUNT、Keystore、AtomicFile 和进程重启，维护者明确不做断电实验。不能承诺离线跨整机重启。前台60s，后台复用WorkManager 15min，履约及网络恢复触发即时同步；有效许可不依赖轮询按时运行。离线撤销最长24h。设备通信在线观测不等于权益；许可证不作为 API bearer，不替代 APP-OPS permit。
- 迁移顺序：先交付 BCM 兼容路由、受控签名密钥及 ingress，再交付包含受信公钥的 Launcher；旧 APK 继续严格消费原 admission；新端不得在新接口 404 时静默使用旧 ACTIVE 延长离线授权。回退先回退 Launcher 至旧在线模式，再按授权撤下新接口/密钥；已签发许可只能在其固有期限内有效，除非在线收到可信撤销。原支付/租约/运维协议不变。相关联合验收见 DEVICE-AUTH #61/#66。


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
| POST /api/devices/:id/mini-pairing | 仅 TEST 管理员，同源及 CSRF 校验。请求 {challenge, expires}，服务器仅允许未来 120 秒内的期限。成功 201 {expiresAt}，单位毫秒。过期或时间超限返回 400，重复挑战、设备不合资格或已有凭证返回 409。 |
| POST /api/devices/:id/mini-pairing/status | 同上鉴权与请求对象，仅查询。200 {state}，waiting 等待领取，paired 为由此授权签发的凭证仍有效，expired 为未领取且已过期，replaced 为已被替代、停用、撤销或不再符合条件。目标、挑战或期限不匹配返回 404。 |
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

## 9. 设备应用远程运维扩展（APP-OPS）

2026-12-09 APP-OPS-02 新增候选实施合同；不变更 §1–8 的已实现身份、租赁及准入语义，不代表路由已经部署。范围见 [专项 PRD](APP-DISTRIBUTION-PRD-V0.1.md)。03/04 实现并测试共享 Zod schema、错误注册和 api-client，05 对齐本节同一 SHA 的 JSON 样例，不在客户端另写平行规范。本节为新增 wire 唯一真相源。所有 JSON 对象严格验证，未知字段/枚举、非安全整数、错误关联一律拒绝。

### 9.1 安全与数据模型

- 沿用 §2–3 的可信 origin、X-Jianqu-Environment、bearer、no-store、拒绝 30x、15 秒 JSON 请求期限；现有 Hono deviceEnvironmentGuard/authenticatedDevice 为入口，不新建凭证体系。服务器从 token 解析 deviceId 和当前有效凭证/installationId，不信任请求体的目标设备。新任务、领取、授权及下载必须在实际事务/读点重新确认 enabled、有效凭证、环境与维护授权；租约独立。凭证变更后的新实例不得继承旧任务/卸载来源。Admin 维持 Cookie/Origin/CSRF、actorGuard；admin 写、operator 只读；无权返回 forbidden，跨设备任务 ID 返回 not_found。
- 在现有设备上增加默认 false 的 appOpsEnabled 与单调 appOpsRevision（安全整数）。启用仅 admin；关闭、停用、撤销凭证时原子使未授权任务失效并阻断新领取/下载/提交授权。旧任务绑定创建时有效凭证记录及 revision；不返回凭证 ID/摘要。重新启用、重新配对不复活旧任务。当前凭证仍有效时允许已领取任务的只读查询及真实回执（即使 appOpsEnabled=false），但不得因此获得安装许可；凭证已撤销/停用时保持既有 401/403 语义，拒绝回执，后台以未知/停止请求标注并由现场核对。
- 应用档案：appId UUID、packageName（Android 包名，1–255 ASCII 字母数字下划线点，至少两段、每段字母起始）、kind LAUNCHER|THIRD_PARTY、displayName 1–160、iconUrl nullable（V1 默认 null；非空仅允许已有明确授权的站内图标路径，未提供设备图标接口时不得让客户端请求任意外部地址）、description 0–1000、category（LIFE_BENEFITS 或 null；Launcher null）、sortOrder 非负安全整数、source 与 distributionAuthorization 非空文本各 <=1000、listed boolean、currentVersionId nullable、createdAt/updatedAt epoch ms。packageName 环境内唯一、kind 不可变；不允许把 Launcher 环境包名登记为第三方。V1 不开放任意外部 APK URL。
- 版本：versionId/appId UUID、packageName、versionCode 正安全整数（V1 上限 2100000000，与 Launcher 现有 CI 版本边界一致）、versionName 1–160、sizeBytes 1..268435456（初始 256 MiB 单包硬上限；超过另裁决）、sha256 与 signerSha256 小写 64 位十六进制、minSdk 正整数、abis 去重数组（空表示无 native 库）、status STAGED|APPROVED|WITHDRAWN、createdAt 非空、approvedAt nullable（epoch ms）。同一 appId/versionCode 的有效暂存或曾获批准版本唯一，二进制与元数据不可变；未获批准的错误暂存版本撤回后，可用新 versionId 重新登记同一 versionCode，保留撤回历史及原审计，不覆盖原资产；曾获批准的版本即使撤回也不可复用 versionCode 或更换签名身份；批准前校验真实 APK、签名和授权，当前分发版本必须 APPROVED。V1 使用官方 apksigner 验证完整非 testOnly APK，不额外限制签名方案、签名历史或第三方跨版本证书；升级签名兼容性由 Android 原生安装器裁决。当前单证书指纹契约不表达同时多签名，不支持 split 或降级。签名实际来源不由客户端表单决定；SDK 定向签名的资产指纹取最低受支持 API 的有效证书，设备回执记录实际系统证书。已批准任务固定版本和哈希，不随当前分发版本变化；撤回/下架阻断新授权，保留审计和必要历史。Launcher 固定环境包名 TEST cn.sanchuang.jianqu.test / PROD cn.sanchuang.jianqu，签名信任取受控环境发布配置，不由普通档案编辑改变。
- 任务：taskId UUID（Admin 创建请求携带 CSPRNG UUID 幂等键，直接作为 taskId）、deviceId、environment、action INSTALL|UPDATE|UNINSTALL|SELF_UPDATE、appId、packageName、versionId nullable（仅 UNINSTALL 为 null）、目标版本快照（卸载无目标版本）、status、stopRequested boolean、createdAt/updatedAt、claimedAt nullable、lastEventSeq（初始0）、lastObserved nullable、failureReason nullable。设备同一时刻最多一个非终态任务，包括 UNKNOWN；服务端唯一约束/事务保证；停止后不自动替代未知任务。对同一 taskId 重试相同创建语义返回原任务；不同参数 conflict。撤销/停用后旧任务不得被新凭证领取。禁止通过任意包名或下载 URL 创建操作。SELF_UPDATE 仅允许 LAUNCHER 档案和当前环境包名；INSTALL/UPDATE/UNINSTALL 仅允许 THIRD_PARTY。INSTALL 若已装同版本同签名只核验不改动，其他已装版本需显式 UPDATE；UPDATE 必须已装且目标更高或已经达到目标；UNINSTALL 仅受管来源。SELF_UPDATE 若非 Owner，V1 明确 PERMISSION_REQUIRED，不承诺远程自更新；普通设备确认安装/更新适用于第三方应用，不绕过系统权限。
- 受管来源：服务端只在真实成功安装/更新任务回执和核验后的实际状态中记录设备、安装实例、appId、实际包签名/版本；卸载前必须存在该实例记录且本机核对同签名、同已知受管版本、非系统/Launcher 包；如个人重新安装、来源不明、版本冲突或可见性不足则拒绝，不能仅凭包名猜测。客户端维护对应的本地受管记录，包移除/替换且来源不能证明时失效，重新配对不转移。卸载成功须实际不存在；用户自行卸载可刷新观测，不循环重新安装。

### 9.2 Admin HTTP 接口

外部路径均含 /api，内部剥离一次。列表复用现有 page/pageSize/search 及 {rows,total}，稳定排序。写成功返回完整相应 DTO；以下为新路由目标，不是已实现路由。

| 方法 / 路径 | 请求与结果 | 责任 |
|---|---|---|
| GET /api/app-ops/apps | page/pageSize/search；200 档案列表 | 03 |
| POST /api/app-ops/apps | 档案可编辑字段（packageName,kind,displayName,iconUrl,description,category,sortOrder,source,distributionAuthorization）；201 档案 | 03 |
| PUT /api/app-ops/apps/:appId | 编辑展示/来源字段，不改 packageName/kind；200 档案 | 03 |
| GET /api/app-ops/apps/:appId/versions | 分页版本列表 | 03 |
| POST /api/app-ops/apps/:appId/versions | multipart 仅 file 字段，实际提取 APK 元数据；201 STAGED 版本 | 03 |
| PUT /api/app-ops/versions/:versionId/status | {status:APPROVED 或 WITHDRAWN}；200 版本 | 03 |
| PUT /api/app-ops/apps/:appId/distribution | {listed:boolean,currentVersionId:UUID或null}；200 档案 | 03 |
| PUT /api/devices/:deviceId/app-ops | {enabled:boolean}；200 {deviceId,appOpsEnabled,appOpsRevision} | 04 |
| GET /api/devices/:deviceId/app-ops | 200 {deviceId,appOpsEnabled,appOpsRevision,lastContactAt,capabilities,observations}；未知 null | 04 |
| GET /api/app-ops/tasks | 分页，deviceId/status/appId 可选过滤；200 任务列表 | 04 |
| POST /api/app-ops/tasks | {taskId,deviceId,action,appId,versionId}；201 新任务，200 幂等重试 | 04 |
| GET /api/app-ops/tasks/:taskId | 200 任务详情及回执序号/最近观测 | 04 |
| POST /api/app-ops/tasks/:taskId/stop | 无正文，200 当前任务；重复安全 | 04 |
| POST /api/app-ops/tasks/:taskId/resolve | {evidenceNote:非空文本1–1000}；仅 admin，现场核实无在途系统操作后将 UNKNOWN 结为 ABANDONED；200 当前任务，重复安全 | 04 |

上传单独限流、大小限制（multipart 额外开销有界）、身份验证在读大文件前、流式写隔离临时目录，校验失败清理；不得放宽整个 Hono JSON bodyLimit。APK 存放于现有 BCM 环境隔离持久目录（不在 webroot 或 SQLite 大 blob），不接受用户路径或远端 URL，原子发布/引用完整性与备份恢复；03 在实现 PR 记录实际校验工具、配置和测试，不提前引入通用文件服务。下载不经过 Admin 公开静态目录。

### 9.3 设备 HTTP 接口

全部由相同 device bearer 保护；所有成功 JSON 返回 deviceId、environment、serverTime，客户端核对绑定。JSON 请求 15 秒期限；APK 流单独受控连接/读空闲和总时限（初始 15 分钟）并支持有限重试，拒绝重定向、超大/截断内容及未验证缓存。V1 重试完整下载，不承诺 Range。客户端只按固定路径构造 URL，不接受任务中的任意 URL。

| 方法 / 路径 | 请求与结果 | 责任 |
|---|---|---|
| GET /api/device/v1/app-ops/catalog?view=classified | 200 同一设备 envelope；apps 同旧目录字段，category 可空，新增 functionalCategory（可空或 {categoryId,name,column,sortOrder}）；仅已上架且当前版本已批准、具有 LIFE_BENEFITS 或有效栏目映射的第三方应用；无额外 APK 下载权限 | 10/11 |
| GET /api/device/v1/app-ops/catalog | 200 {deviceId,environment,serverTime,apps:[{appId,packageName,displayName,iconUrl,description,category,sortOrder,versionId,versionCode}]}；仅已上架第三方 LIFE_BENEFITS 且批准版本 | 04 |
| POST /api/device/v1/app-ops/poll | {launcherVersionCode,androidApi,abis,owner:boolean,home:boolean,observations:[Observation]}；200 {deviceId,environment,serverTime,appOpsEnabled,task:Task或null}；领取/恢复同一任务 | 04 |
| GET /api/device/v1/app-ops/tasks/:taskId | 200 {deviceId,environment,serverTime,task:Task}；只读核对同任务 | 04 |
| GET /api/device/v1/app-ops/tasks/:taskId/apk | 安装类已领取任务专用二进制；200 application/vnd.android.package-archive，精确 Content-Length，无跳转、no-store；撤销/停用/下架/停止后拒绝 | 03/04 |
| POST /api/device/v1/app-ops/tasks/:taskId/authorize | {eventId,expectedEventSeq}；200 {deviceId,environment,serverTime,taskId,eventId,expiresAt}；一次新鲜提交许可 | 04 |
| POST /api/device/v1/app-ops/tasks/:taskId/receipts | Receipt；200 {deviceId,environment,serverTime,task:Task}；同事件幂等 | 04 |

poll JSON 单独限制 64 KiB，其余普通 JSON 请求保持既有上限；poll 不接受 deviceId/installationId 作为认证字段；上报真实 launcherVersionCode、androidApi 正整数、abis 数组、owner/home 布尔，最多 100 条只涉及现行目录/已受管包/当前任务的观测。当前设备有任务时返回该同一任务，不按轮询重新创建；未启用运维可返回 catalog/状态，但 poll 不领取任务（已领取则仅返回状态以便停止/恢复回执）。服务端保留最后成功联系时间与能力观测时间，不将 owner 自报当作安装实际成功。前台初始 60 秒 single-flight；后台 WorkManager 使用网络约束、唯一工作及不短于系统支持的 15 分钟周期，非实时。尊重 Retry-After，有限退避，不无限重试。MOCK/PREVIEW 不访问真实设备运维接口。

Task 设备投影包含 taskId,action,appId,packageName,versionId,target（安装类为 {versionCode,versionName,sizeBytes,sha256,signerSha256,minSdk,abis}，UNINSTALL 为 null）,status,stopRequested,lastEventSeq,createdAt,updatedAt；卸载还返回 expectedInstalledVersionCode/expectedSignerSha256（其他操作 null）。不含人员、其他设备、凭证数据或文件路径。所有 ID UUID，时间 epoch ms；设备版本查询失败不得伪装未安装。

Observation = {packageName, state:INSTALLED|ABSENT|UNKNOWN, versionCode:number或null, signerSha256:string或null, observedAt:epochMs}。INSTALLED 必须有版本和签名，ABSENT/UNKNOWN 均 null；无法通过 PackageManager 证明不存在时 UNKNOWN，不能把包可见性限制当不存在。observedAt 仅诊断设备时钟，服务端接收时间为新鲜度与排序依据。任务回执中 Observation 必须匹配任务包；服务端不得依普通 poll 的包状态将任务改为成功。首版不上传全量个人应用列表、路径或包内内容。NO_CHANGE 仅证明已符合目标，不新建 BCM 受管来源；来源不明的已安装包不得因此被卸载。

### 9.4 任务状态与回执

| 状态 | 意义及允许的下一阶段 |
|---|---|
| QUEUED | 未领取；CLAIMED 或 CANCELLED |
| CLAIMED | 已绑定当前凭证；DOWNLOADING（安装类）、READY（卸载/已符合目标）、FAILED/CANCELLED |
| DOWNLOADING | 实际下载；READY、FAILED/CANCELLED |
| READY | 校验完成，等待在线提交许可；AUTHORIZED、FAILED/CANCELLED；已符合目标且无需系统提交时可按下述 NO_CHANGE 成功 |
| AUTHORIZED | 后台已准许一次系统提交，尚不能证明提交；SUBMITTED、AWAITING_USER、FAILED、CANCELLED（仅确知从未提交）、UNKNOWN |
| AWAITING_USER | 系统明确要求用户确认，等用户；重新在线授权后才能启动尚未打开的确认 UI；SUBMITTED、CANCELLED、FAILED、UNKNOWN |
| SUBMITTED | 已持久化提交/系统执行事实；VERIFYING、AWAITING_USER、FAILED、UNKNOWN |
| VERIFYING | 核对系统包状态或新版恢复；SUCCEEDED、FAILED、UNKNOWN |
| UNKNOWN | 无法确认结果；仅凭恢复后同任务实际证据进入 VERIFYING/SUCCEEDED/FAILED，或明确证明未提交后 CANCELLED；现场核实无在途系统操作但历史结果仍无法证明时由 admin 审计结为 ABANDONED；禁止盲目重试或创建第二任务 |
| SUCCEEDED / FAILED / CANCELLED / ABANDONED | 终态；ABANDONED 只由人员现场核实后结案，表示历史结果未证实，不计成功/失败；不因迟到回执回退 |

下载/校验未提交阶段停止任务可转 CANCELLED；已发提交许可后不能仅凭后台取消视为未安装。stopRequested 是独立事实，表示停止新的副作用；已提交、已打开系统确认 UI 或结果未知时仍接收回执，不能保证撤回安装。权限撤销/下架/停用与提交许可事务竞争；先失效则拒绝 authorize；先授权且已进入系统后只能追踪结果。过期许可（初始 60 秒）不得再次提交，设备使用本次请求开始的单调时间保守折算、仅当前进程消费；进程重启先核对系统 session/实际状态，未知不可重新提交。相同 authorize eventId 仅在当前授权仍有效时幂等返回原许可/过期时间，不续期；已停止或撤销则拒绝，不得以新 ID 在 UNKNOWN 或已提交状态取得第二许可。AWAITING_USER 仅确知系统未执行并等待确认时重新许可（保持 AWAITING_USER，服务端记录同一 session 的确认许可，不产生第二次安装提交权），必须关联已上报的同一 session，禁止重复创建 session。系统确认已经打开时不可保证撤回。没有当前网络/授权就不新提交，不以本地缓存授权兜底。

Receipt = {eventId:UUID,eventSeq:正安全整数,status,observation:Observation或null,sessionId:非负整数或null,systemStatus:整数或null,reason:枚举或null,health:Health或null}。status 只允许客户端可上报的 DOWNLOADING、READY、AWAITING_USER、SUBMITTED、VERIFYING、SUCCEEDED、FAILED、CANCELLED、UNKNOWN；QUEUED/CLAIMED/AUTHORIZED/ABANDONED 由服务器或人员产生。序号从1连续，服务端原子比较 lastEventSeq+1；同 eventId+相同规范化内容返回既有结果不重复统计，不同内容/重复序号/跨任务复用冲突；越序 conflict，客户端先查询 lastEventSeq 再重发尚未接受事件，保留原 ID。服务端 CLAIMED/AUTHORIZED 变化不占客户端 eventSeq。READY 必须携带本次核验的明确包观测（不能 UNKNOWN），未提交前 sessionId 为 null；客户端提交授权前重新核验。sessionId/系统回调可为空但不能作为成功唯一依据。reason 枚举 NO_CHANGE, INVALID_APK, HASH_MISMATCH, SIGNATURE_MISMATCH, VERSION_CONFLICT, INCOMPATIBLE, INSUFFICIENT_STORAGE, PERMISSION_REQUIRED, USER_CANCELLED, NOT_MANAGED, NETWORK, STOP_REQUESTED, AUTH_REVOKED, SYSTEM_FAILURE, STATE_UNKNOWN。FAILED/CANCELLED/UNKNOWN 必有相应原因；成功通常 null，已符合目标可 NO_CHANGE；不暴露原始异常或秘密。health 仅 SELF_UPDATE 使用：{launcherVersionCode,owner:boolean,home:boolean,credentialUsable:boolean,recoveredTaskId:UUID}，新版进程从持久任务 journal 读取并用现有有效设备 bearer 发回；必须目标版本一致、owner/home/credentialUsable=true、recoveredTaskId 与 taskId 一致。NO_CHANGE 自更新仍须当前新版健康证据，且不统计成一次实际升级。

SUCCEEDED 安装/更新必须同包目标 versionCode 并有真实系统成功/恢复查证；第三方经固定 session 的系统成功回执可报告目标 Android 实际有效签名（与资产登记指纹不同须有该 session 的 systemStatus=0），NO_CHANGE 和 SELF_UPDATE 仍须签名匹配，卸载须 ABSENT 并有受管来源及真实查证，SELF_UPDATE 额外要求新版恢复 health，不能用旧进程回调/下载完成/普通轮询代替；服务端核验 receipt 与固定目标及顺序，不能独立证明设备所有系统事实，07 实机复核。已装更高版本拒绝降级。状态和事件写事务原子；失败后重新发起为运营明确新 taskId，UNKNOWN 必须先消解。撤销/停用使旧凭证无法回执的已授权任务标 UNKNOWN；resolve 只能在现场确实核对当前包和在途系统操作后人工结案，不允许伪造设备成功回执，不自动下发替代任务；不自动无限重提。客户端先持久化目标、环境/实例、事件 ID/序号、session 和提交意图，再操作系统，收到回执后持久化结果；环境切换、撤销、迟到回调不可写入新环境/实例。重启、MY_PACKAGE_REPLACED、HOME 启动及 WorkManager 按实际系统状态恢复，不能仅凭本地 journal 推断成功。

### 9.4.1 APP-OPS-09 自身升级提示策略（已批准，待跨端实施）

产品行为以 [应用分发 PRD §6.1](APP-DISTRIBUTION-PRD-V0.1.md#61-launcher-自身升级策略2026-12-12-维护者决策app-ops-09) 为准。仅 SELF_UPDATE 允许 Admin 创建请求携带可选布尔 `forcePrompt`（省略等于 false）；服务端验证其类型与操作，固定至任务目标快照，幂等重试比较该意图，不允许修改在途任务的提示策略。设备任务的 `target.forcePrompt` 仅在该值为 true 的 SELF_UPDATE 目标中出现；省略为 false，其他操作禁止携带。默认不改变原有第三方任务结构，也不把旧客户端无法执行自更新视为成功。旧快照仍按缺省值解释。新版 Launcher 在本地以实际当前版本与已验证目标 versionName 计算静默或强制提示，不以 BCM 强制提示字段代替环境、包名、签名或 versionCode 约束。

提示/空闲等待发生在申请在线提交许可之前，沿用 READY（校验完成、等待提交条件），不使用 AWAITING_USER 伪造 Android 系统确认。强制提示完成条件仅归属当前 scope/taskId/目标版本，不得跨任务沿用；恢复过程不得跳过未完成提示，关键业务优先，许可仍一次性、短时有效。提交后的恢复和健康回执沿用 §9.4；新增提示不会另建任务或引入第二状态机。旧版不支持新的自身升级策略时应保持拒绝/可诊断，不以绕过校验实现兼容。

### 9.5 错误与最小示例

沿用现有 error envelope 和 registry：400 invalid_input，401 device_credential_invalid，403 device_disabled/device_credential_revoked/forbidden（维护授权不足不清除有效设备凭证），404 not_found（跨设备/环境资源不可枚举），409 conflict（版本撤回、状态/事件/幂等冲突、设备已有未终结任务等）及 environment_mismatch，413 body_too_large，429 rate_limited，5xx/断网/异常响应不推断写失败或安装结果。原因枚举是任务业务字段，不是第二套 HTTP 错误字典。回执重试同 eventId，不重放生成不同操作；所有客户端 JSON 校验失败不得执行。示例占位 UUID，无真实凭据：

```json
{"taskId":"00000000-0000-4000-8000-000000000010","deviceId":"00000000-0000-4000-8000-000000000011","action":"SELF_UPDATE","appId":"00000000-0000-4000-8000-000000000012","versionId":"00000000-0000-4000-8000-000000000013"}
```

```json
{"eventId":"00000000-0000-4000-8000-000000000014","eventSeq":4,"status":"SUCCEEDED","observation":{"packageName":"cn.sanchuang.jianqu.test","state":"INSTALLED","versionCode":10174,"signerSha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","observedAt":1796353200000},"sessionId":123,"systemStatus":0,"reason":null,"health":{"launcherVersionCode":10174,"owner":true,"home":true,"credentialUsable":true,"recoveredTaskId":"00000000-0000-4000-8000-000000000010"}}
```

示例仅说明字段，必须经真实任务状态/目标核验才可接受。03/04 建立 Zod 正反例及真实 SQLite/HTTP、事务并发与审计，05 使用相同 fixture Kotlin 解析和系统验证；01 实验不能替代实际 Launcher。Ingress 现有 Caddy/Nginx 方法/路径 allowlist 必须由 03/04 随实际路由精确增加并做拒绝测试，禁止扩大成整个 /api；不在 02 提前开放路由。Admin origin 不开放 device API，device origin 不开放人员/静态 APK；不改变既有支付/租赁入口。07 验证真实 TEST HTTPS、设备安装与新版健康、权限撤销/停止、未知恢复、真机重启和正式 Owner 交付/退出/救援。未经单独授权不晋级。

### 9.6 批量分发清单（#64，批准实施；本节为目标合同，未完成联验）

清单是指定设备的一次性、不可变的应用版本意图，不是第二任务执行系统。仍保留 app_ops_tasks 的单设备唯一非终态约束（含 UNKNOWN）；每项至多物化一个真实任务，回执/许可/受管来源沿用 §9.4。无自动卸载、降级或定期强制重装。首切片最多 50 项，单设备，串行执行。

管理接口（沿用管理员写权限、Cookie/Origin/CSRF、审计；运营员只读）：
- POST /app-ops/distributions：{distributionId,deviceId,replaceDistributionId:UUID|null,items:[{appId,versionId}]}。1–50 项，appId 唯一，固定顺序及版本。全量校验第三方、已上架、已批准、版本属于对应 app、设备 enabled/当前凭证/运维授权。相同 ID 和相同请求返回原清单；不同内容 409。replaceDistributionId 必须匹配该设备当前未停止的清单，否则 409；新发布明确替代旧清单，旧未执行项停止，已物化任务按原 stop 语义处理，已提交系统的仍核验结果。禁止清单绕过手工任务的单非终态约束。
- GET /app-ops/listing-candidates?page=1&pageSize=20：管理端分页选择未上架第三方应用的已批准版本。批量确认逐项复用 PUT /app-ops/apps/:appId/distribution，带 requireUnlisted:true 及明确的 currentVersionId。已上架项返回 409，不覆盖其他操作员的选择。每项独立鉴权、审计与反馈，不自动批准版本。
- GET /devices/:id/app-ops/distributions?page=1&pageSize=10：管理端按发布时间、ID 倒序返回该设备全部清单摘要 {rows,total}，含已停止和已替代记录。逐项结果按清单 ID 读取。
- GET /devices/:id/app-ops/distribution：{distribution: Distribution|null}，返回当前未停止清单（即使已完成或授权失效）；GET /app-ops/distributions/:id：按 ID 读历史；POST /app-ops/distributions/:id/stop：幂等停止，返回 Distribution。
- Distribution = {distributionId,deviceId,environment,replaceDistributionId,createdAt,stoppedAt,authorized,items:[{appId,versionId,packageName,task:Task|null,reason:Reason|null}]}。任务状态由原任务对象唯一投影；未物化且 reason=null、stoppedAt=null、authorized=true 为待执行。未物化且清单停止或授权代际失效表示不再执行；reason 非空是未物化拒绝/撤回原因。已物化项保留真实结果，不把停止/失效覆盖成虚假终态。重试通过明确新发布选择失败项，不改历史任务或自动复活。authorized 仅表示当前设备授权与发布代际一致，不表示系统 Owner 或安装已成功。

设备接口：
- GET /device/v1/app-ops/distribution：原 deviceId/environment/serverTime envelope + distribution: null 或 {distributionId,items:[{appId,versionId,packageName}]}，仅当前凭证、环境、运维授权代际一致的未停止清单，items 仅尚未物化且未被拒绝项（已完成返回空数组）。不暴露其他设备、资产路径或凭据。
- POST /device/v1/app-ops/poll?distributionId=UUID：原 Poll 请求/响应形状不变，客户端先读取清单、点查对应包名并上报 observations，优先清单项，仍最多 100 项。无 query 的旧客户端只走旧单项领取，不能物化新清单项。指定清单已替代/停止/失效返回 409，客户端重新同步；仅允许观察当前清单所列包名及既有许可范围，不能枚举全量安装清单。未报告某个包时不猜状态；明确 UNKNOWN 则拒绝该项（STATE_UNKNOWN）。当前有任意非终态任务时只恢复/领取现有任务（不同凭证的旧任务阻塞新副作用），不得生成另一项。无当前任务时在同一立即事务中按清单顺序选择首个有本次观察的待执行项，核验当前资产及授权：ABSENT 生成 INSTALL，INSTALLED 生成 UPDATE（已符合版本由现有 NO_CHANGE 核验，更高版本/非受管来源按既有 preflight 拒绝）；不合格资产标记未物化拒绝，不无限重试。记录项与任务关联后按原规则领取，直到真实终态才允许下一项。签名、观察真实性、实际安装来源及 permit 仍由原执行链路独立验证。撤回/下架使尚未物化的相关项永久停止，不因后续重新上架复活。
- 发布时不预创建 22 个 QUEUED 任务。客户端最终回执后重新同步/领取下一项，旧协议保留给实际旧客户端；本切片先交付 BCM 后端，Android 消费/连续领取、Admin UI、入口白名单与真实设备验收须随后接通，不以 API 测试代替整卡验收。

## 10. 小暖单轮语音对话

`POST /api/device/v1/voice/turn`，继承 §2 环境、TLS、同源绑定、设备 bearer、禁止跳转、no-store 和 15 秒总时限。设备先完成现有 enroll，每次调用校验设备身份并判定[语音权益](XIAONUAN-ADMIN.md#单台语音授权)。当前配对未暂停且有有效独立授权或有效租约时可用。离线许可证不用于联网 API。无语音权益或已暂停时沿用 voice_lease_required，网络及模型错误不改变 HOME 准入。配置缺失返回 voice_unavailable。单设备同一时刻仅允许一轮，过载返回 429，不自动重放。

请求为 JSON，对应 [voiceTurnSchema](../packages/contracts/src/voice.ts)。text 为本轮识别文本（可由端侧识别或 §11 返回），history 最多 4 对已完成的 user / assistant，按时间正序，端侧会话结束或换人清空。speak 选择是否同步合成，speed 默认 1。禁止设备传系统指令字段、上游、模型、密钥或其他设备 ID。服务端不留存原文、录音、答案或音频。

本接口例外使用 Accept: application/x-ndjson。开流前失败沿用 JSON 错误。200 为 UTF-8、每行一个 [voiceEventSchema](../packages/contracts/src/voice.ts)，依次为 start、交错的 text / audio、唯一 done 或 error。先核对 start 的环境、设备及 X-Request-Id。text.delta 按序拼接，audio.pcm 为 Base64 编码的单声道 44100 Hz 有符号小端 16 位 PCM，按行解码连续入队，不逐包重启播放器。done 才提交本轮历史。error、缺尾、异常或主动打断均停止播放并丢弃本轮，取消 HTTP 即取消上游。失败不得伪造角色拒答。

done.stats 的 firstTextMs、firstAudioMs、totalMs 从服务端接收本轮计时，未合成时首音频为 null。usage 缺失为 null。estimatedCostMicroFen 按配置的每百万输入、输出 token 整数分价估算，单位百万分之一人民币分，不含缓存优惠及合成，缺失价格为 null，不是结算账单。

## 11. 小暖独立语音识别

`POST /api/device/v1/voice/transcribe` 继承 §2 的环境、TLS 和设备凭证要求。服务端按 §10 的身份和语音权益准入，从设备登记的终端类型解析识别服务。独立于 §10 文本对话。设备不得传入服务地址、密钥或终端类型。

- 请求头为 `Content-Type: application/octet-stream` 和 `X-Sample-Rate: 16000`。请求体是单声道 16 kHz PCM16LE 原始采样，非空、偶数字节，最多 512,000 字节（16 秒）。不含 WAV 头，不压缩。仅此路由放宽原有语音 JSON 请求体限制。
- 成功返回 HTTP 200 和 [transcriptionResultSchema](../packages/contracts/src/voice.ts) 定义的 JSON 对象，`text` 为去除首尾空白后的 1 至 300 字符。共享客户端提供 `transcribeVoice(transport, identity, pcm, signal?)`，只返回识别文本。接口不会自动发起对话。需要回复时由客户端将本轮识别结果交给 §10。
- 保留设备和环境通用错误。无语音权益返回 403，格式不符返回 400，超限返回 413，同一设备已有识别在途返回 429。未选择或找不到服务时返回 503。独立识别调用失败为 502，超时为 504。上游等待最多 8 秒，受本轮剩余语音权益期限限制。断开请求会取消上游，不重试。
- 仅对通过准入并开始识别的调用记录输入字节数与结果。录音及识别结果不入库。未迁移的桥接层可继续独立识别并调用 §10，此类识别时长在 BCM 不可见。求助上报不依赖本接口。

## 12. 实体小暖在线配置

`GET /api/device/v1/xiaonuan/config` 供已配对且登记为 `esp32` 的设备校时和判断当前语音配置。沿用 §2 的环境绑定与 TLS 要求。TEST 请求使用 `X-Jianqu-Environment: TEST` 和设备 `Authorization: Bearer …`，无请求体和查询参数。共享客户端入口为 `getXiaonuanConfig(transport, identity, signal?)`。设备必须先核对返回的设备 ID 和环境，再使用时间与配置。

HTTP 200 返回 [xiaonuanConfigSchema](../packages/contracts/src/devices.ts) 定义的 JSON，响应禁止缓存。以下为合成示例。

```json
{
  "deviceId": "30000000-0000-4000-8000-000000000001",
  "environment": "TEST",
  "serverTime": 1798329600000,
  "revision": 0,
  "voice": { "enabled": false, "path": "/api/device/v1/xiaonuan/ws" }
}
```

- `serverTime` 使用 Unix 毫秒。无语音权益、语音服务关闭或缺失时仍可校时，`voice.enabled` 为 false。
- `revision` 为 BCM 语音配置的非负安全整数版本，尚未保存时为 0。语音权限、租期和设备分类可独立变化，每次都应读取 `enabled`。仅当 §10 的语音权益有效且按实体终端策略解析出的识别、对话、合成均有可用配置时，该字段为 true。读取配置不会请求外部模型或产生语音用量。
- `voice.path` 为固定同源相对路径。配置接口只给出连接提示，不能用作租赁授权、WebSocket 已上线或上游服务健康的证明。设备求助不依赖该接口。
- 缺失或非法环境头返回 400，环境不符返回 409，无效设备凭证返回 401。已撤销、设备被停用、未分类或 Android 设备返回 403。设备身份服务未开放时返回 404。

### #80 隔离验证

2026-12-27 在 Windows 共享工作树以 Node 26.13.1 和临时 SQLite 执行。契约与共享客户端构建、API 类型检查、变更文件 Oxlint 通过。以下定向测试 5 文件共 15 项通过，覆盖设备身份与环境、租约和服务切换、响应绑定、识别回归及隔离求助。仅修改 TEST 网关模板，未部署或实测网关、实板及真实联系人通知。

```powershell
scripts\pnpm-local.cmd --filter @starter/api-client... build
scripts\pnpm-local.cmd --filter @starter/api typecheck
node scripts/test.mjs apps/api/test/xiaonuan-config.test.ts packages/api-client/test/voice.test.ts apps/api/test/voice-transcription.test.ts apps/api/test/voice-switch.test.ts apps/api/test/device-wire.test.ts --maxWorkers=1
```

### Proto TEST 节点限定（#103、#104）

POST /api/device/v1/voice/turn 和 POST /api/device/v1/voice/transcribe 可带 X-Jianqu-Require-Inference 值 compute-v1。该条件仅收窄已选服务。对话、请求发声时的合成或独立识别未选择计算节点时，对应请求返回 503 voice_unavailable，不改路由、不降级。独立体验包须另行注册、配对并有有效语音权益。

### Proto TEST 单台 Mini 试点

仅已启用常驻计算的专用 TEST 环境可按[单台授权](XIAONUAN-ADMIN.md#单台-mini-试点)将 §10、§11 和 §12 指向同一指定计算节点，不新增客户端参数。节点须同时声明识别和对话合成能力。设备身份、当前安装、凭证签发时间、登记类型和有效语音权益在各请求重新核对。授权工牌即使不带额外请求头也只使用指定节点，不得自行指定其他目标。

节点未就绪或该设备已重新配对且授权未更新时，§12 保留校时并返回 voice.enabled 为 false，§10、§11 返回 503 voice_unavailable。未授权设备维持原有策略。凭证、终端和语音权益错误沿用 §10 规则。单台授权变动不修改语音设置版本，连接前应重新读取配置。

## Mini TEST 演练

两条路径仅供 TEST 演练，要求同一有效设备配对、演练许可、虚构使用人绑定和签名事件。撤销绑定会同时停止两条路径。手机不在身边时，授权仍有效的工牌可以独立上报。演练许可与语音开通、租约互相独立。

- 工牌专用 POST /api/device/v1/sos?drill=mini。沿用已登记设备的 Bearer 凭证，提交 action=submit、transport=wifi 和签名 frame，不传位置。复用既有精确 POST 路径。查询标记只分流，不授予权限。未启用演练时拒绝带标记的请求，禁止退回普通队列。设备凭证与许可不一致会拒绝。
- 手机复用 POST /api/device/v1/sos 的 HTTPS 入口，独立 Authorization 方案 `MiniDrill <限时中继码>`，不接受普通 bearer 作为演练授权。沿用 X-Jianqu-Environment、禁止重定向与请求上限。普通 SOS 的请求、处理及响应无变化。仅允许在受控演练时启用，签名帧没有可信时钟，无法证明事件实时发生；禁用于实际救助。

请求与回执的字段见 [共享契约](../packages/contracts/src/mini-drill.ts)。手机 submit 携带固定 cellular 标签、工牌原始签名事件的十六进制编码及可选位置。手机每次确认后附报一次，不连续追踪，拒绝、超时或异常均可省略。Wi-Fi 先收件时，仅允许首次手机请求在收件后 60 秒内为未结单补充有效位置。重复请求不更新或延长保留期。按设备及事件号去重，绑定变更后不可读取旧回执。入库成功才返回 201（重传 200）及同事件签名回执。status 携带 receiptId，仅查询当前绑定内事件，返回 received、accepted、closed 及处置结果，不含签名回执、人员或位置。详见[演练席位](XIAONUAN-ADMIN.md#mini-受控接警演练125126)。
