# PAY-01｜微信 Native 支付真实渠道

2026-12-05 · 实施已授权。依赖 [RENT-01](RENT-01.md) 的真实 TEST 租赁纵切；复用订单、唯一租约与履约事务，禁止重建平行支付业务。

## 范围与验收合同

普通商户公众号 AppID 与商户号绑定的微信支付 API v3 Native（非 JSAPI、非服务商模式）。商户资质、Native 权限、AppID 绑定、验签材料和真实资金测试授权尚未在本项目核实。不得复用本地生活的实际凭据。协议开发不阻塞；真实下单、资金操作、生产晋级另行授权。

- 协议：服务端签名 POST /v3/pay/transactions/native；只接受验签后的 code_url，查单使用同一 out_trade_no；原始回调字节验签、AES-256-GCM 解密、校验 AppID/商户/订单号/金额/币种/交易类型。5 分钟时钟容忍，按 Wechatpay-Serial 选择可信公钥。失败、超时、重复商户订单号均不能直接新建另一笔可支付交易。
- 持久化：新迁移扩展现有模拟专用约束，不改旧迁移；真实渠道独立标记、不可变商户上下文、稳定商户订单号（支付意图 UUID 去连字符）、渠道交易号和事件去重。先持久化意图，再执行外部请求；不得持有数据库写事务等待网络。重启/超时依据原商户单号查单恢复。
- 履约：模拟确认仅 TEST，真实渠道只能由可信通知或查单进入共用原子履约事务；核实持久化商户上下文与服务端价格快照、唯一交易号、事件去重和租约/grant。关闭/取消前核实渠道状态，关单不确定时不发起另一笔支付；迟到资金事实保留、不给错误权益。通知成功应答仅在持久化后。真实租期策略须维护者确认，不能以 TEST 30 天/月冒充正式合同。
- Launcher：仅显示服务端真实 Native code_url 的二维码，保留原收银设计及服务端准入；轮询本机订单状态，不允许用户按钮标记真实付款。取消/失联/超时保持订单恢复 journal；历史 TEST 模拟码为空。Admin 区分模拟与真实渠道、交易号、异常与审计。
- 配置与发布：真实渠道显式启用，缺失配置 fail closed；密钥、私钥、APIv3 Key 与微信支付验签信任材料仅服务端受控文件/配置；回调 HTTPS 精确 ingress 路由，验签前不信任请求内容。不将现有 TEST 模拟环境或 PROD 直接切成真扣款。保持 TEST/PROD 隔离。

## 实施边界（首轮）

本 PR 仅引入 `apps/api/src/wechat-pay/native-protocol.ts` 和离线密码学回归：Native 请求签名、验签后 code_url、同商户订单号主动查单、通知原始字节验签/解密及订单金额绑定。使用 Node crypto、现有 zod；不新增依赖、不注入运行配置、不注册回调路由、不改现有交易/数据库/客户端。网络由注入 fetch fixture 隔离，密钥在测试进程生成，不发真实请求。该模块下一轮由持久化渠道生命周期实际消费；其接口不授予租赁权限。

后续同一 PAY-01 合同继续：渠道持久化/关单与可信确认 → Launcher 二维码及 Admin 渠道事实 → 隔离联调 → 经批准的真实商户小额支付验证。禁止将本首轮通过误称为真支付可用。退款、商用定价扩展、自动分账、银行到账确认不在本卡。

## 协议依据

- [Native 下单](https://pay.wechatpay.cn/doc/v3/merchant/4012791877)
- [Native 开发指引](https://pay.wechatpay.cn/doc/v3/merchant/4012791891)
- [商户订单号查询](https://pay.wechatpay.cn/doc/v3/merchant/4012791880)
- [支付通知](https://pay.wechatpay.cn/doc/v3/merchant/4012791882)
- [APIv3 签名与验签](https://pay.wechatpay.cn/doc/v3/merchant/4012365342)
- [本地生活已实现的协议参考（JSAPI）](https://github.com/sanchuang-dev/local-life/tree/dev/apps/api/src/wechat-pay)
