# BCM 后台发布契约（唯一部署决策源）

2026-12-04 维护者确认。产品与业务边界见 [总体架构](JIANQU-ARCHITECTURE.md)；技术运行事实以配置、工作流和现场为准。通用 [Starter 部署指引](DEPLOYMENT.md) 是参考，不另行定义本项目的环境和发布规则。

## 分支、目标和命名

| 分支 | 唯一发布目标 | 支付边界 |
| --- | --- | --- |
| feat/* | 施工、PR 验证 | 隔离测试 |
| dev | Windows 本地开发与集成 | 隔离模拟渠道，不部署服务器 |
| test | Proto 线上原型，bcm-admin.proto.3cgroup.cn | 受控联调，默认不开放真实收款 |
| prod | 宝塔正式环境，bcm-admin.3cgroup.cn | 正式微信支付，仅在独立授权及配置完成后启用 |

晋级固定 feat/* → dev → test → prod，禁止直接向环境分支施工或跳级。CI/CD 归 jianqu-admin 自身，不另在 proto-infra 建应用发布流程。经审核的晋级 PR 合并触发对应环境自动发布；首次接入、资金操作和环境晋级必须获维护者授权。任何分支都不得自动授予真实扣款权。

BCM 是已确认的内部基础设施代号，非最终产品品牌，含义见总体架构。服务/容器命名采用 bcm-admin、bcm-api，独立数据目录采用 bcm 命名空间（绝对路径与端口以实机预检为准）。现有仓库名、Android 包名、brand.json appId、契约与现有数据身份不随代号变更。bcm-api.3cgroup.cn 仅为未来需要独立 API Origin 时的候选，不在本轮配置。

## 运行和隔离

两个线上环境均使用 NODE_ENV=production（Secure Cookie、精确 HTTPS Origin、拒绝开发种子）；设备绑定 DEVICE_API_ENV 分别为 TEST/PROD，DEVICE_DB_ID、DEVICE_PAIRING_KEY、数据库、会话、商户配置及发布身份独立。Node 运行模式不等同业务环境；禁止仅凭分支或 NODE_ENV 开启支付。模拟渠道只允许显式授权的隔离非生产环境，禁止 PROD 及未经授权的公网模拟确认。以 RENT-01/PAY-01 实际契约和配置为准。

Proto 复用已有 Caddy 入口；宝塔复用现有 Nginx；优先 CI 构建 Linux 产物，采用现有主机可验证的运行方式，不能猜测 Node、Docker、PM2 可用性或占用现有端口。只开放所需 HTTPS 路径；Admin 同源 /api 去前缀一次，设备入口遵守 [设备契约](DEVICE-API-V1.md)，原生 API 端口不直接开放公网，其他站点、端口、数据库、密钥不可共用或覆盖。若需共享入口配置，仅作一次明确授权的应用级接入，不挟持其他站点。

## 发布版本

后台整体版本唯一源为 apps/api/package.json 的 version；Admin 与 API 是同一发布单元。Launcher、未来小程序各自拥有客户端版本。完整 Git SHA 为构建身份，不替代语义版本号。CI 同次构建生成 release-meta.json 与 Admin dist/build-meta.json；启动进程必须注入与当前包相同的 BUILD_ID。系统管理 / 运行环境显示实际运行后台版本、构建 SHA、设备业务环境与 Node 模式。不得把 GitHub 最新提交当作服务器当前版本。

## CI 与发布验收

dev/test/prod push 与 PR 均检查；Linux 完整检查、真实浏览器 smoke、生产依赖打包和解压重定位后实际 API 启动/SQLite/会话/版本验证。test/prod 非 PR 构建上传 SHA256 可核验的发布候选包；发布包包含编译产物、生产依赖、迁移和必要根配置，不包含真实密钥/数据库。目标 Node 与架构必须匹配。服务器激活脚本尚未实施；CI 生成包不等于上线。

经授权首次接入前分别核实主机身份（固定 SSH 主机指纹）、OS/架构、运行时、资源、监听、代理、TLS 与 DNS。root 仅限首次授权配置；日常独立最小权限发布身份、GitHub Environment Secrets 和服务端秘密文件，不提交或记录凭据。使用独立持久数据、配置、备份和版本目录；非 root 单写者 API、串行发布、拒绝过时 SHA。迁移须在在线一致备份副本上预演，停写后保留最终恢复点；禁止自动用旧库覆盖新写入。部署前后记录实际运行 SHA、健康、真实鉴权、静态资源/深链、迁移、恢复证据，失败停止并保留现场。真实服务器参数、激活、回滚与公网验收均待 DEPLOY-01，不得凭本文宣称已上线。

## 首次接入实测（2026-12-04）

维护者授权直接复用组织已有 SSH Secrets，不新增同义变量：Proto 使用 PROTO_SERVER_A_HOST / USER / PORT / PASSWORD（全名前缀 PROTO_SERVER_A_），宝塔使用 BT_PROD_SSH_HOST / USER / PORT / PASSWORD（全名前缀 BT_PROD_SSH_）。通过已有 local-life 发布工作流固定的 ED25519 主机指纹校验；不读取或输出秘密。现有 SSH 登录为 root，仅用于获准的初始化操作；应用进程采用独立 bcm-api 服务账户。日常发布身份及激活方式尚待实现，不把 root 初始化脚本直接当常设发布器。

| 项目 | Proto TEST | 宝塔 PROD |
| --- | --- | --- |
| 主机实际架构 / OS | x86_64 / Alibaba Cloud Linux 3 | x86_64 / Alibaba Cloud Linux 4 |
| 运行设施 | Docker 26.1.3 / Caddy | 现有 Node 24、PM2 / 宝塔 Nginx（BCM 仍需独立 Node 26.13.1 运行时） |
| BCM 根目录 | /srv/bcm | /www/bcm |
| API 端口（接入前空闲，非已监听） | 18082（容器映射仅 loopback） | 18082（仅 loopback） |
| 私有配置 | config/api.env | config/api.env |
| 持久数据库目标 | data/app.sqlite | data/app.sqlite |
| 版本 / 暂存 / 备份 | releases / incoming / backups | releases / incoming / backups |
| 站点 | DNS 已解析，Caddy 尚无 BCM 站点与独立 include，TLS 未接通 | DNS 已解析，Nginx 已有宝塔站点 include，尚无 BCM 站点配置及该域名专属证书 |

以上相对目录以各自主机 BCM 根目录为基准。两端独立创建目录及 bcm-api 系统用户、root-only 配置文件（0600），生成各自随机部署 UUID 和设备 HMAC 配对密钥；未创建业务数据库、未启动服务、未修改共享 Caddy/Nginx、未启用收款。不得把 TEST 配置复制到 PROD。最终激活前重新确认端口、权限及配置。证据：[SSH 只读预检](https://github.com/sanchuang-dev/jianqu-admin/actions/runs/47291551918)、[主机初始化](https://github.com/sanchuang-dev/jianqu-admin/actions/runs/47291941158)。

## 当前未决

专属站点及 TLS、设备入口与受控 Admin 的访问隔离（以 DEVICE-API-V1.md 为准）、运行时装配、常设 CD 与激活/回滚验证、首次管理员 bootstrap、真实在线联调。Proto Caddy 主文件暂没有 import，避免未经核对直接覆盖共享配置；宝塔沿既有站点 include 增加独立站点。生产商户配置和真实交易授权仍独立未决。
