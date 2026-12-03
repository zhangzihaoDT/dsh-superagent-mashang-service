# Phase 4-C.3 · 受控部署与 Runtime Acceptance

> 历史记录：本次部署验收为 **FAIL**，随后由后续 032 报告针对 `62d9641` 完成另一轮验收。本文不代表 `7ae8415` 已部署或已验收。PID 和绝对路径已脱敏。

2026-12-03，北京时间。部署在前置核查阶段停止。已验收的 554922a 构建没有用于替换运行目录，LaunchAgent 继续运行旧实例。

| 验收项 | 结果 | 证据 |
| --- | --- | --- |
| Deployment | **FAIL** | 目标和发布文件通过前置核查。候选 build 无已确认的只读运行注册验收路径，未开始替换或重启 |
| Runtime Provenance | **FAIL** | PID `<pid>` 仍是旧实例，未取得新 build 的加载事件与摘要 |
| Job Registration | **FAIL** | 两项 Job 的运行注册、有效 Schema 和处理器绑定未能验收。FAIL 表示缺验收证据 |
| Snapshot Integrity | **PASS** | 两个指定快照由现有 Data Prepare 校验为 `verified`，零不匹配，manifest 和规则摘要与 027 相同 |
| Rollback | **READY** | 旧插件与相关配置均已备份并复核，尚未执行回滚 |

## 部署前证据

- `gui/<uid>/local.dsh.superagent` 为 running，PID `<pid>`，`runs=2`，profile 为 `superagent`，该 PID 监听 `127.0.0.1:3082`。profile 的插件链接解析到当前仓库，部署入口为 `<repo>/lib/index.js`，目标与预期一致。
- 候选源提交为 `554922a89642b47c2820b8db0d09476134d37e58`，Git tree 为 `9392a3b9f9929352cb6dcc4fc86c8fd8dc413472`。按发布清单校验 33 项发布文件和 3 项验收证据的字节数与 SHA-256，全部一致。候选入口摘要为 `8ec593127ecaec2eb7b6d56e622790ebd83bf6dec77de2bab5cf7936d3d40a86`。插件 manifest 版本为 0.2.0，与现有磁盘 manifest 字节一致。
- 旧入口 SHA-256 为 `9fe797ab8c433bcd6cecfa2fd8d416729b6d485831523bdd26cbc9dd6ea07210`。快照 `13cf4c2e-9196-478f-bbd6-0bd022d9c5e9` 验证 1 个数据集和 1 份规则，`f3874c1e-ce10-4ab3-9037-c72c6e60a4fe` 验证 2 个数据集和 3 份规则，依赖覆盖均完整。 `.artifacts/local-baseline-554922a89642/release-manifest.json` · [027 快照基线](027-production-query-readiness-recheck.md)

## 停止条件

候选 build 包含 `order-config-mix`、`launch-lock-summary` 的 Schema 和 `ServiceQueries.run` 路由。现有管理状态接口提供 setup、健康与负载。未找到候选 build 可返回两项 Job 注册、有效 Schema 和实际 handler 的只读诊断，也未找到加载时入口摘要的输出。重启后，PID 和监听端口只能证明服务重新启动。用候选磁盘内容或历史 Fast Path 记录验收会遗漏用户要求的运行时证据。该缺口在停机前已知，因此保留旧实例，避免一次已知无法完成验收的部署与回滚。

继续部署需要实例维护方提供适用于 554922a 的既有只读诊断或启动审计，能将实际加载路径和摘要、两项 Job、Schema 版本或摘要及 handler 绑定到同一新启动实例。若现有产物无法提供，应另行评审可输出这些证据的可追溯构建。 [028 证据缺口](028-runtime-build-provenance-closure.md) · [管理接口](../src/app/http.ts)

## 回滚准备

在权限受限的本地目录备份了旧 `lib/`、仓库插件 manifest 与配置、原 LaunchAgent plist 和相关 profile 配置。32 个旧构建文件均匹配旧发布清单，备份配置与源文件逐字节匹配。若后续部署失败，使用现有 LaunchAgent 停止流程，恢复备份插件与原配置后启动，核验恢复后的 PID、3082 和状态接口，并保留失败日志。数据库和快照无需用历史副本覆盖。现有 PID 在本轮结束前复核仍为 86617，未发生部署，未触发回滚。 回滚备份（历史审计目录，未纳入仓库）

本轮未从脏工作区重建，未修改生产配置、业务数据、IMM 或白名单，也未执行 Job、刷新数据或发送真实查询。
