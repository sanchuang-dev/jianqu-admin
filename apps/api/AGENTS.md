# API 地方基本法

范围：apps/api。先遵守 [工程宪法](../../AGENTS.md)，接口与错误行为遵守 [通信契约](../../docs/COMMUNICATION-CONTRACT.md)。历史能力及启动验收见 [FOUNDATION-02](../../docs/FOUNDATION-02.md)，以实际代码和当前契约为准。

## 1. 物理目录和模块边界

| 路径 | 职责 |
| --- | --- |
| src/index.ts | HTTP 进程入口、启动与退出 |
| src/app.ts | Hono 应用组装、全局中间件、路由注册 |
| src/config.ts | 环境变量解析与校验 |
| src/http.ts | 公共 HTTP 响应、错误及输入读取 |
| src/db/ | Drizzle Schema、连接、迁移与数据库级保护 |
| src/auth/ | 身份、会话、安全与管理员初始化 |
| src/<domain>/ | 领域路由与业务逻辑（当前 records 为示例） |
| db/migrations/ | 已提交的 SQL 迁移及 Drizzle journal |
| src/cli.ts / scripts/ | 显式迁移、初始化、开发 seed |
| test/ | 服务端测试，按实际需求建立 fixtures |

- API 是模块化单体、数据库唯一所有者。路由负责 HTTP 边界、输入校验及调用业务逻辑；简单 CRUD 可直接实现，复杂规则提取到领域 service.ts，重复数据访问才提取 repository.ts。禁止为每个 CRUD 强造 controller/service/repository 空层。
- 领域逻辑不依赖 HTTP Context 或 UI。跨领域调用通过明确导出能力，不互相穿透私有实现；禁止循环依赖和万能 service。共享的 auth/db/http 不能反向依赖业务模块。
- 模块名及普通文件 kebab-case，NodeNext 相对导入沿用 .js 后缀；区分类型导入与运行时导入。API 对外 DTO 从 contracts 消费，不直接导出 Drizzle 行类型作为客户端契约。

## 2. 路由与通信

- createApp 保持可独立装配、可注入真实 DB/config，无监听端口或外部副作用；index.ts 负责进程生命周期。
- 按领域注册 Hono 路由，资源路径与方法语义一致。代理侧统一 /api 前缀，Hono 内部路由不重复加 /api。新增接口同步共享 Schema 与 API 客户端；禁止前端拼接未声明接口。
- 输入 path/query/body 均不可信。使用 Zod safeParse/parse 及 http.ts 的 jsonInput/invalidInput，校验长度、类型、未知字段及业务边界。新增路由应遵守现有请求体限制，确需大载荷另设明确策略。
- 统一使用 fail(c, code, fields?)，HTTP 状态和安全文案由 contracts/errors.ts 产生；不得绕过注册表手写错误码。验证响应 DTO，只返回业务允许字段，不泄露哈希、会话令牌或内部数据。
- 读取分页使用 listQuerySchema 与实际过滤后的 total；稳定排序需有唯一键兜底，限制 pageSize。服务端未实现的搜索/排序不能由前端伪装。创建/更新返回契约规定的真实资源，成功无内容用 204。
- OpenAPI 生成仍待选型验证；后续从共享契约派生，不能形成第二套维护中的接口定义。按 [API 文档建设指引](../../docs/API-DOCUMENTATION.md) 实施。

## 3. 持久化与配置

