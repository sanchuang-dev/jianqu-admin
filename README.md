# 闺蜜机运营管理

BCM（闺蜜机）后台与业务 API。产品及架构决策见 [总体架构](docs/JIANQU-ARCHITECTURE.md)，环境与发布唯一契约见 [发布工程](docs/JIANQU-RELEASE.md)。

## Current slice

Two workspace applications (admin, Hono API) and shared Zod contracts/API client. Admin includes real sign-in, workbench, records CRUD, account administration, personal profile, system diagnostics, and component reference pages. The API health endpoint probes an actual SQLite connection through Drizzle. Foundation 02 adds migrations, first-admin bootstrap, cookie sessions, role checks and generic records CRUD. See [service foundation evidence and API routes](docs/FOUNDATION-02.md). Foundation 03 inherits the mature admin shell and DataPanel; see [asset migration](docs/ADMIN-INHERITANCE.md) and [design contract](design.md).

## Foundation origin

Generated from Web Stack Starter. See [starter-meta.json](starter-meta.json) for the source commit. This is an independent application; do not regenerate over it.

## Local development

Requires Node 26.13.1 and pnpm 10.19.0. Install dependencies using the lockfile once available.

```sh
pnpm run setup
pnpm db:seed
pnpm dev
pnpm check
pnpm smoke
```

- API: http://127.0.0.1:26400/healthz
- Admin: http://127.0.0.1:26401/

After a successful build, run pnpm test:browser with Playwright Chromium installed (pnpm exec playwright install chromium), or set STARTER_BROWSER_CHANNEL=msedge to use installed Edge. On Windows use scripts\pnpm-local.cmd test:browser.

Development ports are defined in dev-ports.json (API 26400, admin 26401). Startup checks port conflicts and refuses to silently choose another port. Local listeners are loopback-only.

The Admin dev server proxies /api to the Hono process. Root pnpm dev first builds the shared packages, then watches contracts and api-client with TypeScript and runs both app dev servers. Vite handles frontend HMR (or reload when needed); API restarts on source or compiled contract changes. Existing standalone dev processes must be restarted through the root command to enable the full workflow. No production build is required for ordinary edits. Local SQLite data lives in the ignored .data directory. H5 was intentionally omitted during generation. Production deployment is governed by the BCM release contract below. A real generic records API and admin authentication are available. Use pnpm db:migrate or startup migrations; run pnpm admin:bootstrap from an interactive terminal to create the first administrator (no default password). On Windows use scripts\\pnpm-local.cmd admin:bootstrap. Smoke tests use isolated temporary DBs.

Windows workstation: the verified project-local Node distribution is in .tools/node-v26.13.1-win-x64; pnpm is installed into .tools/pnpm. These ignored tools do not switch the global runtime. Use scripts\pnpm-local.cmd run setup, scripts\pnpm-local.cmd dev or scripts\pnpm-local.cmd check. On a clean machine, install the official Node version and pnpm normally or extract the matching Windows x64 distribution into .tools and install pnpm@10.19.0 with npm install --prefix .tools/pnpm pnpm@10.19.0. Verify the Node archive against the official release checksums.

## Development seed and human acceptance

Run pnpm db:seed before pnpm dev on a new local project. Windows: scripts\pnpm-local.cmd db:seed. Open http://127.0.0.1:26401/ with either development-only account:

| Account | Development password | Access |
| --- | --- | --- |
| admin | Admin@123456 | Super administrator |
| viewer | Viewer@123456 | Operator (legacy development username) |

The explicit command creates 24 sample records, enough for pagination. Re-running preserves existing rows and password hashes; missing fixture rows are restored. Conflicting accounts are reported, not overwritten. It accepts only the local .data/starter.sqlite or a specifically named local preview database, never arbitrary DB paths, and refuses production/test mode before opening the database. Production startup refuses seed identity IDs. Never deploy a development database or expose the local dev service publicly. Production first-admin provisioning remains pnpm admin:bootstrap.

## Device identity foundation

DEVICE-01C.1 introduces dedicated database binding and durable pairing/credential state. For isolated device environments, configure DEVICE_API_ENV (TEST or PROD), DEVICE_DB_ID (stable deployment UUID), and an absolute DATABASE_PATH for a new dedicated database. Ordinary development remains unbound; never reuse its DB for TEST. See [device contract](docs/DEVICE-API-V1.md) and [restore safeguards](docs/DATABASE-MAINTENANCE.md). Device wire API and pairing require an additional DEVICE_PAIRING_KEY (environment-specific random 32 bytes encoded as 64 hex characters). Keep it outside Git and logs. Without it the device endpoints are disabled. For live HTTPS deployment, see the BCM release contract. Direct peer IP is used for enrollment limits; until ingress is explicitly configured and verified, proxied callers conservatively share the peer bucket. Never trust arbitrary forwarded IP headers. The local libSQL client rejects ordinary calls during interactive transactions; the connection gate coordinates those requests without weakening database transaction boundaries.

## 小暖语音联调

