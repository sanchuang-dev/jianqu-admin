# PAY-02B｜商户接入诊断

工程卡 [#27](https://github.com/sanchuang-dev/jianqu-admin/issues/27)。依赖 [PAY-02A](PAY-02A.md)。本卡不创建、关闭、退款或履约任何订单，不改变真实/模拟渠道状态。

## 运营路径

保存商户候选配置后，支付渠道页面自动展示当前候选版本的本地检查（证书有效期、RSA 私钥匹配、商户身份/密钥格式、验签凭据）；证书将在 30 天内到期或过期时明确提示。不能通过本地检查的配置不得发起连接诊断。编辑候选配置生成新版本，旧诊断立即不可用于该版本。

连接诊断默认不调用外部服务。只有维护者单独授权后，运维为对应独立部署设置 RENTAL_WECHAT_DIAGNOSTICS_ENABLED=1，管理员才可手动运行；不涉及 RENTAL_WECHAT_NATIVE_ENABLED，也不要求开启真实收款。不得仅因模拟支付启用或部署晋级自动开启连接诊断。手动连接检查全局至少间隔 30 秒，持久化预约防止并发及重启绕过。浏览器仅发送候选 UUID，不允许提供 URL、商户凭据或诊断正文。

## 微信协议

官方普通商户无资金接口：[商户签名验签／加解密测试](https://pay.wechatpay.cn/doc/v3/merchant/4014551946)，POST /v3/security/echo，固定 api.mch.weixin.qq.com 主域，使用一次性随机 echo_message 与当前候选商户签名、Wechatpay-Serial。刻意不传 notify_url、encrypted_echo_message；绝不调用下单、查单或其他交易 API。复用 NativeProtocol 签名、原始应答字节验签与有界读取，拒绝重定向、5 秒时限。只有已验签、HTTP 成功且挑战值匹配，才能显示“微信服务通信与签名”通过；未验签错误不采信正文。验签后仅保存 allowlist 错误码、HTTP 状态、受限字符请求编号，不存原始内容或密钥。请求编号是排障线索，不构成可信交易证据。依据 [官方签名验签说明](https://pay.wechatpay.cn/doc/v3/merchant/4012365342)。

## 通知入口

HEAD 固定当前环境 /api/payments/wechat/notify，不发送 POST，不伪造通知。服务端对精确 HEAD 路由返回 204 及环境探测标识。收到匹配标识才表示应用入口可达；普通 HTTPS 响应只能证明对方 HTTPS 可访问，不能证明回调已到达应用。Caddy/Nginx 的受控入口仅新增此精确路径的 HEAD，GET 及其他方法仍不允许；上线时需经授权更新对应入口配置并验证，当前未动任何远端代理。服务端探测不等于从微信侧发出真实通知。

AppID 绑定、Native 开通权限、APIv3 密钥实际正确性、支付通知验签/解密、订单履约均标记待真实交易验证；echo 成功不证明这些能力。未获商户真实连接授权前仅使用隔离签名 fixture。

## 持久化与故障

0011 前向迁移增加 payment_diagnosis 单例，引用候选版本；记录 attempt UUID、开始时间及结构化脱敏结果。预约和发起诊断审计原子写入，在数据库连接门之外并行执行两个固定外部请求，结束时重查操作者会话及候选版本，条件更新，过期或换版结果拒绝。局部读取得本地诊断；结果无法解析不显示旧远程结论。诊断失败仍可重试；未完成请求预约最多保留 30 秒冷却。真实渠道启停/凭据轮换与诊断有效期治理留给 PAY-02C。

验证：真实 Hono + SQLite、生成凭据、受限签名 provider fixture；浏览器脚本 --diagnosis-browser 为明确隔离的 TEST，不能接触真实商户、实际微信或真实通知入口。默认 --browser 不开放外部诊断，保留 PAY-01 和 Native fixture 回归。
