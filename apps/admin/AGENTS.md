# Admin 地方基本法

范围：apps/admin。先遵守 [工程宪法](../../AGENTS.md)。视觉与交互以 [design.md](../../design.md) 为准；通信和反馈以 [通信契约](../../docs/COMMUNICATION-CONTRACT.md) 为准。迁移背景见 [ADMIN-INHERITANCE](../../docs/ADMIN-INHERITANCE.md)，仅作历史证据。

## 1. 物理目录

| 路径（相对本应用） | 职责 |
| --- | --- |
| src/main.tsx | 启动及全局 Provider 装配 |
| src/app/ | 应用装配、身份边界、主题、品牌、QueryClient |
| src/app/shell/ | AppShell、导航、工作页签与壳层样式 |
| src/pages/ | 顶层页面、跨模块页面装配 |
| src/features/<feature>/ | 功能专属页面、API 绑定、表单和业务交互 |
| src/components/ | 应用级可复用页面结构（如 PageHeader、PageInfoHelp） |
| src/shared/ | 通用请求适配、反馈、组件与纯工具 |
| src/test/ | 测试运行环境与跨组件测试辅助 |
| vite.config.ts / vitest.config.ts | 构建、代理和组件测试配置 |

- pages 与 features 不重复建设同一功能；功能内可组合小组件，复用前先确认抽象价值。通用 shared 不依赖 app、pages、features；特定导航/认证状态属于 app。
- 按功能组织文件，React 组件与页面使用 PascalCase.tsx，Hooks 使用 use 前缀，样式邻近所属组件。只通过公开 API/模块入口消费跨模块能力，避免循环依赖。

## 2. UI 和页面

- 优先原生 Ant Design，主题以 src/app/theme.ts 为准，单一主色消费根 brand.json 的生成配置；其他颜色由 AntD 派生。禁止另建平行基础组件、颜色体系、弹窗服务或自行重写 AntD 交互。
- 保留 AppShell 的分组菜单、搜索、响应式 Drawer、页签和工作区结构；URL 是导航真相源，页签只是投影，退出/切换身份清理。
- 标准业务页面使用 PageHeader，解释性信息通过 PageInfoHelp 收拢，错误、警告与可执行反馈必须可见；不把页面套成多层 Card。遵循 design.md，不以审美调整名义破坏成熟交互。
- 列表优先复用 src/shared/components/DataPanel.tsx，使用 query、onQueryChange、data、columns、filters、toolbarExtra、rowActions 等现有契约。业务页面负责真实查询、权限、操作和服务端排序/分页，DataPanel 只处理展示与筛选意图。列配置、密度、卡片/表格偏好按稳定 panel id 隔离；不能持久化业务数据。
- Form 管理表单；按共享 Schema 验证，服务端字段错误映射至已知字段，表单整体错误使用 Alert，失败保留输入。禁用与加载态、防重复提交、键盘操作和可达性同时考虑。
- 列表操作遵循已有紧凑/更多菜单；危险操作用原生 Modal.confirm，等待真实 Promise，失败不得关闭成成功。成功/轻量失败用 App.useApp() 的 Message；整页错误用 Result；局部读错误用 Alert/DataPanel + 重试。
- 复用 src/shared/feedback.tsx 的 RequestAlert、RequestPageError、fieldErrorsFor、useOperationFeedback、useSubmitGuard、useDangerConfirm 等已有语义桥接；不为每页另造异常映射。新反馈抽象先验证真实重复需求。

## 3. 请求、状态、权限

- 业务接口从 src/shared/api.ts 的 api 实例或 feature API 绑定消费 @starter/api-client；只有传输适配器调用 fetch。新接口补 contracts 与 api-client，不在页面拼 URL、自己解析响应或另加拦截器。
- TanStack Query 管理服务端状态；query key 区分账号、资源、分页/筛选；读取传入 AbortSignal，写成功后精准更新或失效关联缓存。默认不自动重试，禁止重放写请求。
- 组件本地状态保存临时 UI 和表单草稿；URL 保存可分享的路由查询；浏览器存储只保存明确允许的展示偏好。禁止复制 Query 数据到另一全局状态仓库。
- 统一会话边界在 App/auth-context/query；仅 unauthenticated 触发会话重新验证，不把 invalid_credentials 当登录过期。清理身份相关缓存与页签，保留原路径；取消请求不提示，认证失效不重复 Toast。
- 客户端根据角色控制可操作 UI，API 必须独立鉴权；不得让隐藏按钮、测试账号或本地存储赋予权限。

## 4. 测试与 Mock

- Vitest + Testing Library + jsdom 测真实组件行为。测试邻近被测文件（*.test.tsx / *.test.ts），src/test/setup.ts 集中提供 jsdom 平台兼容 Stub，勿在组件里添加 test-only 分支。
- 使用 pnpm --filter @starter/admin test；定向用 pnpm --filter @starter/admin test src/shared/feedback.test.tsx。必须走现有 runner（Node 26 webstorage 兼容设置）；依赖共享包未构建时先 pnpm --filter @starter/api-client... build。
- 用语义角色、可访问名称、可见状态和用户操作断言，避免依赖 AntD 内部 DOM 或 CSS hash；适配器 Mock fetch，组件测试模拟客户端边界，按需恢复。行为测试不得整棵替换为假的 AntD 组件。
- 界面组件一级分类下的独立预览页面是明确标记的本地样例验收面，不是业务数据源；业务页面不得引用其样例或自动降级为样例。浏览器 route.fulfill 只证明指定反馈/状态场景，不代表真实登录或 CRUD。
- 修改导航、布局、DataPanel、会话及写操作必须选取实际浏览器路径验收。视觉检查至少覆盖桌面与窄屏；关键业务用真实 API/隔离库验证正向、失败和运营员越权。完整链路沿用根 scripts/admin-browser.mjs 与 pnpm test:browser。
- 现有大 DataPanel 按行为契约维护；确需拆分时按筛选、列偏好、行操作等职责提取，保留接口和回归用例，禁止复制出第二个组件。
