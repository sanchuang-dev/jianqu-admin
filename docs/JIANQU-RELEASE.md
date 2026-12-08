# BCM 后台发布契约（唯一部署决策源）

2026-12-04 维护者确认。产品与业务边界见 [总体架构](JIANQU-ARCHITECTURE.md)；技术运行事实以配置、工作流和现场为准。通用 [Starter 部署指引](DEPLOYMENT.md) 是参考，不另行定义本项目的环境和发布规则。

## 分支、目标和命名

| 分支 | 唯一发布目标 | 支付边界 |
| --- | --- | --- |
| feat/* | 施工、PR 验证 | 隔离测试 |
| dev | Windows 本地开发与集成 | 隔离模拟渠道，不部署服务器 |
| test | Proto 线上原型，bcm-admin.proto.3cgroup.cn（设备 bcm-api.proto.3cgroup.cn） | 受控联调，默认不开放真实收款 |
| prod | 宝塔正式环境，bcm-admin.3cgroup.cn（设备 bcm-api.3cgroup.cn） | 正式微信支付，仅在独立授权及配置完成后启用 |

晋级固定 feat/* → dev → test → prod，禁止直接向环境分支施工或跳级。CI/CD 归 jianqu-admin 自身，不另在 proto-infra 建应用发布流程。经审核的晋级 PR 合并触发对应环境自动发布；首次接入、资金操作和环境晋级必须获维护者授权。任何分支都不得自动授予真实扣款权。

BCM 是已确认的内部基础设施代号，非最终产品品牌，含义见总体架构。服务/容器命名采用 bcm-admin、bcm-api，独立数据目录采用 bcm 命名空间（绝对路径与端口以实机预检为准）。现有仓库名、Android 包名、brand.json appId、契约与现有数据身份不随代号变更。设备入口使用上表独立域名，Admin 域名不暴露设备路由；设备域名只允许已冻结的设备路径及方法，新业务路由随对应契约晋级。

## 运行和隔离

两个线上环境均使用 NODE_ENV=production（Secure Cookie、精确 HTTPS Origin、拒绝开发种子）；设备绑定 DEVICE_API_ENV 分别为 TEST/PROD，DEVICE_DB_ID、DEVICE_PAIRING_KEY、数据库、会话、商户配置及发布身份独立。Node 运行模式不等同业务环境；禁止仅凭分支或 NODE_ENV 开启支付。模拟渠道只允许显式授权的隔离非生产环境，禁止 PROD 及未经授权的公网模拟确认。RENT-01 的显式配置为 `RENTAL_TEST_SIMULATED=1`，仅独立 TEST 数据库绑定允许，默认 0；Proto 仍为 NODE_ENV=production，PROD 配置 1 会拒绝启动。管理员可在「系统管理 → 运行环境」查看**实际运行进程**的 TEST 模拟结算状态：已启用、未启用或不适用；该状态只用于核对环境，不会自行开启渠道、创建套餐或证明租赁纵切已通过。启用需运营负责人按 TEST 联调任务明确授权，并独立核对真实订单/租约。以 RENT-01/PAY-01 实际契约和配置为准。

Proto 复用已有 Caddy 入口；宝塔复用现有 Nginx；优先 CI 构建 Linux 产物，采用现有主机可验证的运行方式，不能猜测 Node、Docker、PM2 可用性或占用现有端口。只开放所需 HTTPS 路径；Admin 同源 /api 去前缀一次，设备入口遵守 [设备契约](DEVICE-API-V1.md)，原生 API 端口不直接开放公网，其他站点、端口、数据库、密钥不可共用或覆盖。若需共享入口配置，仅作一次明确授权的应用级接入，不挟持其他站点。

## 发布版本

后台整体版本唯一源为 apps/api/package.json 的 version；Admin 与 API 是同一发布单元。Launcher、未来小程序各自拥有客户端版本。完整 Git SHA 为构建身份，不替代语义版本号。CI 同次构建生成 release-meta.json 与 Admin dist/build-meta.json；启动进程必须注入与当前包相同的 BUILD_ID。系统管理 / 运行环境显示实际运行后台版本、构建 SHA、设备业务环境与 Node 模式。不得把 GitHub 最新提交当作服务器当前版本。

## CI 与发布验收

dev/test/prod push 与 PR 均检查；Linux 完整检查、真实浏览器 smoke、生产依赖打包和解压重定位后实际 API 启动/SQLite/会话/版本验证。test/prod 非 PR 构建上传 SHA256 可核验的发布候选包；发布包包含编译产物、生产依赖、迁移和必要根配置，不包含真实密钥/数据库。目标 Node 与架构必须匹配。CI 通过后由同一个 deploy/activate.sh + deploy/publish.sh 执行审核后的 dev → test / test → prod 晋级；验证 GitHub 关联的已合并 PR、分支最新 SHA、固定 SSH 指纹及包摘要，真实服务启动和外部 HTTPS 校验。CI 生成包不等于上线。

经授权首次接入前分别核实主机身份（固定 SSH 主机指纹）、OS/架构、运行时、资源、监听、代理、TLS 与 DNS。按维护者明确要求复用现有组织 SSH Secrets：当前 SSH 传输及 systemd 激活仍使用既有 root 身份，仅在已审核环境分支晋级执行；API 始终以专属非 root 用户运行。这是当前最小接入方式，不等同于 SSH 最小权限隔离，组织 Secrets 可见范围及独立发布身份后续由运维收敛。服务端业务秘密不进入 Actions。使用独立持久数据、配置、备份和版本目录；非 root 单写者 API、串行发布、拒绝过时 SHA。迁移须在在线一致备份副本上预演，停写后保留最终恢复点；禁止自动用旧库覆盖新写入。部署前后记录实际运行 SHA、健康、真实鉴权、静态资源/深链、迁移、恢复证据，失败停止并保留现场。部署执行器先在真实主机的独立库/在线备份副本预演迁移，再停止旧服务、备份、迁移、原子切换 current。失败只在迁移目录完全一致时尝试恢复旧应用版本；绝不自动还原旧数据库。若迁移后不兼容则停止并保留现场。

## 首次接入实测（2026-12-04）

维护者授权直接复用组织已有 SSH Secrets，不新增同义变量：Proto 使用 PROTO_SERVER_A_HOST / USER / PORT / PASSWORD（全名前缀 PROTO_SERVER_A_），宝塔使用 BT_PROD_SSH_HOST / USER / PORT / PASSWORD（全名前缀 BT_PROD_SSH_）。通过已有 local-life 发布工作流固定的 ED25519 主机指纹校验；不读取或输出秘密。初始化与当前自动发布复用已授权的组织 SSH 身份；应用进程采用独立 bcm-api 服务账户。

| 项目 | Proto TEST | 宝塔 PROD |
| --- | --- | --- |
| 主机实际架构 / OS | x86_64 / Alibaba Cloud Linux 3 | x86_64 / Alibaba Cloud Linux 4 |
| 运行设施 | 现有 Docker / Caddy；BCM 独立 Node 26.13.1 + systemd | 现有 Node 24、PM2 / 宝塔 Nginx；BCM 独立 Node 26.13.1 + systemd |
| BCM 根目录 | /srv/bcm | /www/bcm |
| API 端口 | 18082（仅 loopback） | 18082（仅 loopback） |
| 私有配置 | config/api.env | config/api.env |
| 持久数据库目标 | data/app.sqlite | data/app.sqlite |
| 版本 / 暂存 / 备份 | releases / incoming / backups | releases / incoming / backups |
| 站点 | Caddy 主文件增加单一 BCM import，自动 ACME | 宝塔专属 Nginx site，复用宝塔 ACME HTTP-01 签发双域名证书 |

以上相对目录以各自主机 BCM 根目录为基准。两端独立创建目录及 bcm-api 系统用户、root-only 配置文件（0600），生成各自随机部署 UUID 和设备 HMAC 配对密钥；未创建业务数据库、未启动服务、未修改共享 Caddy/Nginx、未启用收款。不得把 TEST 配置复制到 PROD。最终激活前重新确认端口、权限及配置。证据：[SSH 只读预检](https://github.com/sanchuang-dev/jianqu-admin/actions/runs/47291551918)、[主机初始化](https://github.com/sanchuang-dev/jianqu-admin/actions/runs/47291941158)。

## HTTPS 与常设 CD

2026-12-04 实测两机可运行 CI 固定 Node 26.13.1 及 node:sqlite，因此 BCM 统一使用随包发送的独立 Node 可执行文件和 systemd bcm-api.service，不升级系统 Node、不增加 Docker 镜像链或 PM2 体系。实际部署仍须验证目标 libSQL 原生依赖和 SQLite 迁移。[运行时及 DNS 实测](https://github.com/sanchuang-dev/jianqu-admin/actions/runs/47294705801)。

[Proto HTTPS](https://github.com/sanchuang-dev/jianqu-admin/actions/runs/47295198678) 与 [宝塔 HTTPS](https://github.com/sanchuang-dev/jianqu-admin/actions/runs/47295535582) 均验证真实 TLS、设备域名拒绝员工接口；当时未装载应用，根路径 404 不代表后台已上线。Proto 只新增 /etc/caddy/bcm.caddy 及 Caddyfile import，验证并 reload；宝塔只新增 /www/server/panel/vhost/nginx/bcm-admin.3cgroup.cn.conf，私有证书在 /www/bcm/config/tls，保留 HTTP-01 challenge，证书首次有效期至 2027-03-04。独立代理配置在 deploy/ingress/，共享入口不随每次发布覆盖；如被外部发布覆盖，HTTPS 验收失败而非继续假绿。

常设 CD 仅 test/prod 的审核晋级 push 触发，dev 只 CI。新运行包包含与 CI 相同的 Node 可执行文件，校验源 SHA、运行环境及原生模块迁移，服务仅监听 127.0.0.1:18082。发布后验证真实进程、数据库健康、Admin 深链与资源、build-meta、鉴权拒绝、独立设备域名以及错误环境 409/no-store/requestId。真实管理员创建使用既有交互 bootstrap，不部署默认密码。

## 当前未决

首次 Proto 已通过 [47304511860](https://github.com/sanchuang-dev/jianqu-admin/actions/runs/47304511860)，实际 SHA 22444c8；[47307333373](https://github.com/sanchuang-dev/jianqu-admin/actions/runs/47307333373) 验证 HTTPS 管理员登录和联调设备登记。2026-12-08 已完成首次 PROD 商户配置、独立真实收款授权、Android 模拟器配对及小额真实支付履约解锁主链路。操作与实测记录见 [微信 Native 支付接入与生产验收指南](WECHAT-NATIVE-ONBOARDING.md)。后续仍需补验真实回调独立证据、真实重复通知、重启权益恢复、独立账单对账及宝塔证书自动续期与 reload（首次已签发但续期链未验证）；后续生产资金操作仍需按任务独立授权。
