# BCM Compute 单节点隔离验收

关联 [CMP-07](https://github.com/sanchuang-dev/jianqu-admin/issues/88) 和 [CMP-13](https://github.com/sanchuang-dev/jianqu-admin/issues/91)。用一台受管 Windows 工作机验证私有控制端、frp 映射和三种任务。控制端可在独立 Linux 测试机运行，也可在 Windows 同机回环或 Mac 私网演练。控制端不运行计算节点，不需要 FFmpeg。

这是一轮临时试验。它使用独立的 SQLite、一次性 CA、测试身份、NATS 文件流和一个回环映射。进程退出即清理，重跑需重新配对。常设 Proto TEST 仍按 [发布契约](JIANQU-RELEASE.md) 使用生产运行模式。不要给常设 API 配置测试模式或把试验挂到现有站点。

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
