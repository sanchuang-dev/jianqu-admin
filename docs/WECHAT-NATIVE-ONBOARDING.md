# 微信 Native 支付接入与生产验收指南

适用对象：BCM（闺蜜机）后台管理员、部署运维和 Launcher 联调人员。本文是操作指南及首次生产验收记录，不另立接口、安全、定价或发布规则。规范分别见 [PAY-01](PAY-01.md)、[PAY-02A](PAY-02A.md)、[PAY-02B](PAY-02B.md)、[PAY-02C](PAY-02C.md)、[发布契约](JIANQU-RELEASE.md) 和 [设备 API 契约](DEVICE-API-V1.md)。

## 1. 接入方式与职责

采用普通商户微信支付 API v3 Native：设备展示二维码，用户使用另一台手机微信扫码，服务端确认可信支付事实后自动履约，Launcher 根据服务端准入状态解锁。不是 JSAPI、小程序支付或服务商模式。

- 商户管理员：准备商户资料、开通 Native 产品、完成公众号 AppID 与商户号关联。
- 部署运维：确认环境隔离、密钥存储、HTTPS 入口及真实收款部署授权。
- BCM 超级管理员：保存候选凭据、运行无资金诊断、明确激活渠道、管理套餐及设备。
- 联调人员：使用专用生产测试设备和经授权的小额订单，扫码支付并核对订单、租约与设备状态。

代码发布、商户资料保存、诊断成功、部署允许收款、渠道激活是不同的状态。前一项成功不自动授权下一项真实资金操作。

## 2. 微信商户平台准备

