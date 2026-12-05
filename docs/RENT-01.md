# RENT-01 设备租赁商业闭环工程卡

日期：2026-12-04｜结卡：2026-12-05，经维护者明确验收（completed）。隔离 TEST 真实跨端租赁纵切已通过；未接入真实微信资金。
基线：`dev` 2b0fbb7（包含 DEVICE-01C、已验证 Proto 部署基座）。本卡是 RENT-01 的唯一工程范围与验收记录，不拆成行政子卡。
关联：[总体方案](JIANQU-ARCHITECTURE.md)、[设备准入契约 v1](DEVICE-API-V1.md)、[通信契约](COMMUNICATION-CONTRACT.md)、Launcher `docs/engineering/rental-checkout.md`。

## 1. 范围与边界

- 服务端租赁套餐、定价、上下架、版本与订单价格快照。
- 设备租赁订单的幂等创建、归属查询、取消、关闭。
- 独立支付渠道抽象；RENT-01 只实现 TEST 服务端模拟渠道。
- 租约、唯一履约流水、续租、自然到期、重复与迟到支付防护。
- 设备准入返回真实 `NOT_RENTED / ACTIVE / EXPIRED`。
- Admin 套餐、订单、租约与审计。
- Launcher 租赁 wire contract、远程收银状态与现有 UI 适配。

不做：真实微信 Native 签名/回调/二维码、退款、押金、折扣、跨租期定价政策、生产部署、真实扣款。PAY-01 复用租赁及唯一履约边界，但必须扩展当前模拟专用支付意图/事件约束、真实二维码字段和可信渠道确认入口，并独立验收；本轮不提前引入真实支付。

## 2. 定价与租期测试配置

- 当前唯一确认的商业基准：**180 元/月 = 18000 分**。其他租期、折扣、押金、退款与商用月计算规则未确认，代码不推算。
- 套餐由运营显式创建并上架；订单保存 `plan_version / plan_name / term_months / amount_cents / currency` 快照。后续改价不改变已有订单。
- 当前数据库是隔离 TEST 部署；所有套餐标记 `testOnly: true`，Admin 显示“测试配置”。
- 测试租期策略固定为 `test_30_day_month`（30 天/月），仅用于隔离验收，不构成商用合同解释。
- 支付期限默认 15 分钟（`RENTAL_ORDER_TTL_MINUTES`，1–60），仅用于 TEST 订单关闭；商用期限另行批准。

## 3. 数据与状态

| 表 | 事实 |
| --- | --- |
| `rental_plans` | 服务端价格、租期、币种、上下架、版本、测试标记 |
| `rental_orders` | 设备、套餐快照、幂等键、独立订单/支付/履约状态、期限 |
| `payment_intents` | 每单当前可支付尝试、渠道、金额、状态、期限；模拟渠道 `code_url` 必须为空 |
| `payment_events` | 渠道事件去重键、金额、confirmed/late/mismatch 结果 |
| `rental_leases` | 设备租约起止、测试租期策略；订单唯一 |
| `lease_grants` | 订单→租约唯一履约流水；数据库唯一约束 |

- 订单 `orderState`：`open / cancelled / closed`。
- 支付 `paymentState`：`pending / paid`；支付意图另有 `pending / succeeded / cancelled`。
- 履约 `fulfillmentState`：`pending / fulfilled / failed`。
- 三个维度不合并。已收款但履约失败保留 `paid + failed`，不得要求再次付款。
- `rental_leases.order_id`、`lease_grants.order_id` 与 `lease_grants.lease_id` 均唯一；租约/流水不可更新。
- 续租：存在有效租约时从当前最大 `endsAt` 顺延；已到期从确认时刻起算。
- 自然到期由准入查询按 `serverTime >= leaseExpiresAt` 判定，不改 revision。
- 重复确认：`payment_events(intent_id,event_key)` 唯一；重复请求返回同一租约。并发确认由连接闸门 + 即时事务 + 唯一约束收敛。
- 迟到确认：订单已取消/关闭后仍记录真实收款，置 `paid + failed`，不生成租约；由运营人工处置。
- 金额不符：记录 mismatch 事件，返回 `payment_mismatch`，不发放租约。