[小暖管理](docs/XIAONUAN-ADMIN.md) 介绍 SOS、设备用量和语音服务选择。启用 [大模型管理](docs/XIAONUAN-ADMIN.md#大模型管理) 后，管理员可在线登记、试聊和切换 OpenAI 兼容对话模型。

设备接口见[单轮对话](docs/DEVICE-API-V1.md#10-小暖单轮语音对话)和[独立识别](docs/DEVICE-API-V1.md#11-小暖独立语音识别)。语音默认关闭。启用时在既有设备部署上设置 `VOICE_CONFIG_FILE`，指向仓库及静态目录之外、仅服务账户可读的绝对路径 JSON 文件。更新文件后重启 API。后台切换已登记的服务从下一轮生效。不要把密钥、真实网关、录音或私人对话加入仓库。

- `provider` 选 `deepseek` 或 `minimax`，`model` 为该网关已开通的模型 ID。`chat` 仅含 `url` 和 `key`，指向完整 HTTPS Chat Completions 路径。协议要求支持 SSE、stream_options.include_usage、finish_reason=stop 和 [DONE]。MiniMax 额外请求 reasoning_split。仅朗读 content。部署前用授权账户验证所选网关兼容性、用量和费用。
- 可选 `speech` 同样只含 `url` 和 `key`，指向受信的 D 声线兼容 HTTPS 服务，POST JSON 传 text 与 speed。每段最多 80 字，响应须有 Content-Length、X-Sample-Rate 44100 和 application/octet-stream 单声道 PCM16LE。未配置时仅支持 speak=false。两条链路独立使用 Bearer，禁止重定向，无失败重放或备用模型。
- 可选 `fenPerMillion` 用 input、output 两个非负整数配置每百万 token 的人民币分价。当前日志只记录请求编号、模型、结果、耗时和已知用量，不作为收费账本。未配置价格时不估价。当前并发限制按单进程、单设备生效。
- `local` 只供独立 TEST 库的回环模型联调。执行 `pnpm --filter @starter/api-client... build` 后，已装配的 Windows 试听工具通过 [voice-lab.mjs](scripts/voice-lab.mjs) 启动临时 API，使用随机身份和隔离模拟租约。它只连接本机 HTTPS 模型与合成器，退出后清理临时库。普通 `pnpm test` 使用模拟上游，统一经 scripts/test.mjs 运行。无需真实密钥或网络。

## Operation audit

The API records account administration, record CRUD, profile and password changes with real operator identity, resource, result and request ID. Successful audited writes are atomic with their audit event. Super administrators can access System Management / Operation Audit (系统管理 / 操作日志), using the shared GET /api/system/audit client, server paging and filters, and read-only details. See [audit contract](docs/AUDIT.md).

## SQLite backup and restore

Use pnpm db:backup for an online, verified SQLite snapshot. Restoration requires an explicitly stopped database environment, an approved source bundle, and exact target path confirmation. See [database maintenance](docs/DATABASE-MAINTENANCE.md) for commands and recovery safeguards. No scheduler or remote backup platform is included.

## Branding

Edit root [brand.json](brand.json), not generated brand modules, HTML titles, manifest name or theme color projections. Use a stable lowercase appId for each independent application; the default starter preserves existing session and browser preference keys. Display-name, mark and color changes do not change that ID. Changing the appId is an application-identity change, not a cosmetic rename; old sessions/preferences are not migrated.

Set logo and favicon to trusted SVG paths under branding/ (or null for the generated mark). Run pnpm brand:sync and commit its generated outputs alongside brand.json. pnpm brand:check detects drift; root dev/build/typecheck/test enforce it. Restart affected dev servers after branding changes. Windows: scripts\pnpm-local.cmd brand:sync / brand:check. Platform appid, signing, package names and database deployment configuration are separate from branding.

## Deployment

See [BCM release contract](docs/JIANQU-RELEASE.md) for environment, domain, version and release rules. [Docker-first deployment guide](docs/DEPLOYMENT.md) is inherited technical guidance. TEST and PROD use the BCM release workflow and independent systemd services. For merchant setup, channel activation and the first real payment acceptance record, see [微信 Native 支付接入与生产验收指南](docs/WECHAT-NATIVE-ONBOARDING.md).

## Engineering rules

Read the [engineering constitution](AGENTS.md) before working in this repository. Read the relevant local law as well: [Admin](apps/admin/AGENTS.md), H5 (not included in this project) [API](apps/api/AGENTS.md). Shared packages follow the constitution directly. Detailed visual and communication contracts remain separate; implementation notes are historical evidence.

## Runtime diagnostics

Admin-only system/runtime diagnostics report actual OS, process, disk and SQLite metrics. See [runtime diagnostics](docs/RUNTIME-DIAGNOSTICS.md).

## Communication contract

See [communication and UI feedback](docs/COMMUNICATION-CONTRACT.md) before adding API endpoints, request handling or operation feedback.

## Engineering guides

The following guides define application construction and maintenance expectations, not claims of implemented features:

- [API documentation and OpenAPI](docs/API-DOCUMENTATION.md)
- [Operation audit and runtime logs](docs/AUDIT.md)
- [H5 business foundation (when enabled)](docs/H5-FOUNDATION.md)
- [Foundation maintenance and CI](docs/MAINTENANCE.md)

## Goals

Build a reliable reference application before extracting a generator. Make capabilities discoverable, boundaries explicit and quality checks executable. Generated applications remain independently maintainable and deployable.

See [PROJECT.md](docs/PROJECT.md) for decisions and [FOUNDATION-RESEARCH.md](docs/FOUNDATION-RESEARCH.md) for research background.

This is the independently maintained sanchuang-dev application. Never commit credentials or non-public business data.
