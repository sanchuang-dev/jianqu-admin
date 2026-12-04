# 闺蜜机后台总体建设方案（第一阶段）
日期：2026-12-04。状态：总体设计建议；设备准入 DEVICE-01C 与 RENT-01 租赁闭环已在 dev 实施，RENT-01 仅使用隔离 TEST 模拟支付，不授权生产交易或部署。

## 证据及所有权
- 组织 [AGENTS](https://github.com/sanchuang-dev/.github/blob/main/AGENTS.md) revision 2026-10-16.1。
- Launcher Windows checkout E:/Jianqu-Android-Test/repo/jianqu-senior-agent，feat/jq-product-client，HEAD 1e504b0，调查时干净且领先 origin 1；emulator-5554 在线且 Development Launcher 前台。不得替其他工程线推送该提交。
- Launcher 本地 docs/engineering/runtime-environments.md、device-admission.md、docs/product/PRD-v0.2.md、wechat-native-payment-research.md 及 [JQ-015](https://github.com/sanchuang-dev/jianqu-senior-agent/issues/46)、[JQ-016](https://github.com/sanchuang-dev/jianqu-senior-agent/issues/47)、[ENV-01](https://github.com/sanchuang-dev/jianqu-senior-agent/issues/49)；本地代码 DeviceAccess.kt、DeviceAccessEnvironment 各源集、EnvironmentPolicy.kt、HomeAction.kt。远程 provider fail-closed；Dev 仍为 LocalDeviceAccess，尚未实现运行切换和业务网络。
- [总体产品基线](https://github.com/sanchuang-dev/ai-mirror/blob/main/docs/product/elder-companion-v0.1.md) 属 ai-mirror；[本地生活支付契约](https://github.com/sanchuang-dev/local-life/blob/dev/docs/engineering/payments-domain.md) 作为一致性参考，不复制居民/社区订单或 JSAPI 专属数据模型。商城/活动供给优先接现有平台；不建设养老院 ERP。
- Starter 源 SHA 00e799bc1ae20a1ff317c0a7c67aa1d88819214a；starter-meta.json 为生成来源真相源；无 H5，保留参考实现。业务独立于 Starter，不将领域逻辑反向写回。

## 产品架构
设备租赁是首个商业闭环；服务端控制商业准入，Launcher 不承担 OS 锁机。设备有效租约和个人会员/隐私是独立授权域。基础租金 180 元/月为 JQ-016 方向；其他租期价格、附加服务及退款规则仍需确认。知己/元气/光影/牵挂/惠享作为可组合服务候选，不自动建立五份会员系统。个人模式及公共共享模式遵守上层基线，不以机构采购或付款人身份判定。SOS 不受商业订阅限制，但真实响应机制未验收，不伪造送达。天气/系统应用不归公司业务 API 管理。

## 数据与信任边界（候选模型，按纵切落表）
- staff_accounts/sessions：继承 Starter users/sessions 实际表和角色；仅用于运营身份，不直接充当消费者或设备。
- devices：服务端随机稳定 ID、运营编号、部署/停用状态；device_credentials：单独签发、哈希存储、轮换撤销；首次注册拟由运营创建一次性短期配对码，限次、原子消费；不采集未授权硬件 ID。安装实例与物理设备分开，换机/重装按明确恢复流程。
- users：独立消费者 ID（后续账户合同）；device_user_bindings：角色、授权范围、开始/结束，公共设备不自动绑定个人。支付者可不同于使用者，代付不授予隐私权限。
- rental_plans：服务端版本化价格/租期/币种；rental_orders：设备、冻结价格、合同版本、幂等键、生命周期；leases：设备、开始/结束、有效状态；lease_grants：唯一订单履约流水，续租串行化；运营赠送/试用另列授权原因和审计，不能伪装收款。
- payment_intents/attempts/events：订单引用、商户单号、金额分、渠道交易号、状态、去重键；payment_review_exceptions 记录迟到/冲突/未知证据；退款独立记录，原始支付事实不可改写。可信确认与履约事务或持久 outbox，重启可恢复；一单一次租赁履约，异常多收款保留并人工处置。
- membership_plans/memberships/entitlement_grants：仅在个人会员或附加服务范围明确后实现；权益绑定明确主体（设备或用户），不将租金等同所有个人权益。内容授权/目录、家庭关系、私人数据后续按真实供给和授权合同实施。
- 全部 ID 为字符串；时间 UTC epoch ms，业务日历按明确时区；金额整数分 CNY。订单和权益查询按服务端设备归属或工作人员权限。数据库迁移、事务、外键、唯一索引与审计符合底座。TEST/PROD 各自数据库、凭证、支付配置；不跨环境复用。

## Admin 信息架构（规划，不建空菜单）
首期工作台显示真实设备/租约/订单概况；设备运营（设备登记、配对、状态/租期）；租赁与交易（套餐、订单详情、支付事实、异常履约）。先随真实 API 增加设备页，订单与套餐随交易纵切；支付异常/退款/对账随真实需求分页。已有账号、个人中心、系统诊断、操作审计继续复用。后续会员与权益、内容运营、外部服务集成、家庭关系按明确业务授权添加。无私人聊天浏览入口。管理员/运营员权限采用已有服务端基础，资金、批量授予、退款与设备撤销须定义更窄权限后开放。继续使用 PageHeader、DataPanel、AntD 单主色；参考记录及预览标识不当作业务。

## 通信契约（候选，非现有接口）
API 前缀 /api；独立 /device/v1 边界，以下为建议路径：
- POST /api/device/v1/enroll：一次性配对码与安装实例，响应设备 ID/凭证；不允许后台 Cookie 替代设备认证。
- GET /api/device/v1/admission：设备 bearer 验证，返回 deviceId、accessState、serverTime、leaseExpiresAt（可空）、revision；未认证 401、撤销/越权 403；网络异常不降级 Mock。服务端未开通/到期不等于网络失败。
- GET /api/device/v1/rental-plans：已启用版本化租期和价格，客户端不提交金额。
- POST /api/device/v1/rental-orders：planId、idempotencyKey；服务端定价冻结，返回 orderId、orderState、paymentState、fulfillmentState、amountCents、currency、expiresAt；GET .../rental-orders/:id 查询、POST .../:id/cancel 请求取消，不能假设已关闭；真实二维码仅来自支付渠道。
- Admin /api 现有 cookie + CSRF/Origin；新增设备登记/配对/撤销、租赁订单查询等独立工作人员路由。API 不接受客户端宣称支付成功。
- Zod contracts 是服务端响应与验证源；Kotlin 以明确的版本化 wire contract / 序列化样例及跨端契约测试校验，不共享 TS 运行时代码或人工维护两套金额逻辑。统一错误注册表、requestId、稳定状态；禁止敏感 token/二维码进入日志。OpenAPI 生成工具尚未验证，不虚称已接通。
- Launcher ENV-01 构建身份不等于运行环境，现有 DEV 默认 MOCK、TEST 固定 Proto、PROD 固定真实环境，历史 Preview 单独。ENV-02 会话代次、异步 refresh、取消旧请求、环境凭证隔离；现有 HTTPS 校验拒绝 localhost/IP，Windows loopback API 不能直接当 Proto。真实模拟器验收采用经批准的可达 HTTPS 测试入口、域名/证书正确且受控；不放宽生产 TLS，不把本地 mock 当测试服务。暂不部署。

## 工程包建议及验收
1. INIT：独立 Admin/API 生成、安装、数据库 seed、真实 HTTP + 浏览器参考 CRUD/权限/审计；无领域代码。
2. DEVICE-01：登记、一次性配对、设备凭证、撤销、真实 SQLite 准入查询；Admin 可登记并查询，接口正反例/重启；无生产离线凭证。首个设备端纵切以服务端拒绝未租赁为真实结果。
3. ENV-02/03：沿 Launcher 现有合同接入会话及真实设备 API，TEST 域名配置后模拟器完成配对、准入状态、重启、撤销/错误，Mock 隔离。与客户端负责人协调，不切现有分支。
4. RENT-01：已实现套餐、服务端价格、租赁订单及履约流水；TEST 服务端模拟支付渠道通过同一可信确认/履约入口，永久模拟标记。实现与验收见 [RENT-01 工程卡](RENT-01.md)。模拟器 Mock UI 已验收；TEST HTTPS 未配置，真实跨端联调仍未完成。
5. PAY-01：商户资质确认后 Native API v3 adapter；签名验签、通知/查单/关单、异常恢复、二维码；仅经授权的小额真交易及退款；商户 AppID/mchid/密钥配置服务端，不传 APK。微信支付成功与租赁履约成功分离。
6. OPS-01：异常收款、履约重试、退款及对账、权限与审计；明确资金核对/结算独立事实。
7. SERVICE：按真实内容源、会员主体、家庭隐私、本地生活接口、AI/SOS/通话供应商分别设计纵切。无已验证能力不建空页面。

## 待裁决/风险
- 配对/设备发放及换机规则（一次性配对码为设计建议）、个人/共享模式和消费者身份归属。
- 180 元/月之外的实际价格、自然月/固定日、提前续租起算、退款和设备回收、有效离线策略；先不承诺商用。
- Proto HTTPS 域名、服务器与隔离配置；生产商户模式/资质/AppID/mchid/Native 权限/真实小额测试授权和退款、回调域名。
- 真实 OEM 权限、默认 HOME、稳定签名、音视频与硬件待验收；普通 APK 非系统级锁机。业务尚无真实设备接口；不宣称模拟器联调完成。
