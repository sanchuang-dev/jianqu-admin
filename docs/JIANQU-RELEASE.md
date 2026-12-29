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

### Proto 计算节点临时验收

仅经维护者授权，使用 [单节点隔离验收](COMPUTE-CLOUD-TEST.md) 的手动工作流验证当前已部署的 test 版本。设备域在临时服务就绪时限于 POST /compute-node/v1/{trial,enroll,claim,sync,grant} 和 GET /~!frp 的 WebSocket 升级。Caddy 转发到回环 18083、18084 并核准升级来源。无就绪标志时按未匹配路径处理。常设 API、Admin 域、PROD 入口和发布顺序均不改变。

## 发布版本

后台整体版本唯一源为 apps/api/package.json 的 version；Admin 与 API 是同一发布单元。Launcher、未来小程序各自拥有客户端版本。完整 Git SHA 为构建身份，不替代语义版本号。CI 同次构建生成 release-meta.json 与 Admin dist/build-meta.json；启动进程必须注入与当前包相同的 BUILD_ID。系统管理 / 运行环境显示实际运行后台版本、构建 SHA、设备业务环境与 Node 模式。不得把 GitHub 最新提交当作服务器当前版本。

## CI 与发布验收

dev/test/prod push 与 PR 均检查；Linux 完整检查、真实浏览器 smoke、生产依赖打包和解压重定位后实际 API 启动/SQLite/会话/版本验证。test/prod 非 PR 构建上传 SHA256 可核验的发布候选包；发布包包含编译产物、生产依赖、迁移和必要根配置，不包含真实密钥/数据库。目标 Node 与架构必须匹配。CI 通过后由同一个 deploy/activate.sh + deploy/publish.sh 执行审核后的 dev → test / test → prod 晋级；验证 GitHub 关联的已合并 PR、分支最新 SHA、固定 SSH 指纹及包摘要，真实服务启动和外部 HTTPS 校验。CI 生成包不等于上线。

经授权首次接入前分别核实主机身份（固定 SSH 主机指纹）、OS/架构、运行时、资源、监听、代理、TLS 与 DNS。按维护者明确要求复用现有组织 SSH Secrets：当前 SSH 传输及 systemd 激活仍使用既有 root 身份，仅在已审核环境分支晋级执行；API 始终以专属非 root 用户运行。这是当前最小接入方式，不等同于 SSH 最小权限隔离，组织 Secrets 可见范围及独立发布身份后续由运维收敛。服务端业务秘密不进入 Actions。使用独立持久数据、配置、备份和版本目录；非 root 单写者 API、串行发布、拒绝过时 SHA。迁移须在在线一致备份副本上预演，停写后保留最终恢复点；禁止自动用旧库覆盖新写入。部署前后记录实际运行 SHA、健康、真实鉴权、静态资源/深链、迁移、恢复证据，失败停止并保留现场。部署执行器先在真实主机的独立库/在线备份副本预演迁移，再停止旧服务、备份、迁移、原子切换 current。失败只在迁移目录完全一致时尝试恢复旧应用版本；绝不自动还原旧数据库。若迁移后不兼容则停止并保留现场。

Proto TEST 在部署锁内释放重复上传的临时归档和 Node 副本。只处理 BCM 暂存目录内的普通文件，核对完整校验清单、解包版本的管理端与服务端元数据和运行时。运行包、回滚版本、数据库、APK、备份及密钥不参与清理。停服前检查备份可用容量，余量不足时保留当前服务。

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

## APP-OPS 服务器运行时与恢复点

APP-OPS 自 03/04 集成起，TEST/PROD 主机需在首次晋级前独立装配 Java 17 Headless 与官方 Android SDK Build Tools **35.0.0**（Linux x86_64），无需完整 SDK 或 Android Studio。沿用独立 Node 26.13.1；Java/Build Tools 不放进版本目录、不由发布流程自动升级系统软件。下载按官方 SDK 仓库元数据核对归档长度和校验值，安装到 root 管理、bcm-api 只读可执行的稳定目录。两项配置必须为绝对路径；示例为 Proto 实测值，PROD 不得照抄 TEST 根目录：

~~~ini
APP_OPS_BUILD_TOOLS_DIR=/srv/bcm/tools/android-build-tools/35.0.0
APP_OPS_JAVA_PATH=/usr/lib/jvm/jre-17-openjdk/bin/java
~~~