登录 [微信支付商户平台](https://pay.weixin.qq.com/)，按当前商户平台实际入口办理：

1. 确认普通商户身份及 Native 支付产品已开通。
2. 准备已关联该商户号的公众号 AppID，并完成微信要求的关联确认。不要把 Launcher 包名、BCM 应用标识或未关联的 AppID 当成支付 AppID。
3. 申请商户 API 证书，安全解压官方证书包，取出 apiclient_cert.pem 和 apiclient_key.pem。
4. 设置并妥善保管 32 字节 APIv3 Key（用于通知解密等，不是 APIv2 密钥）。
5. 准备微信支付公钥及公钥 ID（优先）；如实际使用平台证书模式，准备可信的微信支付平台证书 PEM。商户 API 证书与微信验签材料不是同一份文件。

商户证书、私钥、APIv3 Key、平台验签资料必须对应实际商户及所选信任模式。不要将真实私钥、密钥、完整配置、二维码支付链接、交易详情或后台会话贴进 GitHub、聊天、日志、CI Secrets 或 Launcher。

官方参考：[Native 开发指引](https://pay.wechatpay.cn/doc/v3/merchant/4012791891)、[Native 下单](https://pay.wechatpay.cn/doc/v3/merchant/4012791877)、[签名验签](https://pay.wechatpay.cn/doc/v3/merchant/4012365342)、[支付通知](https://pay.wechatpay.cn/doc/v3/merchant/4012791882)。平台菜单可能调整，以官方当前页面为准。

## 3. 部署前置检查（运维）

环境、主机目录、服务及发布流程以 [发布契约](JIANQU-RELEASE.md) 为准。当前 PROD 使用宝塔 Nginx + 独立 Node + systemd bcm-api.service，由 GitHub Actions 发布，不另起 PM2 实例。

- 确认 TEST → PROD 的审核晋级已完成，实际 build-meta.json SHA 与部署候选一致；数据库健康。
- PROD 与 TEST 的数据库、部署 ID、配对密钥、主密钥及商户配置必须独立。
- 在 PROD 私有配置文件 /www/bcm/config/api.env（root 所有、0600）设置 RENTAL_WECHAT_CANDIDATE_KEY_FILE，指向独立绝对路径的 32 字节随机二进制主密钥文件；权限 0600，专属 API 用户 bcm-api 可读。首次初始化才生成，不得覆盖已有密钥。具体加密与恢复边界见 PAY-02A。
- 确认 NODE_ENV=production、DEVICE_API_ENV=PROD、专用数据库绑定及生产可信 Origin；模拟支付关闭。Managed 模式不得与 RENTAL_WECHAT_NATIVE_CONFIG_FILE 旧文件式凭据并存。
- 对新部署先保持两个真实收款开关关闭（默认 0）。候选配置与无资金诊断不要求开启真实收款。

核对实际公网入口（以下为 PROD，只读探测）：

```sh
curl -fsS https://bcm-admin.3cgroup.cn/build-meta.json
curl -fsS https://bcm-admin.3cgroup.cn/api/healthz
curl -sSI https://bcm-api.3cgroup.cn/api/payments/wechat/notify
curl -sSI https://bcm-admin.3cgroup.cn/api/payments/wechat/notify
```

设备域名 HEAD 应返回 204、X-Jianqu-Notify-Probe: v1-PROD、Cache-Control: no-store；管理域名同路径应拒绝（404）。PROD 设备通知路径的 GET 应拒绝（405）。TEST 使用发布契约定义的独立域名与 v1-TEST 标识。不得以伪造 POST 或伪造支付成功替代验收。

### 宝塔 Nginx 的已知陷阱

首次生产诊断曾出现应用 loopback HEAD 204、外部 HEAD 404。核查发现宝塔全局代理缓存被站点继承，通知 HEAD 可能被转换为 GET。修复见 [PR #35](https://github.com/sanchuang-dev/jianqu-admin/pull/35) 与 [BCM 宝塔入口配置](../deploy/ingress/baota.conf)：BCM 两个 HTTPS server 禁用继承的 proxy_cache，通知路径显式 proxy_cache_convert_head off。发布脚本核验公网 HEAD、环境标识及隔离；只修改 BCM 自有 vhost，不改其他网站全局配置。

宝塔面板如未显示项目，不代表服务未运行。首次生产已补普通网站登记，绑定管理及设备两个域名；实际运行仍由 systemd 与 CD 管理。不要使用面板重建站点、覆盖 vhost、切换 PHP/Node 运行方式或删除站点；面板登记只是展示投影。

## 4. 在运营后台导入商户候选

超级管理员登录 [生产管理后台](https://bcm-admin.3cgroup.cn/)，进入「租赁与交易 → 支付渠道」。

1. 按向导填写商户号、AppID，导入解压后的商户证书、私钥，填写 APIv3 Key，选择微信支付公钥或平台证书信任模式并提供对应资料。
2. 保存候选版本，确认本地校验全部通过：证书有效期、商户私钥匹配、密钥格式和验签材料。
3. 手动运行连接诊断。微信无资金 echo 预期 HTTP 200、签名与挑战值通过；通知入口预期 HTTP 204 且环境标识匹配。
4. 核对诊断对应当前候选版本。换版需重新诊断；激活使用一小时内有效诊断。手动诊断全局至少间隔 30 秒。

单个 PEM 文件最大 4096 字节；不要直接上传 ZIP。已保存凭据不会回显；编辑同一商户可保留未替换材料，切换商户须重新提交完整凭据。

echo 是无资金探测，不证明 Native 下单权限、AppID 关联、APIv3 Key 实际解密能力或真实回调。2026-12-07 起不再设置额外的无资金诊断部署开关；不要为诊断开启真实收款。

## 5. 获得授权后开启真实收款

只有维护者明确授权真实收款，运维才可在目标 PROD 私有配置中设置：

```dotenv
RENTAL_WECHAT_MANAGED=1
RENTAL_WECHAT_NATIVE_ENABLED=1
```

这不是可无条件执行的初始化步骤。修改前确认没有旧文件式 Native 意图、无模拟配置、主密钥可用，保留受限的原配置备份，避免与正在执行的部署并发修改。只变更上述门禁，不打印整个 env；经授权重启 bcm-api，检查服务健康、实际进程门禁和运行 SHA、公网 HEAD 204。启动失败恢复原配置并核查服务；不得为恢复服务回滚已有支付事实数据库。

然后由超级管理员进入「渠道启停」，确认当前候选与新鲜诊断，点击「启用真实收款」并完成确认。此时才允许创建新的真实支付交易。只打开环境变量不会自动激活商户渠道。

需要停止新交易时优先使用「暂停」；保留已有订单查单、关单与通知处理。不要直接删除商户历史版本、重置支付数据库或重新生成主密钥。轮换限制及恢复规则见 PAY-02C。

## 6. 首笔真实交易验收

先明确授权真实小额支付，使用专用设备，避免影响正式客户或误购正式套餐。

1. 在 PROD 后台登记资产，使用生产 Launcher 发起动态接入并完成认领、配对与绑定；确保设备接入的环境是 PROD，而不是 TEST。
2. 发布临时小额租赁套餐（例如人民币 0.01 元、1 个月）。PROD 不接受 TEST-only 套餐；测试套餐仍是真实资金、真实租约。当前未接入按设备限定套餐的验证，不应假定该临时套餐仅对测试设备可见。
3. 通过 Launcher 选择套餐、发起订单；检查金额及二维码来自服务端签名验证后的 Native code_url，不能用模拟码。
4. 用户在手机微信扫码确认金额及商户后付款。等待系统自动确认，不手动改数据库状态、不重复创建新单。
5. 后台核对支付渠道 wechat_native、真实微信交易号、实际支付金额、支付事件、订单已支付且已履约。
6. 核对租约与权益授予：每笔成功订单仅一条租约/权益授予，月租使用固定 30 天（精确 30×24 小时），续租按 PAY-01 计算。
7. 检查 Launcher 自动解锁；随后补验重启/断网恢复后权益仍正确。不要只凭扫码成功截图判定履约成功。
8. 验收后下架临时套餐，恢复运营定价（由运营人员授权操作）。如需退款、回收权益或处理真实异常单，另行授权并核对真实资金事实，不直接删除记录。

## 7. 排障与运维

| 现象 | 首要检查 |
| --- | --- |
| 候选保存失败 | 主密钥绝对路径、32 字节长度、权限及部署绑定；不要换密钥试错 |
| 本地检查失败 | 证书有效期、商户证书/私钥匹配、APIv3 Key 格式、信任模式及 ID |
| echo 失败 | 对应商户证书与平台信任材料、微信请求编号、系统时间、出站 HTTPS；未验签响应不作为可信事实 |
| echo 通过、HEAD 失败 | 公网 DNS/TLS、设备域名路径、Nginx 缓存/HEAD 转换、环境标识；先区分应用与公网 ingress |
| 渠道无法激活 | 部署门禁、当前候选版本及诊断有效期、旧文件式意图、在途交易和版本冲突 |
| 真实下单失败 | Native 产品权限、AppID 与商户绑定、签名响应、订单金额及当前激活版本 |
| 用户已支付但设备未解锁 | 原单支付结果、真实通知或可信查单、履约状态、租约/grant、设备准入及客户端轮询；不得要求用户重复付款 |
| 未知支付/关单结果 | 使用既有后台查单及恢复机制处理原商户单号，不新建替代交易、不手工标记已支付 |

服务器只读核查可使用 systemctl status bcm-api、journalctl -u bcm-api 及前述 HTTPS 健康探测。查询支付事实优先用管理后台及受控只读核查；禁止输出秘密、完整通知正文或客户身份。保留历史商户版本，数据库及主密钥分开备份，恢复时保证同一环境与部署 ID。证书、信任材料到期及 TLS 自动续期需持续运维，不能因首次接入成功就假定续期已验证。

## 8. 首次生产实测记录（2026-12-08）

生产候选 [PR #37](https://github.com/sanchuang-dev/jianqu-admin/pull/37)，实际运行 SHA [fb3cecf](https://github.com/sanchuang-dev/jianqu-admin/commit/fb3cecf97597351ff53915739460ca93b35c3e58)，[生产发布流水线](https://github.com/sanchuang-dev/jianqu-admin/actions/runs/47975207112) 成功。以下是当日现场只读核查及操作者确认的历史记录，不代表未来部署状态。

| 验收项 | 实际结果 |
| --- | --- |
| 商户无资金诊断 | 微信 echo HTTP 200；通知 HEAD 204，v1-PROD、no-store |
| 渠道激活 | Managed 候选启用，accepting=1，revision=1 |
| 设备 | Windows 5558 模拟器，生产资产编号 1 |
| 首笔真实交易 | CNY 1 分，wechat_native，提交 1 次，取得微信交易号 |
| 订单 | closed / paid / fulfilled，支付意图 succeeded，provider_state=paid |
| 持久化 | 1 条 confirmed 支付事件，1 条权益授予 |
| 租约 | fixed_30_day_month，30 天整 |
| 履约时间差 | persisted fulfilled_at 与 paid_at 相差 571 ms，不等同于全链路实测网络延迟 |
| 租约时间（UTC+8） | 2026-12-08 12:11:27 至 2027-01-07 12:11:27 |
| 客户端 | 操作者确认付款后自动解锁 |

结论：首次生产扫码 → 可信支付确认 → 自动履约 → 设备解锁的主链路已实测通过。单次支付成功不是完整支付运维验收。

尚未独立取得本次微信主动通知与主动查单的触发来源证据，因此不宣称真实通知验签及 APIv3 解密已经单独验收；真实重复通知、重启后权益恢复、独立账单对账、证书自动续期及退款流程也未在本次实测中验证。隔离 fixture 回归与真实生产验收应分别记录。
