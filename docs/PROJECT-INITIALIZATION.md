# Project initialization CLI

The generator runs in the private Starter repository. It is not an npm package.

## Usage

Prerequisites: Node 26.13.1, pnpm 10.19.0, Git and tar (included in supported modern Windows/macOS/Linux environments); configure Git author identity before generating. Obtain the Starter with your authorized Git credentials: git clone --branch dev https://github.com/dangjingtao/web-stack-starter.git. Update the local dev branch before generating.

From the Starter root:

```sh
pnpm create:project ../customer-hub
```

Or unattended:

```sh
pnpm create:project ../customer-hub --name "客户管理系统" --app-id customer-hub --primary "#3E63DD" --base-port 26400 --yes
```

On the existing Windows workstation use scripts\pnpm-local.cmd create:project with the same arguments. The initialized application does not copy .tools; use Node and pnpm from the system PATH or the explicitly installed project-local toolchain.

- Default source: local dev commit. Use --ref <sha-or-ref> to pin a different committed baseline. The initializer never downloads an unreviewed template or uses uncommitted files.
- Target must be a nonexistent directory outside the Starter checkout, with an existing parent. No overwrite or automatic cleanup of a partially generated project. Review errors, then resume setup in that directory or choose another target.
- Default development port group: first available consecutive ports (API/Admin and optional H5) starting at 26400, advancing by 10. Explicit --base-port fails if any required port is occupied. This is a point-in-time check, not a port reservation.
- Default: complete reference source and rules, independent brand/configuration, no inherited Git history or remote, a first local commit, frozen lockfile installation and explicit development seed. --no-seed installs and migrates without fixtures; use pnpm admin:bootstrap to create the first administrator. --skip-install generates source and Git only.
- All reference business CRUD, component examples, account management, diagnostics, tests, engineering contracts and CI are retained. The generator itself belongs to the framework checkout, not generated applications. The root workspace package name changes; internal @starter package names remain stable.
- Only committed regular files are archived. No ignored or tracked secret/data/cache paths, symlinks or submodules. This is not a secret scanner; source commits must be reviewed and authorized. Do not redistribute inherited assets publicly without resolving their license.
- starter-meta.json records the exact source SHA. Generated projects have no runtime dependency on Starter. Future improvements can be ported explicitly; never regenerate over an existing project. See [maintenance guide](MAINTENANCE.md) for independent upgrades and CI validation.

Run pnpm dev inside the new project. If installation was skipped, use pnpm run setup (not pnpm setup, which is a pnpm built-in for configuring the user environment), then pnpm db:seed or pnpm db:migrate and pnpm admin:bootstrap. For existing workstations with project-local Node only, make its Node and pnpm bin paths available in the current terminal before running this command; no global runtime switch is required.

## Optional H5 frontend

H5 is enabled by default. The interactive question "Enable H5 frontend" can be answered no, or use pnpm create:project ../my-app --no-h5 --yes. Admin, API and shared packages remain complete. The generated project excludes apps/web, its port, brand settings, default trusted origin, dev process and H5-only dependencies. The lockfile is pruned offline by pinned pnpm before the first commit; even --skip-install with --no-h5 requires the invoking pnpm and available lockfile metadata. CI and smoke use the actual enabled applications. Use a source ref that includes optional H5 support; older refs remain valid for the full profile. Historical research remains available.