## 4. 支付渠道抽象

`paymentChannel(config)` 仅在独立数据库绑定 `DEVICE_API_ENV=TEST` 且显式 `RENTAL_TEST_SIMULATED=1` 时返回 `simulated_test`，默认关闭。线上 TEST 保持 `NODE_ENV=production`、Secure Cookie 及 HTTPS Origin；PROD 或无 TEST 绑定时禁止启用，错误配置拒绝启动。关闭渠道时创单/模拟确认返回 `payment_channel_disabled`；生产 ingress 不开放模拟路由。仅获准的隔离 TEST 联调设备执行模拟，不代表真实收款。

模拟确认路由 `POST /api/device/v1/payment-intents/:id/simulate` 只表示“请求服务端模拟渠道结算该意图”，请求体不含金额、状态或设备。服务端重新读取意图/订单、核对归属与金额，进入与未来真实渠道相同的 `settlePayment` 事务（事件去重 → 支付事实 → 唯一履约 → 审计）。客户端不能声明已付款。

## 5. HTTP 契约

所有设备路由沿用 `/device/v1` 环境头、Bearer、no-store、15s 期限和错误 envelope。

| 方法与路径 | 行为 |
| --- | --- |
| `GET /api/device/v1/rental-plans` | 已上架套餐；客户端不提交金额 |
| `POST /api/device/v1/rental-orders` | `{planId,idempotencyKey}`；201 新建，200 同设备同键同套餐复用；同键不同套餐 409 conflict；服务端定价 |
| `GET /api/device/v1/rental-orders/:id` | 仅本设备订单；必要时关闭过期未支付单 |
| `POST /api/device/v1/rental-orders/:id/cancel` | 未支付可取消；已支付拒绝 |
| `POST /api/device/v1/payment-intents/:id/simulate` | 仅 TEST；服务端模拟渠道确认 |
| `GET /api/device/v1/admission` | 真实 `NOT_RENTED/ACTIVE/EXPIRED` 与 `leaseExpiresAt` |

Admin（Cookie+Origin+CSRF）：

| 方法与路径 | 行为 |
| --- | --- |
| `GET/POST /api/rental/plans` | 列表 / 新建草稿（admin 写） |
| `PUT /api/rental/plans/:id` | 编辑并递增版本；已下架拒绝 |
| `PUT /api/rental/plans/:id/status` | 上架 / 下架（admin） |
| `GET /api/rental/orders`, `GET /api/rental/orders/:id` | 订单、支付意图、租约真实事实 |
| `POST /api/rental/orders/:id/close` | admin 关闭未支付订单 |
| `GET /api/rental/leases` | 设备租约查询，状态按服务端当前时间计算 |

新增稳定错误码：`plan_unavailable`、`order_not_payable`、`payment_mismatch`、`payment_channel_disabled`。
新增审计动作：`rental_plan.create/edit/status`、`rental_order.create/cancel/close/payment/fulfill`；设备发起的动作 actor 为设备 ID，成功事实与业务事务原子提交。

## 6. 工程落点

- 契约：`packages/contracts/src/rental.ts`、`errors.ts`、`audit.ts`。
- API：`apps/api/src/rental/service.ts`、`routes.ts`、`device-routes.ts`；`apps/api/src/devices/identity-service.ts` 的准入读取同一快照。
- 迁移：`apps/api/db/migrations/0006_rental_orders.sql`。
- Admin：`apps/admin/src/features/rental/*`，复用 PageHeader/DataPanel/AntD 与统一反馈。
- 测试：`apps/api/test/rental.test.ts`（真实 HTTP + SQLite，覆盖幂等、续租、并发、到期、重启、PROD 拒绝、价格快照）。

## 7. 已执行验证

