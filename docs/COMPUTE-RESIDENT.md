# BCM Compute · Proto TEST 常驻节点

对应 #83、#88、#91、#92。管理入口在 BCM 的「系统管理 → 计算资源」。保持独立节点仓库，BCM 不依赖桌面客户端、穿云进程或语音模块。生产、普通开发环境及未开通常驻的 TEST 默认关闭。第四阶段的临时试验与常驻互斥。

## 启用和停止

1. 沿现有发布流程从 dev 晋级 test，核对站点和进程版本。只有 TEST 仓库管理员能从 test 调度 compute-resident.yml，操作与发布共用锁。不会在 push 时安装新服务。
2. 首台 Windows 节点按独立仓库 cmd/compute-service/README.md 准备三个二进制和固定的 frpc 摘要。管理员 PowerShell 调用 `./scripts/connect-proto.ps1 -NodeName $env:COMPUTERNAME`。脚本借助已登录的 gh 申请首台预约、核对本地指纹并批准，网络中断后在原用户会话重试。GitHub 只收到一次性码摘要。后续接入通过 BCM 管理员页面签发和核对，十分钟内完成。撤销后不可沿用旧身份。
3. 云端仅在首次 provision 部署受限的 frps 和 JetStream 并重启 TEST API。BCM 单进程共享 SQLite 与连接门。改动只涉及独立的计算模块、计算数据表、TEST 网关和单独的 systemd 配置。正常发布保留绑定。客户端身份由 LocalService 的 DPAPI 和目录 ACL 保护。停止或暂停节点前先确认没有活动任务。
4. 停用常驻可从 test 发起 disable，关闭标志、撤销 API 附加配置、重启 API 并停用独立服务，保留 SQLite、队列和配对材料。Windows 管理员可用 `scripts/service-resident.ps1 -Action Stop` 临时停止，或用 Uninstall 移除服务，默认保留身份。不要在未撤销和未确认销毁范围时清理身份。回退到不含常驻模块的发布包前先执行 disable。重新启用已绑定的环境需保留原凭据和数据库，不要重新签发同名身份。

## 通信与存储

- 唯一外部入口为设备域 HTTPS 443。公开 CA 只用于校验 BCM 到工作机的 mTLS 客户端。控制请求使用 enroll、claim、sync、grant，常驻 sync/grant 必须附已登记的 fingerprint。首台预约和批准只在本机私有 Unix socket 上处理。管理员域的 /api/compute 沿用会话、角色和 CSRF 校验。
- WSS 入口仅在成功 grant 后为实际源地址打开 15 秒。frps 插件逐次审查登录、一次性许可、代理名与端口，BCM 还会核对证书指纹和两次端到端探针。全部内部服务仅限 127.0.0.1，控制 18130、frps 18131、插件 18132、NATS 18133、固定任务 RPC 18134、节点映射 18140–18155。映射数量不代表已验收节点数量。
- 仅支持固定 PNG 缩略图、NDJSON 样例帧和 H.264 样例转码。队列不可用时拒绝新的异步任务，同步与流式仍可用。BCM 持有任务状态、字节数和 SHA-256。Windows 只在匹配终态并收到确认后回收样例文件。每个历史任务保留 UUID 键、4 字节最大执行代次和索引开销，去重索引和 BCM 任务记录都会随历史量增长。该回收协议不能用于需要交付原文件的任务。
- 迁移 0026 在发布备份与预演后保留历史节点记录，端口唯一约束仅覆盖未撤销节点。active 标志和密钥位于 /srv/bcm/compute，JetStream 状态由 systemd 管理。RPC CA 私钥只保存在宿主，客户端证书有效期 90 天，剩余 30 天内自动续签。工作机在剩余 15 天内空闲时用同一私钥签名续签。私钥更换或已过期身份需要重新登记。
- 计算服务启动失败时检查 BCM 日志中的 compute.start_failed、服务状态和证书有效期。切勿将私钥、frp 和 NATS 配置中的凭据、数据库或服务目录上传至工单。备份与恢复需同时核对部署身份、凭据和队列状态，禁止跨环境恢复。

## 受限验收

操作员运行 `gh workflow run compute-resident.yml --repo sanchuang-dev/jianqu-admin --ref test -f operation=status`。可用操作如下。

| 操作 | 范围 |
| --- | --- |
| status | 读取服务、最近一轮观察统计和节点就绪状态 |
| check | 各执行一次同步、流式和异步任务 |
| stress | 串行执行 65 个异步样例并核对结果 |
| reconnect | 依次重启 frps、暂停并恢复 NATS、重启 TEST API，检查各阶段可用性。只在空闲验收窗口执行 |
| observe | 开始有时限的 24 小时观察，每 15 分钟执行一次三模式检查，含首尾共 97 个采样点。检查结果保存在 /var/lib/bcm-compute-observe/results.log，观察进程在主机重启后不会自动续跑 |

工作机用 `scripts/service-verify.ps1` 检查服务、日志和证书。加 -ExerciseControls 仅在空闲时测试服务暂停、继续、停止和恢复。开机启动需要另做整机重启验收。单次健康检查、自动启动配置或定时采样均不能替代连续可用性证明。

### 工作机推理（#103、#104）

已启用常驻服务的 Proto TEST 复用节点证书、容量与取消链路。探针返回 X-Compute-Inference v1 才可分配 inference/chat（stream）与 inference/speech（sync）。队列、样例观察和 PROD 不变。推理请求限 13 秒，整轮限 14 秒。工作机本地服务要分别保持在线。

管理员可在 test 调度 compute-resident.yml 的 inference 操作。独立的本机操作员 socket 仅执行固定中文问好，使用实际生成及合成链路，只返回计数和耗时。不得传入业务内容。结果不代表设备身份、租约或真实播放验证。

### Mini 限定节点转写（#122）

仅专用 Proto TEST 实例可按许可指定一个已配对的常驻节点。最近一次有效探针须同时返回 `X-Compute-Inference: v1` 和 `X-Compute-Transcription: v1`，节点须支持同步和流式执行。每次识别、对话和合成均重新检查指定节点并申请对应容量。缺少能力、离线或正在排空时拒绝，容量已满时返回繁忙。三项均不切换到其他节点或供应商。普通推理入口不提供转写。

BCM 通过既有 mTLS 通道调用 `POST /internal/v1/inference/transcribe`，占用一个同步槽。请求为 `application/octet-stream`，`X-Sample-Rate: 16000`，仅接受未经压缩的 16 kHz 单声道小端 PCM16，长度为 2 至 512000 的偶数字节数。工作机使用本机推理凭据向受信任的 `https://127.0.0.1:19330/transcribe` 转发相同格式。总时限 8 秒，调用方断开或租约到期时提前取消，不重试，不跟随重定向。成功响应为 `200 application/json`，未经压缩，最多 4096 字节，仅含符合转写契约的 `text` 字段。取消或响应中断后，下一次认证心跳确认空闲才可复用该槽。不记录音频、正文或密钥。
