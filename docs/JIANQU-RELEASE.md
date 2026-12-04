# 闺蜜机后台发布工程

## 分支与权限

- feat/* → dev：本地开发与集成，CI 不部署服务器。
- dev → test：Proto 线上原型，独立数据库、设备环境 TEST、独立凭证和受控测试数据。
- test → prod：宝塔生产，设备环境 PROD；真实微信支付需单独获准和配置。不能靠 NODE_ENV 或分支自动授权资金交易。
- 两个线上环境均使用 NODE_ENV=production（Secure Cookie、HTTPS Origin、拒绝开发种子），设备绑定环境独立于 Node 运行模式。模拟支付启用条件由 RENT-01 契约定义，禁止 PROD 或未经授权公网模拟确认。
- CI 由本仓库独立管理；既有 Proto Caddy 和宝塔 Nginx 作为入口，首次接入需要专用域名、TLS 和应用隔离。其他站点、端口、数据、服务、Secret 不能共享或覆盖。

## 发布版本

当前后台整体版本的唯一源为 apps/api/package.json 的 version（当前 0.0.1）；Admin 与 API 作为同一个发布单元，不再维护第二个业务版本。Launcher 以及未来小程序独立拥有自己的客户端版本。构建源 SHA 为完整 Git SHA，不等同版本号。CI 由同一次构建生成 release-meta.json 与 Admin dist/build-meta.json；部署进程应使用对应的 BUILD_ID，系统运行环境页显示实际 API 版本、运行构建及设备部署环境，而不是请求部署的版本。

## 已实施的发布准备

CI 检查 dev/test/prod 的 push/PR，Linux 运行完整检查、浏览器 smoke 和生产依赖打包。验证压缩包重新解压后的 API 真实启动、独立 SQLite、HTTPS Origin 会话、管理员保护、实际版本和 SHA。test/prod push 才上传带 SHA256 的 Linux 发布候选包；尚不包含服务器激活，不以产物生成宣称部署成功。源包包含 apps/api/dist、生产依赖、迁移、apps/admin/dist、根 dev-ports.json 及版本元数据，不包含业务数据库或实际环境密钥。目标 Node 版本/架构必须与包匹配。

## 首次主机接入待确认

分别核实 Proto 与宝塔主机身份（固定 SSH 主机指纹）、OS/架构、Node 或容器运行条件、磁盘/内存、现有监听及代理配置、证书与 DNS；不变更其他应用。独立持久数据/配置/备份目录、非 root 单写者 API、同源 /api 去前缀、受控设备入口（按共享契约精确路由）以及管理员安全 bootstrap。迁移先用在线一致备份副本预演，禁止旧 DB 自动覆盖。部署凭据只经受控 GitHub Environment Secrets/服务器秘密文件配置，非 root 最小权限日常发布，root 仅首次获准接入。确认现场后再实施激活与回滚脚本，验证运行 SHA 和 HTTPS/业务健康，禁止因创建环境而自动激活真实收款。

## 后续小程序

不创建小程序工程、不启用 H5、不假定微信小程序可复用设备 bearer 或员工 Cookie。API 保持共享业务契约及明确身份边界。若实际立项，单独设计消费者身份、wx.login 服务端换取会话、授权及小程序支付渠道；与 Launcher Native 共用订单/支付确认/履约领域，而非复用设备身份或另建数据库。
