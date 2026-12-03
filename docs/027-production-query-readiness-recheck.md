# Phase 4-C.2.1 · 生产查询就绪复验

> 历史记录：结论为 **NOT READY**，基于 `7285095`；不覆盖当前 HEAD `7ae8415`。PID 与绝对路径已脱敏。

2026-12-03，北京时间。**NOT READY。** 新受管副本已生成并通过完整性验收。当前运行进程的加载字节与 Git 来源仍缺可审计绑定，因此保留查询前置门槛。

## A. 运行实例 Build Provenance

| 核验项 | 证据与结论 |
| --- | --- |
| 运行进程 | LaunchAgent `local.dsh.superagent` 为 running，PID `<pid>`，核查前后均相同。进程打开了对应的 `orchestrator.sqlite` 和两个 LaunchAgent 日志。宿主安装版本 0.2.1-rc.3 |
| 插件路径 | profile symlink 解析到本仓库，manifest 的插件版本为 0.2.0，入口导出为 `./lib/index.js`。同一 LaunchAgent 日志留有该绝对路径的历史调用栈。堆栈无法关联至当前 PID 的加载事件 |
| 磁盘 build | `lib/index.js` SHA-256 为 `9fe797ab8c433bcd6cecfa2fd8d416729b6d485831523bdd26cbc9dd6ea07210`，与 12 月 2 日本地 API hardening release 清单一致。按清单复核的 32 个磁盘文件全部匹配 |
| 运行时哈希 | `lsof` 未显示入口 JS 文件保持打开，该进程可能在读入后关闭了文件。系统拒绝 `vmmap`。未找到当前 PID 的导入时摘要，因此无法给出实际加载字节的哈希或与磁盘哈希进行可靠比较 |
| Git 对应关系 | 当前 checkout HEAD 为 `728509587c9d629d21d14d72a229104ec0952803`，manifest 无 `gitHead`。历史 v0.2.0 归档记录的是 PID `<pid>` 和入口摘要 `5000940c59c85fd7dcdd153beb61b887ebc85e526144fd6760522044bc92378c`。12 月 2 日 release 摘要绑定磁盘文件，但缺明确源提交、补丁摘要和当前 PID 的加载证明 |
| 两项 Job | 磁盘入口声明 `order-config-mix` 与 `launch-lock-summary`，并通过 `this.host.queries.run` 分发。026 已核对同一状态库中的历史 Fast Path。当前 PID 的实时注册证据尚缺 |

实例维护方所需的最小证据：

1. 一条可关联到当前 PID 或启动实例 ID 的模块加载记录，含插件 ID、解析后绝对入口路径、实际加载的 SHA-256、manifest 版本，以及两个 Job 已注册的运行状态。可用既有启动审计或只读实例诊断提供。
2. 一份绑定同一 SHA-256 的构建清单，含构建所用 Git commit、构建产物和 manifest 的摘要。若 build 包含未提交内容，同步提供补丁摘要或源树摘要。

`lib/index.js` · [插件 manifest](../package.json) · `.artifacts/local-api-hardening-v1.YK8B89/release.sha256` · `.artifacts/git-releases/v0.2.0.p1qgZ3/release-verification.json`

## B. 当前受管数据副本

使用现有 `createDataPreparation().ensure(..., {copyOnly: true})`，沿用 ServiceQueries 的受管业务根、Python、`mashang` registry、状态目录和每项依赖。写入仅发生在 DSH 的 `data-prep/snapshots` 目录。随后按 ID 运行现有 `verify()`，两个结果均为 `verified` 且零不匹配。额外逐文件核对源、copy 和 manifest 的 SHA-256 与字节数，并检查源文件在摘要计算前后 inode、size、mtime 一致。全部副本为普通文件，权限 `0444`，依赖覆盖 100%。

| Job | 新快照 ID | 创建时间，北京时间 | Manifest SHA-256 |
| --- | --- | --- | --- |
| launch-lock-summary | `13cf4c2e-9196-478f-bbd6-0bd022d9c5e9` | 2026-12-03 10:19:33 | `641f2d74b329601a130b02a07f7e99479a3124f24dcc0caec07ab83720c38053` |
| order-config-mix，seat_count | `f3874c1e-ce10-4ab3-9037-c72c6e60a4fe` | 2026-12-03 10:19:56 | `e7d4f611ca086a22f70ada9ef69f13ddeac8c7e131f9cdc612d47ba25af63016` |

两个 manifest 均为 schema 1、`mode: copy`。订单数据的业务截止为 **`2026-12-03T08:28:35`**，来自 `lock_time`，此处保留 manifest 原值和未标注的时区。配置属性表无业务截止字段，Data Prepare 使用文件修改时间评估新鲜度。两份快照生成时均通过默认 24 小时新鲜度检查。若源文件或规则后来发生变化，需重新检查 copy 是否仍匹配当前源。

| 文件 | 字节数 | SHA-256 | 覆盖 |
| --- | ---: | --- | --- |
| order_data.parquet | 40839346 | `a56338a6aacc782b2eeda05ffedd60cd16a26976053a957dd37a78ae8bccf322` | 两项 |
| config_attribute.parquet | 19902245 | `dac37758a03133ac77b44dda36f1031e6f39aad887ecf597bcf1b62cbe657fc2` | Mix |
| business_definition.json | 22061 | `61c0343a76d542dcc807c60de70c6b1dd28cc8731eff3615e38ef8b649efd59f` | 两项 |
| metrics.json | 13168 | `a83574464b12612a60743fb4b85645d8dbe02cac3f291a359e3c34be14212407` | Mix |
| config_semantics.json | 21279 | `97ac33ee22ec4c21d5abecd5661143d0a02fdd4c256165e02ed6a9ecd47b3fa4` | Mix |

按 ServiceQueries 对规则 ID 排序后计算的规则版本 SHA-256：

- `launch-lock-summary` · `9ce1f031486265abf6879d719bfab720519b741ff67d18456295a9f8219abb7c`
- `order-config-mix` · `bd35dafb30ff50821a3d01362e03963e01365f8026af742f856366317a762121`

`.artifacts/superagent-setup/dsh-home/state/superagent/data-prep/snapshots/13cf4c2e-9196-478f-bbd6-0bd022d9c5e9/snapshot.json` · `.artifacts/superagent-setup/dsh-home/state/superagent/data-prep/snapshots/f3874c1e-ce10-4ab3-9037-c72c6e60a4fe/snapshot.json` · [Data Prepare 校验](../plugins/dsh-data-prep/index.js) · [ServiceQueries 规则版本](../src/app/service-queries.ts)

## C. 与 026 的差异

- 当前数据副本阻塞已解除。订单截止从旧 manifest 的 `2026-11-27T08:28:53` 更新至上述值，当前业务源和规则文件与受管副本逐字节摘要一致。
- 磁盘 build 新增了完整的 release 清单匹配证据，仍须补齐当前实例的加载时摘要、实时 Job 注册和 Git 源树绑定。
- 本轮未执行真实查询或写入 Job，未刷新数据、改动业务规则、生产权限、人工名单或 IMM，也未部署或重启 DSH。 [026 基线报告](026-production-readiness-for-agent-business-query.md)