- 当前 Drizzle ORM + @libsql/client 本地 SQLite。业务只通过 src/db/client.ts 的连接与 Schema 管理数据库，保持 foreign_keys、WAL、迁移及清理策略。仅独立备份恢复工具允许 Node 自带 node:sqlite Online Backup API；不替代现行运行时驱动，遵守 [数据库维护](../../docs/DATABASE-MAINTENANCE.md)。
- 数据表、列、索引命名 snake_case，TypeScript 映射 camelCase。重要业务字段明确空值/默认值/唯一约束/外键；按实际查询和关系设置索引，不随意使用 JSON blob 替代关系约束。
- 结构变化必须新增版本化 SQL 迁移并更新 journal；禁止修改已交付迁移、应用启动时 drop/recreate 或手工修改生产库来适配代码。保持 schema 与 migration 一致；验证空库和既有数据升级、重复执行及约束。破坏性变更须说明数据迁移、备份与恢复，经维护者审批。
- 多步业务不变量在事务内维护；数据库唯一性/条件更新防止并发竞态，不只依赖 UI 防重复。外部副作用不塞进不可控长事务，按实际业务定义幂等边界。
- 所有环境读取集中在 config.ts 或明确的启动/CLI 边界。生产要求绝对 DATABASE_PATH、明确 HTTPS TRUSTED_ORIGINS，开发 loopback；拒绝不安全配置。不得静默切换内存数据库来掩盖连接失败。
- 记录时间按宪法的毫秒整数契约，使用明确业务时区；金额模块按币种、精度规则设计，不使用 SQLite REAL 表示精确账款。

## 4. 身份、安全与运行证据

- 复用现有 cookie session、服务端角色检查、密码 scrypt 哈希、会话 token 哈希、Origin/CSRF、持久化登录限流。禁止明文存储/日志、默认生产密码、生产绕过鉴权或放宽 Origin 以解决联调。
- 登录凭据错误与会话失效区分；受保护资源每次检查会话及访问权限，写请求额外校验角色、Origin/CSRF 和资源归属（涉及归属时）。登出撤销服务端会话。权限模型变化先补契约和越权测试。
- 请求 ID 由应用全局中间件产生并回传；日志记录安全事件与关联编号，不记录原始密码、Token、Cookie、完整请求体或内部异常给用户。健康检查真实探测数据库，失败返回失败状态；优雅退出关闭监听和数据库连接。
- 已接入的账户、个人中心和示例记录写操作遵循 [审计契约](../../docs/AUDIT.md)。单行写操作与成功审计原子提交，失败审计单独写入；不记录凭证或原始业务正文。未经授权不得绕过此边界。当前不包含完整登录安全事件采集。
- seed 只允许显式开发命令、受限路径、保留现有账号/数据。生产拒绝开发种子身份；生产首个管理员经现有 bootstrap 安全初始化。不得将 seed 数据库复制到生产。

## 5. 测试框架与 Mock

- Vitest Node 环境；test/*.test.ts。API 集成测试优先 createApp + app.request + 真实 SQLite 文件库；纯函数可直接单测。共享客户端测试在 packages/api-client/test/。
- 根 pnpm test 执行服务端、共享客户端和 Admin 测试；定向运行先 pnpm --filter @starter/contracts build，再 node scripts/test.mjs apps/api/test/foundation.test.ts（Windows 使用项目本地 Node 或通过根 runner）。该脚本提供 STARTER_TEST_DIR、子进程退出后清理 libSQL 文件；不得用普通 vitest 命令绕过隔离机制。
- 每个测试独立库/临时目录、随机测试身份、明确准备与清理。确定性 fixture 可复用；不能依赖开发 seed 或顺序，不修改实际预览/生产数据。内存 SQLite 可验证局部逻辑，但迁移、重启及持久化必须使用真实文件库。
- Mock/Stub 仅隔离外部网络、时间、随机输入等边界；核心业务、权限、迁移不以假的数据库或假 auth 替代验收。对关键路径至少验证成功、无会话、越权、错误输入、无效 Origin/CSRF（写）、持久化及契约状态/错误码。
- 修改登录/会话/权限/DB 结构时追加针对性安全和并发/升级测试；关键用户流程用真实 HTTP + Playwright 验证。按根命令 pnpm --filter @starter/api build、pnpm smoke、pnpm test:browser 执行适当回归，先确保端口安全可用且构建依赖就绪。
- 本地备份恢复 CLI 已实现并通过隔离 Windows 测试；容器/Linux/macOS 实际部署、生产恢复和 PostgreSQL 仍待专项验证，不得仅凭本地 SQLite 或构建成功宣称生产就绪。
