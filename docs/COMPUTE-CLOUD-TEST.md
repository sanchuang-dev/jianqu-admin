# BCM Compute 单节点隔离验收

常驻部署改用 [Proto TEST 常驻节点](COMPUTE-RESIDENT.md)。以下临时试验只在常驻入口关闭时使用。

关联 [CMP-07](https://github.com/sanchuang-dev/jianqu-admin/issues/88) 和 [CMP-13](https://github.com/sanchuang-dev/jianqu-admin/issues/91)。用一台受管 Windows 工作机验证私有控制端、frp 映射和三种任务。控制端可在独立 Linux 测试机运行，也可在 Windows 同机回环或 Mac 私网演练。控制端不运行计算节点，不需要 FFmpeg。

这是一轮临时试验。它使用独立的 SQLite、一次性 CA、测试身份、NATS 文件流和一个回环映射。进程退出即清理，重跑需重新配对。常设 Proto TEST 仍按 [发布契约](JIANQU-RELEASE.md) 使用生产运行模式。常设 API 不挂载试验服务。只在获授权的 Proto 验收窗口使用下述临时入口，其他环境沿用私网流程。

## Proto 到 Windows

1. 按发布契约晋级到 TEST，等发布完成。使用有 BCM 仓库管理权限的 GitHub CLI，登录状态留在 Windows 操作员会话。工作机使用独立节点仓库的 Windows 服务，预先设置 COMPUTE_SERVICE_EXE、COMPUTE_FFMPEG、COMPUTE_FRPC 三个绝对路径和 COMPUTE_FRPC_SHA256。核验 Windows amd64 frpc 0.72.1 的程序摘要为 `2963409D1B4CDC60B00B36993FAE695B2DE2C5BEBEAFEC6FDAFC7B2C57094583`。使用有权限操作 SCM 的 PowerShell，在节点仓库根目录运行 `node scripts/proto-trial.mjs`。
2. 操作员脚本在内存生成一次性随机口令，只向 test 分支的 compute-proto.yml 提交 SHA-256 摘要。工作流核对已合并晋级、当前分支、网站版本、主机公钥和运行进程，使用固定 SHA-256 的 Linux frps 0.72.1 与 NATS 2.15.4。临时 systemd 服务采用动态用户、独立临时目录，限制为 384 MiB 和 510 秒。工作流与 test 发布串行。试验不会写正式数据目录、持久化系统服务或更改防火墙。
3. 工作机通过 HTTPS 领取一次接入码及 RPC CA。边缘使用实际来源地址限制控制请求和 WebSocket 升级，工作机与 LocalService 须从同一稳定出口连接。上传工作机独立读取的证书指纹后，控制器核对登记并批准节点。Caddy 终止外层 WSS，frps 的登录及唯一映射继续由短时许可插件核准。实际任务始终执行双向 TLS，BCM 固定已批准证书。无通用指令和任意转发入口。
4. 云端须满足下方六项 PASS 和工作流的恢复检查，Windows 须同时报告 passed 与 PASS cleanup。仅当临时标志存在时，设备域才接收本轮请求。结束后配对与 WebSocket 路径恢复 404。若工作机进程意外被终止，请用输出的试验 ID 执行 `scripts/service-trial.ps1 -Action Cleanup -Id <id>`，确认试验目录和 BCMComputeTest 已移除。重新运行必须用新的口令和身份。

## 准备

控制端使用 Node 26.13.1、仓库锁定的 pnpm、frps 0.72.1、NATS Server 2.15.4 和 OpenSSL。使用本机平台的受信二进制。在独立环境安装锁定依赖，运行 `pnpm --filter @starter/api... build`。工作机按[受管联调](COMPUTE-WINDOWS-TEST.md)准备 Windows 服务、frpc 和 FFmpeg。不要启动另一套联调脚本。

| 控制端进程变量 | 取值 |
| --- | --- |
| NODE_ENV | test |
| COMPUTE_FRPS、COMPUTE_NATS、COMPUTE_OPENSSL | 三个受信程序各自的绝对路径 |
| COMPUTE_HANDOFF | 受限父目录下尚不存在的专用绝对目录。Windows 须预先限制父目录 ACL |
| COMPUTE_LAN_HOST、COMPUTE_LAN_WINDOWS | 默认均不设置。私网模式同时指定本机网卡和工作机的两个不同 RFC1918 IPv4 |
| COMPUTE_CONTROL_PORT、COMPUTE_FRPS_PORT | 默认均不设置，动态分配。需要预定端口时同时设置两个不同空闲端口，范围 1024 至 65535 |

默认仅监听回环。跨机时可使用已有授权的、两端端口一致且只对工作机开放的私有转发。转发只需 HTTPS 控制端和 frps 的两个端口，脚本不建立转发。直接使用私网时，先确认两台机器私网互通，入口规则只允许指定工作机访问这两个端口，云端没有公网映射。仅凭网卡有私网地址无法判断公网是否隔离。控制端和 frp 授权插件核对来源，NATS、管理路由、RPC、插件回调及节点映射仍仅监听回环。

## 运行与判定

1. 在 BCM 仓库根目录执行 `node scripts/compute-cloud.mjs`。等到 JSON 行中的 `WAIT Windows approval`。该行只报告传输模式和两个端口。
2. 经已有可信通道将交接目录的 join.json 交给 Windows 试验管理员，勿打印内容。核对 control 主机与预期地址一致，固定端口模式同时核对端口。将 ca 存入受限临时文件，COMPUTE_CA 指向此文件。COMPUTE_CONTROL、COMPUTE_CODE 分别取自 control、code。同机或已有回环转发时不设置 COMPUTE_TEST_PEER。直接私网模式将该变量设为已核对的控制端私网地址。
3. 按[节点服务说明](https://github.com/sanchuang-dev/compute-node/blob/feat/windows-v2/cmd/compute-service/README.md)设置余下变量，用唯一试验 ID 执行 Start，随后清除工作机上的交接副本和环境中的一次性码。控制端等待注册最多 240 秒，注册后删除本端 join.json。
4. 从该 ID 对应的 state 目录独立核实 fingerprint256.txt。把核实后的指纹原文经可信通道以 UTF-8 写入交接目录的 windows.sha256，先写临时文件再原子改名。控制端最多等待 180 秒，不一致会中止。工作机按服务说明执行 ForgetCode。
5. 成功须同时满足进程退出码 0，以及 JSON 中依次出现 PASS ready、sync、stream、async、revoked 和 cleanup。脚本核对节点身份、640×480 转 160×120 PNG、10 帧 NDJSON 与首数据时间、JetStream 作业首次执行的归属和结果元数据，最后验证撤销后队列与新流不可用。此试验不下载或解码远端视频，完整产物核验见 Windows 受管联调。
6. 无论结果如何，使用同一 ID 执行工作机 Cleanup，清除临时 CA，并检查试验服务与目录均已移除。控制端在正常完成、等待超时或捕获退出信号后关闭本轮临时进程并移除试验目录。单独出现 PASS cleanup 仅表示清理结束。回环及本地私网演练须与实际云主机验证分开记录。
