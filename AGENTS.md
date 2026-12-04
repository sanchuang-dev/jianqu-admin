# 闺蜜机后台项目入口

继承 [sanchuang-dev 组织现行 AGENTS.md](https://github.com/sanchuang-dev/.github/blob/main/AGENTS.md)。业务总体设计见 [闺蜜机后台总体建设方案](docs/JIANQU-ARCHITECTURE.md)，具体实施依独立任务合同。Starter 工程约束继续有效。分支 feat/* -> dev（本地开发）-> test（Proto 线上原型）-> prod（宝塔生产）。发布边界见 [发布工程](docs/JIANQU-RELEASE.md)；未经授权不晋级、发布或真实资金操作。
# 工程宪法 · Web Stack Starter

适用范围：整个仓库，及从本基建生成的独立应用。以下为强制工程规则；不是实施进度报告。

## 1. 接手与管辖

- 开工前阅读本文件、[README](README.md)、[项目契约](docs/PROJECT.md)，确认目标分支、工作区、任务范围和实际代码。
- 按修改范围阅读 [Admin 基本法](apps/admin/AGENTS.md)、H5 (not included in this project)[API 基本法](apps/api/AGENTS.md)。跨端变更必须阅读所有受影响的基本法；共享包直属本法。
- 本法约束共同边界，地方基本法补充端内施工细则，不得降低本法要求。专项文档承载具体契约；历史实施记录不是现行规范。遇到冲突先核对实际实现，明确差异并修正规范，不自行选择便利的版本。
- 视觉工作读 [design.md](design.md)；接口、认证、错误和反馈工作读 [通信契约](docs/COMMUNICATION-CONTRACT.md)。按任务检索其他设计与验收记录，不要求通读历史档案。
- 按实际需求阅读 [API 文档建设指引](docs/API-DOCUMENTATION.md)、[审计指引](docs/AUDIT.md)、[H5 基础建设指引](docs/H5-FOUNDATION.md)、[维护与 CI 指引](docs/MAINTENANCE.md)、[部署指引](docs/DEPLOYMENT.md)。这些指引不构成未实现能力的交付承诺。
- 明确区分已实现、已验证和规划能力；不得把设计、Mock、CI 绿灯或构建成功冒充实际产品可用。

## 2. 技术与依赖纪律

- 以 .nvmrc、根 package.json、各包 package.json 和 pnpm-lock.yaml 为版本事实；Node 26、pnpm workspace、严格 TypeScript。只维护一个 lockfile，包声明直接依赖，不借助偶然提升的依赖。
- Admin 为 React/Vite/Ant Design/React Router/TanStack Query；H5 为 uni-app/Vue 3/TypeScript/Tailwind CSS 4；API 为 Hono/Drizzle/SQLite（libSQL）；共享契约为 Zod。
- 优先消费已有能力。新增依赖说明用途、现有能力为何不足、维护成本与兼容性；固定已验证版本。禁止引入第二套请求库、UI 框架、ORM 或测试体系来逃避现有约束。
- 大架构、公开发布、授权及许可变化须维护者批准。生成应用独立拥有源代码、数据和部署权，不依赖本仓库在线运行；不嵌入无关 Agent runtime。
- 不复制无授权的雇主/第三方源码、业务数据、密钥。当前继承资产的历史记录不等于对外再分发许可。

## 3. 物理目录和依赖方向

| 路径 | 唯一职责 |
| --- | --- |
| apps/admin | 管理后台 |
| apps/web（可选，本项目未启用） | 业务前台 |
| apps/api | 后端业务与数据库唯一所有者 |
| packages/contracts | 公共运行时 Schema、类型、错误语义 |
| packages/api-client | 公共业务 API 方法、传输边界、响应校验 |
| scripts | 仓库级工程、测试与维护入口 |
| docs | 专项契约、调研和可复核验收记录 |
| .github | CI/CD |
| deploy（按需） | 各应用按实际目标建设部署资产；遵循 [部署指引](docs/DEPLOYMENT.md) |

- H5 可在初始化时省略；dev-ports.json 中 web 是否存在与 apps/web 是否存在必须一致。未启用时不安装 H5 专属依赖、不预留端口、不信任其开发 Origin。Admin、API 及共享参考实现始终保留。
- 应用之间只经公开 API 通信，不互相 import 源码。前端依赖共享包，API 依赖 contracts，api-client 依赖 contracts；contracts 不依赖任何应用、数据库、UI 或传输实现。
- 跨包仅走 package.json exports；禁止应用运行时代码直接引用他包 src/dist 内部文件。仓库级验收脚本可按需装配明确的构建产物，不成为业务依赖。共享包不读取应用环境、UI 状态或业务数据库。
- 功能内聚，明确所属模块；可复用且与具体业务无关的能力才进入 shared。先实现真实功能，再提取重复；禁止无职责的 utils/common 杂物目录、空壳分层和猜测未来的 DSL。
- 目录及非组件文件使用 kebab-case（已有平台约定除外）；组件文件 PascalCase，变量/函数 camelCase，类型 PascalCase。遵循所在模块现有命名；禁止无意义批量改名。
- 单文件承担一组内聚职责。超过约 500 行主动检查分拆机会，接近 1000 行须说明仍需保留的理由或按功能拆分。不以行数强拆成熟组件，不为卫生改造无关行为。删除确已废弃的实现与引用，禁止长期保留两套真相源。

## 4. 跨端契约、配置与数据

- 接口先确定 contracts 中的 Schema 和错误码，再实现服务端与共享客户端；入口验证不可信数据，响应按契约投影和校验。不得维护平行 DTO、错误字典或复制前端业务 API。
- 业务 API 请求由 api-client 统一；应用适配平台传输。错误码、状态、字段错误、分页、取消、时限和反馈规则遵守通信契约。权限以服务端为准，不以隐藏按钮替代鉴权。
- 配置显式校验、失败即阻止启动；本地端口以 dev-ports.json 为准，默认 loopback、冲突失败，不擅自开放公网。生产必须显式配置；不提交真实 .env、Cookie、Token、数据库、构建产物或私密测试凭据；明确公开的开发 seed 示例与随机生成的测试身份不视为真实凭据。
- API JSON 字段 camelCase；稳定标识使用字符串，现有实体 UUID 不以展示名充当主键。时间点采用 Unix epoch 毫秒整数，展示时明确时区；日期型业务字段使用 YYYY-MM-DD 并定义边界与时区。不得混用秒/毫秒或猜测跨时区含义。
- 涉及金额时约定币种及最小货币单位整数或明确精度的十进制定点值，不使用二进制浮点数累计账款；分页、排序和过滤必须与服务端语义一致。新增跨端字段语义先修订契约。
- 用户可见文案集中复用既有语义，默认中文；禁止把原始内部异常、密码、请求体或敏感日志直接展示。未建立全局国际化基础设施，不预设假能力。

- 品牌单一真相源为根 brand.json；各端生成配置、资源、标题和主题投影由 pnpm brand:sync 同步，pnpm brand:check 检查漂移。展示名称与稳定 appId 分离，禁止以品牌名称构造会话、持久化键或技术标识。

## 5. 测试体系与数据治理

- 统一 TypeScript/Oxlint 静态检查、Vitest 单元/集成测试、Playwright 浏览器 E2E。Admin 组件用 Testing Library + Vitest/jsdom；H5 组件测试工具尚待验证，不假称已接入。具体位置及运行方式由地方基本法规定。
- 测试命名 *.test.ts / *.test.tsx（现有 *.test.mjs 文本检查可保留），按行为命名测试用例。单元覆盖输入、边界、错误；集成覆盖真实模块交互；浏览器覆盖可达路径与关键用户行为。不用源码字符串匹配或快照替代行为断言。
- Mock：仅受控测试或明确隔离的组件验收，模拟边界响应。Stub：隔离不可用平台或外部依赖。Fixture：确定性测试样例。Fake：仅测试的替代实现。Seed：显式初始化真实开发库的样例数据。五者必须可识别且用途明确。
- 测试专用资产邻近测试或置于对应 test/fixtures、test/mocks（按需创建）。运行时代码不得依赖测试目录；组件验收样例只在专用预览路由消费且显著标明不是真实业务。生产业务路径禁止静默切换假数据、伪造成功或绕过认证。
- 测试使用独立临时数据库、随机测试身份和可控时间/网络；不得读写开发或生产真实业务库，不依赖执行顺序，清理进程、临时文件与全局 Mock。外部调用默认隔离；联调需明确环境和副作用。
- 开发 seed 必须显式执行、幂等且保留用户修改。生产拒绝开发种子身份，首次管理员通过安全 bootstrap；不得通过测试开关关闭生产安全检查。

## 6. 验证与交付

| 变更 | 最低验证（按影响追加） |
| --- | --- |
| 文档 | 路径、命令、事实、引用、diff 一致性检查 |
| 纯样式 | 相关类型/lint、实际浏览器视觉与关键尺寸 |
| UI/状态逻辑 | 类型/lint、受影响组件测试与浏览器交互 |
| 契约/请求 | 共享测试、受影响应用类型检查、真实 HTTP 与错误/取消边界 |
| API/权限/迁移 | 真实 SQLite 集成测试，异常/未授权/持久化及关键浏览器路径 |
| 依赖/构建/交付 | 锁文件安装、全量 check、smoke；涉及用户链路再跑 test:browser |

- 根目录命令：pnpm run setup、dev、lint、typecheck、test、build、check、smoke、test:browser、db:migrate、db:seed、db:backup、db:restore、admin:bootstrap；以 package.json 实际定义为准。Windows 项目本地工具通过 scripts/pnpm-local.cmd 运行同名命令。
- smoke/test:browser 使用隔离数据库且需要配置端口可用；先确认监听进程归属，不杀其他工程进程、不污染开发数据。test:browser 需要 Playwright 浏览器；详见 README。
- 日常小步验证，避免低价值重复全量构建。完成跨层功能、准备集成/发布时执行受影响完整回归；不能执行的测试注明原因和风险，不标为通过。CI 是证据之一，不代替真实功能验收。
- 施工前确认任务与范围，保护他人未提交修改；小步提交、禁止未授权强推/重置、发布或合并主线。提交前审查 diff、检查意外文件；报告实际 SHA、执行结果、未验证项和遗留问题。
- 改变公共规则须同步本法/地方基本法和相关专项契约；历史验收只记当时证据，不追改成当前结果。
