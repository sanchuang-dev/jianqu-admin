# Compute V2 · 第一阶段联调协议 v1

上位合同 [CMP-00](https://github.com/sanchuang-dev/jianqu-admin/issues/83)。BCM 的私有计算入口和独立仓库 [compute-node](https://github.com/sanchuang-dev/compute-node) 在 Windows 回环运行。联调进程独立于正常 API 启动路径，不开放生产或管理路由。首轮只有一个调用身份、一个节点和一份隔离数据库。正式配对、设备认证、管理界面、跨机调度和服务包另见子卡。

## 固定操作

两跳各自校验不同的随机 Bearer 凭据。BCM 只访问本机 frps 的独占映射，frpc 只指向 Go 进程的回环端口。只在同一台试验机使用这套控制配置。

| BCM | 节点 | 结果 |
|---|---|---|
| GET /v1/probe | GET /internal/v1/probe | windows-v2、活动流数 |
| POST /v1/services/image.thumbnail.v1/invoke | POST /internal/v1/invoke | 640×480 PNG，最多 2 MiB，返回 160×120 PNG |
| POST /v1/services/sample.frames.v1/stream | POST /internal/v1/stream | 空请求，依次 start、8 个 data、end，序号 0 到 9，NDJSON |
| POST /v1/jobs | POST /internal/v1/jobs | 只接受 video.transcode.v1 与 h264-cpu。Idempotency-Key 为 UUID，202 返回 jobId |
| GET /v1/jobs/{jobId} | GET /internal/v1/jobs/{jobId}/{attempt} | 返回账本状态，成功时带字节数与 SHA-256 |
| POST /v1/jobs/{jobId}/cancel | POST /internal/v1/jobs/{jobId}/{attempt}/cancel | 禁止后续结果发布，运行中尝试发出取消 |

契约见 packages/contracts/src/compute.ts。400 输入无效，401 身份不符，404 未知任务，409 同键不同请求，413 超限，429 执行器满，502 或 503 通道故障。流一旦写出只能中止，不拼接其他任务。队列只投递 jobId 和 dispatchSeq，不能传入程序、路径、URL 或媒体。幂等范围为本试验库唯一调用方。所有媒体均为合成样本。

## 验证

在 Windows 使用项目脚本 scripts/pnpm-local.cmd 构建 @starter/contracts 和 @starter/api。启动步骤及真实回环证据随 CMP-08 记录。独立客户端采用同版本协议。生产启用前必须完成节点身份、撤权和跨进程恢复，不能把实验模式当成生产配置。

## Windows 实链复跑

首轮固定 Go 1.27.5、Node 26.13.1、pnpm 10.19.0、frp 0.72.1、nats-server 2.15.4、nats.js 3.5.0。FFmpeg 需要 lavfi、YUV4MPEG 和 libx264。试验使用 @ffmpeg-installer/win32-x64 4.1.0 提供的工具，仅处理随测试生成的内容。交付版需另选持续维护的构建。所有二进制和输出在仓库之外。

1. 取 [节点版本](https://github.com/sanchuang-dev/compute-node/commit/1c95f886eda917dbd53c5500120a7a10067cba70)。在 PowerShell 给 COMPUTE_LAB 设置独立目录的绝对路径，在该目录中按各自上游摘要校验并解压 frpc.exe、frps.exe、nats-server.exe。给 COMPUTE_FFMPEG 设置本机可执行文件的绝对路径。
2. 在独立节点仓运行下列命令，先验证 Go 再构建到工具目录。

```powershell
go vet ./...
go test -count=1 ./...
go build -o "$env:COMPUTE_LAB\compute-node.exe" ./cmd/compute-node
```

3. 在 BCM 项目根目录使用项目 Node 和工作区依赖，在同一个 PowerShell 会话执行下列命令。所有工具按文件名唯一匹配。

```powershell
.\scripts\pnpm-local.cmd --filter @starter/contracts build
.\scripts\pnpm-local.cmd --filter @starter/api build
node scripts/test.mjs apps/api/test/compute-entry.test.ts apps/api/test/compute-ledger.test.ts apps/api/test/compute-contract.test.ts
node scripts/compute-windows.mjs
```

4. 脚本在临时目录生成隔离数据库、JetStream 目录、输出及四组随机凭据。仅使用回环监听，进程关闭后自动清理，不能复用生产数据库。GET /v1/queue 只指示实验消费者是否就绪。停隧道必须返回 502 或 503，重启后缩略图重新可用。队列未就绪时同步可用、新任务返回 503。对已完成任务注入同代次通知，显式 NAK 后重启 BCM，验证重投只确认、不重复领取，执行号和产物摘要都不变。

## 首轮记录

2026-12-27 · Windows amd64。以下是一次运行的观测值。序列事件每隔约 100 ms 主动生成，首帧时间不能作为实际推理延迟。本轮仅在已有任务成功后重启 BCM。处理中强杀节点、双机故障切换、真实 WAN、双向音频和生产 TLS 身份不在本轮验证范围。逻辑取消先阻止结果发布，当收到 202 与 stopConfirmed=false 时不能据此认定进程已停。

```jsonl
{"nodeVersion":"v26.13.1","host":"127.0.0.1","node":60364,"control":60365,"mapped":60366,"nats":60367,"bcm":60368}
{"check":"start","mode":"restored","node":"v26.13.1","address":"127.0.0.1:60368"}
{"check":"sync","input":"640x480","output":"160x120","bytes":876,"sha256":"c9800d48537e97d738623dedb9de3210d791dd3de0ffa6a221ab6e29f2b5f7c8","ms":42}
{"check":"passed","mode":"restored"}
{"check":"no-queue","sync":200,"jobs":503}
{"check":"start","mode":"all","node":"v26.13.1","address":"127.0.0.1:60368"}
{"check":"probe","nodeId":"windows-v2","activeStreams":0}
{"check":"sync","input":"640x480","output":"160x120","bytes":876,"sha256":"c9800d48537e97d738623dedb9de3210d791dd3de0ffa6a221ab6e29f2b5f7c8","ms":9}
{"check":"stream","seq":[0,1,2,3,4,5,6,7,8,9],"firstDataMs":105,"endMs":908}
{"check":"cancel","seq":[0,1],"cancelMs":113,"idleMs":6,"activeStreams":0}
{"check":"accepted","jobId":"434dee48-ea59-47df-87a7-93c237f100ba","state":"queued","deduplicated":true}
{"check":"async","jobId":"434dee48-ea59-47df-87a7-93c237f100ba","states":["queued","running","succeeded"],"attempt":1,"bytes":48177,"sha256":"61e61c99643d5c75be8e93846808e04469dd3207e5bd379fd33b1f19600080be","decoded":true,"ms":1014}
{"check":"passed","mode":"all"}
{"check":"start","mode":"offline","node":"v26.13.1","address":"127.0.0.1:60368"}
{"check":"probe-unavailable","status":502}
{"check":"sync-unavailable","status":502}
{"check":"passed","mode":"offline"}
{"check":"start","mode":"restored","node":"v26.13.1","address":"127.0.0.1:60368"}
{"check":"sync","input":"640x480","output":"160x120","bytes":876,"sha256":"c9800d48537e97d738623dedb9de3210d791dd3de0ffa6a221ab6e29f2b5f7c8","ms":39}
{"check":"passed","mode":"restored"}
{"event":"compute.claim","jobId":"434dee48-ea59-47df-87a7-93c237f100ba","attempt":1,"streamSeq":1}
{"event":"compute.finished","jobId":"434dee48-ea59-47df-87a7-93c237f100ba","attempt":1,"ack":true}
{"check":"nak","jobId":"434dee48-ea59-47df-87a7-93c237f100ba","stream":"COMPUTE_LAB","seq":2}
{"event":"compute.duplicate","jobId":"434dee48-ea59-47df-87a7-93c237f100ba","redelivered":true,"ack":true}
{"check":"restart","jobId":"434dee48-ea59-47df-87a7-93c237f100ba","attempt":1,"sha256":"61e61c99643d5c75be8e93846808e04469dd3207e5bd379fd33b1f19600080be","reclaimed":false}
```
