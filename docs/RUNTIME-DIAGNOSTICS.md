# 运行环境 V1

入口：Admin / 系统管理 / 运行环境。GET /api/system/runtime，管理员专用，no-store。共享 Zod 契约 runtimeSchema，接口不返回主机名、环境变量原文、凭据、绝对路径或数据库内容。

- 环境与版本按 [项目发布契约](JIANQU-RELEASE.md) 展示：实际后台版本、运行构建、部署业务环境及 Node 运行模式；另有 OS 平台/架构/版本、Node.js、稳定 appId。缺失构建标识明确显示未注入。
- 系统：os.cpus() 累积 tick 差分计算总体 CPU 忙碌率；os.totalmem / os.freemem 报告的 OS 总/空闲内存；statfs 数据库所在卷的总容量和非特权可用容量。OS 统计不承诺等于容器配额，Linux 空闲内存不等于 MemAvailable。
- 进程：process.cpuUsage 差分，以一个逻辑核 100% 为单位，可能超过 100%；RSS、V8 heap used/total、uptime、os.availableParallelism、process.constrainedMemory（0、无限制哨兵或非安全整数为未知/未提供）。
- 数据库：真实 SELECT 1、探测耗时、主文件和 WAL 字节数；不含 SHM 文件。缺失/采集失败返回 null，WAL 不存在为 0。数据库完全不可用时，依赖数据库的会话鉴权本身也可能失败；不绕开鉴权获取诊断。
- 按需采样，无后台计时器；每个 API 实例共享一个并发采样 Promise 和 1 秒缓存。首次 CPU 为 null；后续显示实际差分窗口。页面每 5 秒刷新，隐藏时停止周期刷新，卸载取消请求，内存保留最多 60 个读数，进程重启清除旧趋势。不写监控数据库。
- 不冒充宿主机监控系统，不建设告警、历史存储、容器 cgroup 完整统计或全链路追踪。
