# Phase 4-C.2.3 · 本地 Git 基线与发布验证

> 历史记录：验证对象为 `554922a` 的本地构建，未部署；不覆盖当前 HEAD `7ae8415`。

2026-12-03，北京时间。本地源码与构建产物已建立可审计的对应关系。运行实例仍待验收，本次构建未部署。

## Git 基线与工作区

在当前本地 `main` 上创建单一提交 `554922a89642b47c2820b8db0d09476134d37e58`（`test: baseline IMM service query routing`），父提交为 `728509587c9d629d21d14d72a229104ec0952803`。Git tree 为 `9392a3b9f9929352cb6dcc4fc86c8fd8dc413472`。两项 Job 的既有运行源码、配置和依赖锁文件均已在父提交中。新增提交只纳入 `tests/task-plans.spec.ts` 的一段独立模拟验收，覆盖皮夹克走现有名单时的查询、回执、去重及权限范围。测试文件中的其他未提交改动保留在工作区。

| 状态 | 提交前 | 提交后、编写本报告前 |
| --- | --- | --- |
| 分支 | `main` 与本地 `origin/main` 引用齐平 | `main` 超前 1 个提交 |
| 暂存区 | 空 | 空 |
| 工作区 | 28 个已修改跟踪文件、12 个未跟踪文件 | 路径和状态列表一致，已提交的 56 行测试从未暂存 diff 中移除 |
| 生成文件 | 现有运行用 `lib/` 和快照位于忽略目录 | 构建与证据另存于独立 `.artifacts/local-baseline-554922a89642/`，本报告是新增文档 |

024 的外部授权验收方案仍为暂停、未执行；消息回复改造、历史证据文档和生成文件均未纳入该提交。未清理、恢复或覆盖用户的现有文件。未推送。[模拟验收测试](../tests/task-plans.spec.ts)

## 构建与 Release manifest

以 `git archive 554922a89642b47c2820b8db0d09476134d37e58` 提取隔离源树，归档 SHA-256 为 `6db95bed7d3fea5fa4215445aff416288be09da494f773370152f0b42deaa2bc`。工作区额外变更未进入归档。隔离目录链接本机已有 `node_modules`，未重新安装依赖。执行 `tsc --noEmit`、`vitest run tests/task-plans.spec.ts` 和 `tsdown`，成功后复制产物至发布目录。记录的工具版本为 Node 26.5.0、tsdown 0.22.14、Rolldown 1.2.7、TypeScript 6.0.3、Vitest 4.1.8。项目声明 pnpm 11.7.0，实际构建直接调用本机工具二进制。

| 文件 | SHA-256 |
| --- | --- |
| 新构建 `lib/index.js` | `8ec593127ecaec2eb7b6d56e622790ebd83bf6dec77de2bab5cf7936d3d40a86` |
| 插件 manifest，版本 0.2.0 | `34f4315f7e3b240eb6a16214a5fa716c66abf89dc178add5dc581f0b3e90c789` |
| `release-manifest.json` | `265576c5da548d5005b77a8065e89f6cb6652373ec56f7f742127fd9a8deca56` |

Release manifest 记录 commit、tree、归档与锁文件摘要、工具版本、验收日志摘要，以及 32 个构建文件和插件 manifest 的逐项大小与 SHA-256。共 33 项已复算匹配。本次闭环说明这份本机构建的输入和输出，跨机器可复现性尚未验证。`.artifacts/local-baseline-554922a89642/release-manifest.json` · `.artifacts/local-baseline-554922a89642/build.log`

## 两个只读 Job 的构建验收

| 项目 | 结果 |
| --- | --- |
| `order-config-mix` | 构建包含注册 ID 和严格 Schema。要求 `dimension`，`generation` 与 `family` 恰选一项。模拟命令按校验后的参数进入 ServiceQueries |
| `launch-lock-summary` | 构建包含注册 ID 和严格 Schema。要求 `generation`，可选 `as_of` 与 `retention_basis`。模拟命令按校验后的参数进入 ServiceQueries |
| 查询处理器和数据副本 | 独立构建包含 `queries.run`、`mashang` registry、`copyOnly: true` 和从受管目录交付 `snapshot.json` 的接口。已核对源码依赖计算、manifest 约束和固定模块调用 |
| 测试 | 类型检查通过，任务路由集成测试 14 项通过。模拟验证两项查询、名单匹配、回执、去重和无效参数澄清，未执行真实 Job |

`.artifacts/local-baseline-554922a89642/query-tests.log` · [查询参数](../src/app/service-query-params.ts) · [副本和查询接口](../src/app/service-queries.ts)

## 与 028 的差异及状态

| Provenance | 结论 |
| --- | --- |
| Source Provenance | **本地基线已闭环。** 新 commit 和源归档可定位。028 历史基础 bundle 的完整构建输入仍缺失 |
| Build Provenance | **本地新产物已闭环。** 新提交、构建环境和逐文件摘要已关联。历史运行目录入口仍保持 `9fe797ab8c433bcd6cecfa2fd8d416729b6d485831523bdd26cbc9dd6ea07210` |
| Runtime Provenance | **未闭环。** LaunchAgent 仍为 PID `<pid>`，运行实例的加载时哈希及实时 Job 注册证据仍待补齐 |

027 的锁单汇总与配置 Mix 两个快照保留原位，manifest 摘要均与 027 一致。本轮未部署、重启、改生产配置、执行真实 Job 或刷新数据。等待评审。[027 快照证据](027-production-query-readiness-recheck.md) · [028 运行实例证据](028-runtime-build-provenance-closure.md)
