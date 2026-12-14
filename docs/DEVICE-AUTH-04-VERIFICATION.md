# DEVICE-AUTH-04 — 联合验收第一轮（2026-12-14）

工作项 #66，父卡 #61。两仓继续使用 feat/device-auth-01；未合并、未晋级、未发布。复核的实现版本：BCM a4e4fc30981529ed13797707220eb0211fd5c60e（PR #67），Launcher 4e71959190a62cb237004f0b6d2441f81829d927（PR #101）。维护者明确不安排断电实验。

## 已执行证据

- Windows 隔离真实 HTTP / 文件 SQLite：rental、device-wire、devices、app-ops、app-ops-tasks 五个测试文件串行 22/22，退出 0。涵盖实际模拟支付履约、签发续签、过期、撤销、环境隔离、旧 admission、现有运维授权和回执；非生产资金。
- BCM 原 Smoke 默认 26400 由另一个工程占用（web-stack-starter Node），未终止其进程。仅本隔离工作区临时使用 28742/28743：API/SQLite、Admin 同源代理、HTTP 认证/CSRF、进程重启会话持久化和注销均通过，原端口配置恢复。
- 增加 Smoke 隔离保护：不继承调用者的 DEVICE_LICENSE_PRIVATE_KEY_FILE。特意传入不存在的测试路径重复完整 Smoke，四项 PASS，退出 0；未读取实际业务密钥。
- Android 实体机：ALPS k69v1_64_k419，Android 12/API31，arm64。安装独立 DEV 测试包（auth03check 后缀），不替换生产 Launcher。ADMISSION_DEVICE_PASS：真实 Handler/Keystore/AtomicFile、隔离签名 fixture、60s 同步及 15s 未响应，超过旧 75s 后 HOME 准入仍有效，短租期、过期、429、拒绝、凭证变化及迟到响应等既有回归。LEASE_PERSISTENCE_PASS phase=leaseWrite pid=9685，force-stop 仅测试包，LEASE_PERSISTENCE_PASS phase=leaseRead pid=9736。恢复原始单调时间锚点，模拟不同 boot 拒绝。两个独立测试包已卸载；总命令退出 0。此结果证明真机准入状态机和持久化，不是生产 HOME UI 真人验收。
- 既有 AUTH-03 模拟器实断网/恢复回归通过，见 Launcher verification/device-auth-03/README.md。本轮没有切断实体机 Wi-Fi，避免丢失无线 ADB/DC；未做整机重启、断电、系统时间改写。
- 本轮检查两份 PR 的上述代码 HEAD：Launcher Android build SUCCESS；BCM Ubuntu/Windows check SUCCESS，发布/部署任务未执行。

## 尚未验收（明确阻断）

- 新的隔离 HTTPS -> 实际 BCM -> ARM64 Launcher 联测脚本未通过远程执行安全检查，未运行。不能将两端分别测试、测试签名 fixture 或 CI 绿灯称为真实双端联通。本轮没有实际启动新联测 HTTPS 服务、没有新的测试支付订单由 Android 发起；无真实 BCM 许可证在设备端的端到端签发与验签证据。
- PR 代码审查和真机视觉 HOME/实际服务不可达场景、真实跨端 429/5xx/撤销、请求计数、APP-OPS 实体执行回执仍需联合验收。跨整机重启不可靠时间按契约要求在线核验。
- Launcher 仓库变量名检查：当前只有 API origin 相关变量，尚无 JIANQU_TEST_LICENSE_PUBLIC_KEYS / JIANQU_PROD_LICENSE_PUBLIC_KEYS。新版本正式环境候选包发布受公钥门禁限制。需先在获准的隔离 TEST 环境安全配置 BCM 签发私钥与匹配的受信公钥，再进行实际客户端联调。PROD 独立密钥、晋级及发布需维护者授权；不得将测试密钥用于生产。

结论：第一轮独立回归通过，Smoke 环境隔离修复完成；AUTH-04 保持开放，不宣称专项交付或收卡。