以应用配置的 APP_OPS_STORAGE_DIR 为准，线上部署限定在本环境的 data/app-ops（默认 DATABASE_PATH 同目录下 app-ops），不得放入 release、共享站点或公网静态目录。TEST 为 /srv/bcm/data/app-ops，PROD 为 /www/bcm/data/app-ops；按环境/appId/versionId.apk 存储；临时上传 .tmp 不属于恢复点。保留专属用户/权限；禁止复制跨环境身份或密钥。Launcher signer pin 另按自更新专项授权配置，本条不授权自更新或 PROD 晋级。

发布包保留两个既有自制、无代码测试签名 APK 样本及独立验证脚本，不包含测试私钥或完整测试套件。activate 在停旧服务之前，以 bcm-api 身份调用候选包实际 inspectApk 验证正样本元数据/签名和坏 APK 的拒绝；工具缺失或校验失败即停止发布。启动新版本、核对进程身份之后，用同一发布包、同一主机工具路径启动临时 loopback API、独立随机 TEST 绑定/管理员/SQLite，实际走认证 HTTP 上传正反样本及备份恢复验证，清理临时数据；不接触在线业务库、真实账号、支付或设备。不开放公网测试路由。publish 验证设备域 APP-OPS 的鉴权拒绝及 Admin/设备域隔离；所有检查必须通过才能记录发布成功。

SQLite Online Backup 仍用于在线迁移预演，只含数据库，不作为完整 APP-OPS 恢复点。停写后、持有现有发布锁的最终备份，按数据库快照中的全部版本行复制对应 APK（含已下架/撤回版本），校验长度及 SHA-256，保留 app-ops/<环境>/<appId>/<versionId>.apk，并最后写入 app-ops-assets.json（绑定原 database.sqlite 摘要与环境、文件清单）。缺失、损坏或未完成清单即拒绝完整恢复点；不自动删除历史资产/备份。最终快照与 APK 清单应作为同一个私有备份单元留存，定期加密异地备份；不把迁移预演的 SQLite-only 快照误当完整恢复点。

手工完整备份/恢复沿用 [数据库维护规范](DATABASE-MAINTENANCE.md)，需先停止所有 API/CLI 写入者并锁定部署。使用当前/兼容发布包中 verification/app-ops-assets.mjs（Node 路径使用该发布包 runtime/node），在加载本环境正常配置且以 bcm-api 身份执行时，参数为 <backup|verify|verify-live> <绝对 release 根目录> <绝对 backup bundle>。backup 仅对刚完成的离线 SQLite 备份执行，verify 核对清单和备份 APK；恢复前先 verify，把完整 app-ops 目录复制到独立候选路径并保留权限、核对空间，使用本环境配置和候选 APP_OPS_STORAGE_DIR 执行 verify-live；保留原库和资产目录/现场、停写后将已验候选资产放到本环境配置的最终目录，再执行既有 db:restore（设备凭证与会话撤销、重新配对）。恢复失败不得自动恢复旧库或删除原资产；必须明确核对数据库/资产对应关系、实际服务和关键业务再启动。仅数据库且含 APP-OPS 版本记录的旧备份不具备完整恢复条件。脚本不替代人工灾难恢复授权，不直接覆盖在线库。

2026-12-10 Proto 实测缺少 Java 与 Build Tools 配置时，真实上传返回 apk_tools_unavailable（请求 cce3a156-2878-4236-a50a-6da4e0221dfb）。补齐 OpenJDK 17 Headless、Build Tools 35.0.0、两项配置后同样本实际上传、元数据及签名回读、批准/上架成功；证据见 [APP-OPS-03](https://github.com/sanchuang-dev/jianqu-admin/issues/41#issuecomment-7573551012)。PROD 尚未执行该运行时装配或验收。



## 当前未决

首次 Proto 已通过 [47304511860](https://github.com/sanchuang-dev/jianqu-admin/actions/runs/47304511860)，实际 SHA 22444c8；[47307333373](https://github.com/sanchuang-dev/jianqu-admin/actions/runs/47307333373) 验证 HTTPS 管理员登录和联调设备登记。2026-12-08 已完成首次 PROD 商户配置、独立真实收款授权、Android 模拟器配对及小额真实支付履约解锁主链路。操作与实测记录见 [微信 Native 支付接入与生产验收指南](WECHAT-NATIVE-ONBOARDING.md)。后续仍需补验真实回调独立证据、真实重复通知、重启权益恢复、独立账单对账及宝塔证书自动续期与 reload（首次已签发但续期链未验证）；后续生产资金操作仍需按任务独立授权。
