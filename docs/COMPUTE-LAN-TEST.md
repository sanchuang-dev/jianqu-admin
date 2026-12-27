# BCM Compute 双机试验

关联 [CMP-12](https://github.com/sanchuang-dev/jianqu-admin/issues/90) 和 [CMP-09](https://github.com/sanchuang-dev/compute-node/issues/3)。仅测试固定的缩图、逐帧流与 CPU 转码。普通 BCM 启动不开放这些测试监听。

## 连接与调度

Mac mini 上的临时 BCM、frps 和第二个前台节点共用一台机器。Windows 工作机以 LocalService 启动受管节点。只把 HTTPS 控制端和 frps 绑定到指定的私网 IPv4。控制端和 frp 授权插件检查来源。管理端、插件回调、任务 RPC、映射端口与 NATS 都留在回环。控制端使用单次生成的测试 CA，节点校验其签发的回环服务身份，私网连接地址单独限定。这个方案不提供正式域名或生产证书管理。

每台节点每秒报告启动标识、逻辑 CPU 数、可用内存、可用磁盘和正在执行的工作。连续两次通过真实探测后才参与调度。BCM 在同一进程内按模式预占，节点再次检查预算。每台最多并行两项，同类最多一项，后台转码留一个实时位置。流绑定原连接直到结束。没有可用节点时返回 503，容量不足时拒绝新请求。失联后的不确定占用等待节点报告核实。

数据库租约 30 秒，节点租约 24 秒，每 10 秒续租。JetStream 消费者退出时停止本轮续租。重连只查询原节点、代次与执行号，仍持有有效租约才能提交结果。只有隔离输出的转码可由账本在租约到期后另开一次执行。

## 复现

1. 准备两台经授权的同网段机器。使用 [Windows 试验](COMPUTE-WINDOWS-TEST.md) 所列的版本及节点仓，Mac 选用对应的 darwin-arm64 构建和支持 libx264 的 FFmpeg。Mac 在节点仓执行 `go build -o /绝对路径/managed-node ./cmd/managed-node`，在 BCM 仓安装锁定依赖，执行 `pnpm --filter @starter/api... build`。
2. Mac 设置 NODE_ENV=test、COMPUTE_LAN_HOST 为本机私网 IPv4、COMPUTE_LAN_WINDOWS 为 Windows 私网 IPv4、COMPUTE_HANDOFF 为尚不存在的专用绝对目录。COMPUTE_AGENT、COMPUTE_FRPS、COMPUTE_FRPC、COMPUTE_NATS、COMPUTE_FFMPEG、COMPUTE_OPENSSL 分别指向对应的本机程序。执行 `node scripts/compute-lan.mjs`。脚本自动配对 Mac，出现 WAIT Windows approval 时开始接入工作机。
3. 通过已有的受保护通道将临时目录内的 join.json 交给工作机，禁止在日志、终端输出或代码库中保留接入码。核对 control 的主机与预先指定的 Mac 地址一致。将 ca 存入受限临时文件，COMPUTE_CA 指向该文件，COMPUTE_CONTROL 和 COMPUTE_CODE 取自 control 和 code。COMPUTE_TEST_PEER 填入核对过的 Mac 私网地址。COMPUTE_LISTEN 使用空闲的回环端口。按[服务说明](https://github.com/sanchuang-dev/compute-node/blob/feat/windows-v2/cmd/compute-service/README.md) 设置其余变量并启动一次独立试验。Windows amd64 的 frpc 0.72.1 SHA-256 为 `2963409d1b4cdc60b00b36993fae695b2de2c5bebeafec6fdafc7b2c57094583`。
4. 清除工作机的接入码及交接文件。通过可信渠道从工作机的专属 state 目录取回 fingerprint256.txt，按原文写入 Mac 交接目录的 windows.sha256。BCM 比对注册指纹通过后才审批。配对完成后运行 ForgetCode。等待混合负载、断隧道、控制端重建和撤销验证完成。无论成功或失败都用同一试验 ID 执行 Cleanup，清除临时 CA，确认服务和目录已删除。Mac 脚本自动清理试验目录和交接目录。

## 2026-12-27 实测

使用 Node 26.13.1、Go 1.27.5、frp 0.72.1 和 NATS Server 2.15.4。以下为第二轮数据。混合负载历时 5.14 秒。成功请求时延从获准的那次请求开始计时，不含先前被拒后的重试等待。转码时延包含队列与轮询。样本量小，仅用来复核本次调度。

| 测项 | 次数 | P50 毫秒 | P95 毫秒 |
| --- | ---: | ---: | ---: |
| 同步缩图 | 30 | 20.6 | 30.2 |
| 流首帧 | 9 | 113.4 | 122.8 |
| 流结束 | 9 | 925.8 | 936.0 |
| 异步转码 | 4 | 784.1 | 941.7 |
| 管理查询 | 25 | 3.4 | 5.5 |

Mac 处理 15 次缩图、5 条流、3 次转码，Windows 处理 15 次缩图、4 条流、1 次转码。每台峰值 2，总峰值 4。11 次同步和 19 次流请求收到 429，测试客户端重试后全部完成。管理查询最多观察到 4 项排队。GPU 和大规模积压尚未实测。

关闭真实 frps 后原流中断，没有拼接结束帧或切换节点。827 毫秒后观察到两映射均不可用，重启 frps 后 3308 毫秒两机就绪。暂停 Mac 后向 Windows 提交额外转码，在执行中关闭并重建 BCM 的服务、消息消费者和数据库连接。试验进程、数据库文件、会话密钥与 JetStream 保持不变。Windows 2067 毫秒后重新认证，随后 610 毫秒内查到原执行号 1 成功。重投被确认，撤销 Windows 后 Mac 独立完成新流。

本轮未模拟 BCM 进程被强杀、操作系统重启或云端部署。节点执行日志每个状态目录限 64 条，自动回收与正式分发仍待实现。
