# BCM Compute · Windows 受管联调

[里程碑 #83](https://github.com/sanchuang-dev/jianqu-admin/issues/83) 下的 #88、#91、#92 和独立节点仓 #2、#5。本轮只验证一个 Windows 工作机、一组固定服务和一个回环隧道。原有 [三模式样本](COMPUTE-V1.md) 仍可单独使用。两套联调复用执行器、三种 RPC、任务账本、JetStream 消费者和探针。

## 已启用的接口

管理面沿用 BCM Cookie 会话、管理员角色、写请求 Origin 和 CSRF 校验。外部路径带 /api，Hono 内部去掉该前缀。契约见 packages/contracts/src/compute-admin.ts。所有响应禁止缓存。写入与成功审计同一数据库批次，失败审计不记请求体。

| 管理接口 | 效果 |
| --- | --- |
| GET /api/compute | 200。管理员查看节点、固定绑定和最近 50 项异步任务。普通启动未注入 TEST 资源池时返回未启用状态 |
| POST /api/compute/nodes | 201。分配一个专属端口并返回一次性码，10 分钟内完成注册、批准与领取。测试库中撤销后的端口保留隔离 |
| POST /api/compute/nodes/{id}/action | 200。按 revision 批准、暂停、恢复、撤销。冲突 409，状态变更增加 generation 并立即取消原映射上的在途请求 |

无会话返回 401，角色或写入校验失败返回 403，输入无效返回 400。功能关闭或端口用尽时登记返回 503。设备控制端、frps 插件、私有调用入口与管理监听独立。关闭语音配置即可验收。

1. 服务在本机生成临时自签叶证书和领取秘密，向 HTTPS 控制端的 /compute-node/v1/enroll 登记。管理员对照工作机上的 SHA-256 指纹。批准前 claim 返回 202。批准后发放控制凭据，首次通过 sync 后销毁领取摘要。
2. 每秒同步一次。grant 下发绑定 TEST、节点、代次、代理名和端口的单次许可。frps 必须依次通过 Login 和 NewProxy。插件独占回环端口，15 秒后不能使用未消费的许可。只放行指定 TCP 映射。客户端会校验服务器证书，服务端限制映射地址与可用端口。
3. BCM 用测试 CA 签发的客户端证书和独立派生的 RPC 令牌调用映射，校验节点叶证书和指纹。连续两次真实探测成功才可调度。映射故障、暂停、撤销或心跳过期后停止派发。异步任务按节点及代次限制认领、续租和结果写入。只有原有隔离转码样本允许到期后按账本重试。
4. 本轮没有公网端口、正式 CA、可配置服务包或跨机路由。控制端密钥仅在试验进程内有效。Windows 服务在同一试验内可复用 DPAPI 身份，控制端重启需重新接入。服务暂停会取消运行中的样本。普通启动没有接入生产节点的入口。

## 复现

Windows amd64，已授权的临时管理员窗口。需 Go 1.27.5、Node 26.13.1、项目 pnpm、Chrome、OpenSSL、独立 FFmpeg、frp 0.72.1 和 NATS Server 2.15.4。先在 [节点仓](https://github.com/sanchuang-dev/compute-node) 按 README 构建服务。仅使用受信本机程序。脚本临时创建按需启动的 BCMComputeTest 服务和受限目录，使用 LocalService，结束后删除。发现同名服务时拒绝接管。PowerShell 子进程只对本次本地试验脚本使用 RemoteSigned，系统和用户配置保持原状。

在进程环境中设置下列绝对路径，不在命令行提供凭据。

| 变量 | 指向 |
| --- | --- |
| COMPUTE_SERVICE_EXE、COMPUTE_TRIAL_SCRIPT | 节点仓构建的 compute-service.exe 和 scripts/service-trial.ps1 |
| COMPUTE_FRPS、COMPUTE_FRPC、COMPUTE_NATS | frps.exe、frpc.exe、nats-server.exe |
| COMPUTE_OPENSSL、COMPUTE_FFMPEG、COMPUTE_CHROME | openssl.exe、ffmpeg.exe、chrome.exe |
| COMPUTE_EVIDENCE | 独立截图输出目录 |

在 BCM 仓根目录运行。

```powershell
.\scripts\pnpm-local.cmd --filter @starter/api-client... build
.\scripts\pnpm-local.cmd --filter @starter/api build
$env:NODE_ENV = 'test'
node scripts/compute-managed.mjs
```

脚本使用一次性 CA、随机回环端口和临时 SQLite，启动独立管理页面与 Chrome。验收覆盖运营员拒绝、接入码重用、错误认领、审批指纹、证书错配、三模式样本、流式取消、真实断线重连、管理端暂停与恢复、服务暂停与恢复、移除接入码后服务重启、传输中撤销、旧凭据拒绝和清理。保留桌面、窄屏、服务与任务四张截图，不截取接入码。工作机重启、跨机、资源压力、自动升级和动态调度不在本轮范围内。

## 排空、服务包和升级试验

针对 [节点 #4](https://github.com/sanchuang-dev/compute-node/issues/4) 和 [节点 #5](https://github.com/sanchuang-dev/compute-node/issues/5)。按上述步骤准备后，额外设置 COMPUTE_MAINTENANCE=1、COMPUTE_PACK_EXE、COMPUTE_UPGRADE_SCRIPT、COMPUTE_CANDIDATE 和 COMPUTE_CANDIDATE_SHA256。分别提供 compute-pack.exe、service-upgrade.ps1、候选服务的绝对路径和通过独立可信渠道取得的 SHA-256。service-trial.ps1 和 service-upgrade.ps1 必须与 service-common.ps1 同目录。再次运行 `node scripts/compute-managed.mjs`。两个构建必须字节不同，隔离试验可用相同提交的常规构建和 -trimpath 构建。

1. 在实际流传输中禁止选中此节点。新请求被拒，原流有序结束，等待预占归零和新的空闲心跳。随后才暂停 BCM 派发和 SCM。
2. 本次试验在内存中生成一次性 Ed25519 签发身份，交给独立工具验证固定转码包。错误签名、缺少制品不得改变选择。删除原始模型样本与二进制后验证离线复用、回退和再次切换。
3. 第一次替换后，等待真实隧道、双向 TLS 与缩图成功，再由验收脚本主动拒绝该候选，复核回退后的服务摘要、旧任务和身份。第二次重复排空和替换，确认健康后提交。重新完成缩图、流、取消和转码，核对摘要与解码，再执行撤销和清理。

该试验针对独占的 TEST 服务。程序故障场景用控制端拒绝确认模拟。没有验证断电恢复、生产发布签名、远程自动分发或开机自启。仅换服务程序时保留选定的服务包，程序回退和服务包回退彼此独立。单节点云端隔离入口见[控制端验收](COMPUTE-CLOUD-TEST.md)。
