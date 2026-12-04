# SQLite 数据备份与恢复

状态：Starter 已实现维护 CLI。业务运行时仍使用 Drizzle/libSQL；维护命令使用锁定 Node 版本自带的 node:sqlite Online Backup API，无额外第三方驱动依赖。没有定时调度、远程备份服务、后台恢复按钮或发布执行器。实际生产部署、跨平台及磁盘故障恢复需由应用验证。

## 1. 使用

先确认当前应用及环境。命令与 API 共用 loadConfig，开发默认使用项目根 .data/starter.sqlite；其他库通过绝对 DATABASE_PATH 指定。生产必须使用真实的 NODE_ENV=production、DATABASE_PATH、TRUSTED_ORIGINS 等配置，禁止指向开发库。不要临时切换环境标记来绕过安全检查。

```sh
pnpm db:backup
pnpm db:backup --output "/absolute/private/backups"
```

默认输出到数据库所在目录的 backups/，每次生成独立 backup-时间-随机后缀目录。--output 是备份父目录的绝对路径，不是数据库文件路径。Windows 可用项目本地工具 scripts\pnpm-local.cmd db:backup。

每份有效备份包含 database.sqlite 与 manifest.json。通过 SQLite Online Backup API 取得一致性快照，包含已提交但尚未 checkpoint 的 WAL 数据；不直接复制正在运行的主文件。完成后校验完整性、外键和已知迁移历史，转换为可独立打开的单文件快照，记录应用 ID、调用环境、构建 ID（若配置）、时间、文件大小、SHA256 和迁移数量。manifest 最后写入，未完成的目录不视为有效备份。命令不自动执行迁移，也不创建缺失的源库。

注意：清单描述创建备份时的应用/配置，并非数据库来源的密码学证明；SHA256 用于检验意外损坏，不是数字签名。只恢复可信来源的备份。备份包含全部数据库数据、账号哈希和会话等敏感信息，不能提交 Git、放进公网目录或交给未经授权的人。POSIX 使用限制性目录/文件权限；Windows 需自行确保目录 ACL，命令不提供加密或 ACL 管理。

## 2. 受控恢复

1. 确认目标环境、数据库绝对路径及备份时间；恢复会丢弃快照之后的业务变化。旧密码、角色、账号状态也可能回到快照时点，恢复后须核对权限。选择与备份迁移历史兼容的应用版本。
2. 停止全部 API 实例、开发 watcher、数据库写入 CLI、部署任务及外部 SQLite 工具。不要只停止一个 HTTP 监听端口。Docker 应停掉写入服务，使用挂载相同私有数据目录的维护进程。不要删除 WAL/SHM 文件来解除锁。
3. 用明确的目标确认执行：

```sh
pnpm db:restore --from "/absolute/private/backups/backup-..." --offline --confirm "/absolute/data/app.sqlite"
```

--from 指向完整备份目录；--confirm 必须与当前 DATABASE_PATH 一致；--offline 是操作者对已停止所有数据库使用者的明确确认。命令不代替进程管理，也不会自动停启服务。

恢复流程：取得启动/维护互斥门 → 在目标同一文件系统创建独立候选文件 → 验证清单、大小、SHA256、完整性、外键、迁移历史与应用/环境 → 撤销候选库中的全部会话 → 对现有数据库执行离线检查并保留已校验的 pre-restore 备份 → 再次检查离线状态 → 原子替换目标文件。原备份不修改。目标不存在时支持恢复，但父目录必须存在且不得有残留 sidecar。拒绝不兼容迁移、生产种子账号、错误环境、软/硬链接目标及无法安全打开的现有库。

设备身份库另有严格绑定：配置 DEVICE_API_ENV（TEST/PROD）与 DEVICE_DB_ID（部署 UUID）必须成对出现，使用独立绝对 DATABASE_PATH。首次仅在不存在的路径初始化绑定，不自动认领已有未绑定库；绑定不符或缺配置拒绝启动/备份/恢复。TEST 可使用隔离 test runtime 或生产安全 runtime，PROD 必须 production；绑定库拒绝开发 seed。恢复设备身份库时必须匹配实际持久绑定（不能仅改 manifest），拒绝未绑定旧快照；候选库在替换前原子撤销全部有效设备凭证和未消费码，保留摘要，受影响设备 revision 增加。恢复后设备必须重新配对。旧备份及 pre-restore 备份保持原样且不能直接作为运行库启动，必须经受控恢复流程处理。设备 API 仅在另外配置 DEVICE_PAIRING_KEY 后开放；本轮无公网部署。

已知迁移前缀允许恢复旧版本快照；迁移 SQL 哈希与时间戳必须匹配已提交的历史（允许 Git LF/CRLF 换行差异）。恢复本身不升级 Schema；正常启动会按现有迁移机制升级，生产升级前仍须在副本上演练。

恢复先在维护门内检查 .active-clients 下的运行客户端标记；应用连接打开时注册、关闭时删除自己的标记，在线备份仍允许。Linux/POSIX 同进程文件锁不能可靠证明其他连接已关闭，所以仅靠 journal_mode 切换不足以判定离线。崩溃遗留客户端标记必须由授权运维确认全部进程和外部工具已退出后清理，不按 PID 自动删除。离线检查仍将现有 SQLite 切至 DELETE journal 模式以附加检测外部锁；下次 API 打开恢复 WAL。启动、迁移和维护通过数据库旁的 .maintenance-lock 目录串行化。崩溃遗留的锁不得自动删除；先确认没有任何持有者和未完成恢复，检查原库、备份及候选文件，再由授权操作者清理。此门只约束采用 Starter 连接入口的进程，不阻止第三方 SQLite 工具；操作前真正停写是必要条件。文件替换不承诺跨文件系统或硬件掉电场景的持久性。

如果原库已损坏到无法安全备份/检查，工具拒绝覆盖。停止所有使用者后，由授权运维人员隔离保留原库与 WAL/SHM/journal 现场，再在不存在的目标路径恢复可信备份。不可自动清除现场或覆盖仍有合法新写入的数据。

## 3. 恢复后验收

- 查看实际输出的 recovery 路径（存在旧库时），保留该备份。
- 核对应用版本和恢复数据，再显式重启 API；确认 /healthz、迁移、关键记录和实际账户权限。
- 原快照会话全部撤销，用户必须重新登录；恢复前快照保留原数据库完整状态，也只能通过同一受控命令恢复。
- 建立实际应用的备份频率、留存、加密异地副本与恢复演练。默认备份位于同一磁盘，不能单独防护磁盘丢失；不自动清理历史备份。

部署要求参见 [部署指引](DEPLOYMENT.md)。CI 定向回归：使用根隔离测试 runner 运行 apps/api/test/db-maintenance.test.ts；测试库不使用真实开发或生产数据。容器镜像若包含构建后的 API，可在 API 工作目录使用 node dist/db-maintenance.js backup 或 restore 加同样参数，实际镜像路径、权限和挂载需要单独验收。