- 后台 [#9](https://github.com/sanchuang-dev/jianqu-admin/pull/9)、[#17](https://github.com/sanchuang-dev/jianqu-admin/pull/17) 合入 dev；[#18](https://github.com/sanchuang-dev/jianqu-admin/pull/18) 晋级 TEST，运行 SHA `73044c39a4d20362f18a7969cefab3c018275864`；[发布 run 47489862546](https://github.com/sanchuang-dev/jianqu-admin/actions/runs/47489862546) 完成迁移、部署及 HTTPS 路由探测。真实 Admin 运行环境确认 [TEST 模拟开关 run 47490732460](https://github.com/sanchuang-dev/jianqu-admin/actions/runs/47490732460) 启用，无真实扣款；上架 `RENT-01-TEST-MONTH`，18000 分/月。
- Launcher [#67](https://github.com/sanchuang-dev/jianqu-senior-agent/pull/67) 集成 #60 并保留 #63/#65；[#68](https://github.com/sanchuang-dev/jianqu-senior-agent/pull/68) 晋级 TEST，源 SHA `02c904a1bf47c576bc35b2d8faad002c73f3c8f4`，[run 47493777974](https://github.com/sanchuang-dev/jianqu-senior-agent/actions/runs/47493777974) 完成稳定签名及 Proto 分发。TEST 10153 与已安装 10148 证书一致，SHA256 `cfddb1db8f323f8ac19be9c1a99a071af8cc6c84df26592b710c4056a18f9ecd`；覆盖安装成功，原配对保留。
- 真实 HTTPS 纵切：设备 `BCM-ENV03C-01` 从 NOT_RENTED 读取套餐并创单 `9937e96b-fd02-4842-9933-a02d77b2d243`；服务端模拟确认 2026-12-05 15:31:03（UTC+8），支付意图 `6fe7b6ed-39b7-471e-a29e-05f864c42814` succeeded，订单 closed/paid/fulfilled，租约 `4c08844c-9f11-44bb-b9b3-73777161e8b1` 至 2027-01-04 15:31:03（测试 30 天/月）。Admin 独立核实单笔订单、租约详情与同订单两条成功操作日志（创单、确认支付）；Android 进入 HOME，完整重启后恢复 HOME，断开 Wi-Fi/移动数据后关闭 HOME，恢复网络后自动重新准入。详见[双端实测记录](https://github.com/sanchuang-dev/jianqu-admin/pull/1#issuecomment-7434222273)。
- 异常矩阵采用独立真实 HTTP + SQLite 集成测试，覆盖幂等创单、重复及并发确认、唯一租约与 grant、取消后迟到确认、超时、续租、自然到期、重启持久化、PROD 禁用模拟；后台 [#19](https://github.com/sanchuang-dev/jianqu-admin/pull/19) 补第二台合法配对设备的越权读/取消/确认及无额外租约或 grant 断言，[Windows/Linux CI 47495206465](https://github.com/sanchuang-dev/jianqu-admin/actions/runs/47495206465) 通过，合并 dev `1107e860841ef93b9c77523a912831f290932787`。该 PR 仅增加测试，未向在线验收设备重复充值或制造异常订单。
- 维护者明确不以 320×640 小手机尺寸作为闺蜜机产品验收阻断项。验收时临时扩大模拟器显示完成支付并恢复原尺寸。TEST 错误本地 Mock 提示已由 Launcher [#71](https://github.com/sanchuang-dev/jianqu-senior-agent/pull/71) 修复（四变体 CI 通过，dev `fc1c5ee7336b314f2ed701b99366bdb8d93a8f8c`），尚未晋级 TEST 或实机复验；维护者明确收卡，不将该文案发布作为 RENT-01 功能结卡阻断条件。现网仍为 10153。
- 范围结论：真实 TEST 订单、服务端模拟渠道、持久租约、准入、审计已完成纵切；异常矩阵的越权/幂等证据来自隔离测试而非线上重复交易。无真实资金、无 PROD 晋级、无 OEM 真机商业发布验收。

## 8. 未决事项

- 真实商户资质、Native API v3、回调域名、签名验签与二维码（PAY-01）。
- 非月租价格、折扣、押金、退款、换机、租期起算与商用合同政策。
- 退款/异常收款运营入口与权限（OPS-01）。
- Launcher #71 文案修正已进入 dev，随下一次获准的 TEST 晋级交付并验证；不影响已完成的租赁主链路。
