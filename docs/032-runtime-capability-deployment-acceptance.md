# Phase 4-C.3.2 · Runtime Capability Deployment Acceptance (62d9641)

> 历史验收：仅覆盖提交 `62d9641` 和当时的运行实例。当前 HEAD 为 `7ae8415`，未部署、未重新核验，不能将当前 Runtime 标记为已验收。PID、绝对路径和敏感标识已脱敏。

2026-12-03，北京时间。对 `62d9641` 的部署与运行验收通过；本阶段仅执行管理诊断，真实查询仍等待单独指令。

## 独立提交与干净构建

- 本地提交 `62d964135e7b560cb2c7f71fa1ea574fcbabe907`，父提交 `554922a89642b47c2820b8db0d09476134d37e58`。Git tree 为 `0f24c59c7145c2a6286d141a53aa64acc4c27b05`。仅提交 031 的诊断源码、测试和文档。混合文件只暂存 031 的对应区块，其他工作区变动保留。
- 从新提交的 `git archive` 独立源树构建，链接本机现有依赖。TypeScript 检查、50 项定向测试与 tsdown 构建通过。
- 发布清单 SHA-256 为 `5510f94c773e40e30f414ef194c8fcb76c210865d68e497d6769469a9d0703bd`。逐项复核构建文件、插件 manifest 和验收日志的大小与 SHA-256。部署后的 `lib/` 与发布目录逐文件一致。入口 SHA-256 为 `d7341eb868c963470ebfab13d626b6b68d6779550a5f63c9f0c81a5bf848743f`。

`.artifacts/runtime-032-62d964135e7b560cb2c7f71fa1ea574fcbabe907/release-manifest.json` · `.artifacts/runtime-032-62d964135e7b560cb2c7f71fa1ea574fcbabe907/tests.log`

## 部署与运行证据

确认目标 profile、运行目录和旧 PID 后，复核 030 的旧插件与配置备份。停机前业务 effect 队列为空。通过现有 `scripts/dsh-superagent` 的 LaunchAgent 停止和启动流程切换已构建的 `lib/`，同时保留原目录。LaunchAgent `gui/<uid>/local.dsh.superagent` 从 PID `<pid>` 切换为 `8570`，后者正常监听 `127.0.0.1:3082`。已认证管理状态为 `ready`。

用现有 DSH 本机登录流程建立临时认证会话。未认证访问诊断返回 HTTP 401。认证后，`GET /orchestrator/api/admin/runtime/capabilities` 返回 HTTP 200，响应 PID、profile 和插件入口均与 LaunchAgent 及部署路径一致。

| 诊断字段 | 实际值 |
| --- | --- |
| PID | `8570` |
| Profile | `superagent` |
| 插件版本 | `0.2.0` |
| 实际入口 | `<repo>/lib/index.js` |
| 模块求值时间 | `2026-12-03T02:38:15.488Z`，北京时间 10:38:15.488 |
| 加载时 SHA-256 | `null`，`host_does_not_attest_loaded_module_bytes` |

| Job | 运行注册 | Schema SHA-256 | Handler |
| --- | --- | --- | --- |
| `order-config-mix` | `true` | `5ba92ce38ca76dbf793b4a5939b9e0e97676b66ca2d5a580082a9dfb5dca9eab` | `businessJob → ServiceQueries.run` |
| `launch-lock-summary` | `true` | `0102ece1047a6a7668fb6a675532c2e4d5daa29bc2fb22c0483aab8c1a908315` | `businessJob → ServiceQueries.run` |

运行响应的两条记录与 Release manifest 中的预期记录完全一致，且 `matchesDispatcherContract` 均为 `true`。Schema 摘要覆盖 Zod 输入的 JSON Schema 投影。加载时 SHA-256 的缺失按本阶段验收标准保留，磁盘产物摘要另行验证。`.artifacts/runtime-032-62d964135e7b560cb2c7f71fa1ea574fcbabe907/runtime-capabilities.json` · `.artifacts/runtime-032-62d964135e7b560cb2c7f71fa1ea574fcbabe907/deployment.log`

## 配置、快照与回滚

- 启动后 LaunchAgent plist、profile 配置均与部署前逐字节一致。SQLite 设置修订仍为 14，配置摘要一致。
- 027 的快照 `13cf4c2e-9196-478f-bbd6-0bd022d9c5e9` 和 `f3874c1e-ce10-4ab3-9037-c72c6e60a4fe` 继续通过 Data Prepare 校验，依赖覆盖完整，manifest 与规则摘要保持原值。
- 030 已验证的回滚备份仍有效，部署前插件目录另外保存在本次发布目录的 `previous-lib/`。启动及验收通过，未触发回滚。

未推送 GitHub，未修改人工白名单、IMM、业务代码或快照，未执行任何真实 Business Job 或刷新数据。 [030 回滚基线](030-runtime-build-deployment-acceptance.md) · [027 快照基线](027-production-query-readiness-recheck.md)

## 当前 HEAD 状态

本报告只证明 `62d9641` 在当时的运行实例上通过诊断。当前代码 HEAD 已为 `7ae8415`（Fast Path 修复），本轮没有部署、重启或重新调用生产运行时诊断。因此：

- 不能将 `7ae8415` 的 Runtime 生产部署状态标记为已验收；
- 不能在未重新核验的情况下沿用本报告的 PID、Job 注册、Schema 摘要或 handler 绑定；
- 部署 `7ae8415` 后，必须在同一新启动实例上重新核对入口摘要、两个 Job 的注册与 Schema、`ServiceQueries.run` 绑定、回执和原消息投递；
- 在此之前，本报告只能作为 `62d9641` 的历史基线。

本轮在 `7ae8415` 上只完成了本地源码检查：TypeScript 通过、构建通过、全量 Vitest **1355 通过 / 1 跳过**。这证明本地代码和测试状态，不代表生产 Runtime 已加载 `7ae8415`。当前生产就绪状态应记为 **NOT VERIFIED**。
