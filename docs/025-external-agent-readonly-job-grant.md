# Phase 4-C.1 · IMM 现有人工白名单与 Job 模拟验收

> 历史记录：本文模拟的是当时将外部主体作为 Feishu `human` 并直接加入人工名单的路径；它没有验证可信外部身份绑定，不能作为该身份机制证据。当前设计取代了这一路径，见 `docs/033-external-agent-principal-binding.md`。敏感 ID 已替换为占位符。

2026-12-03 · 两项只读 Job 的本地模拟 **PASS**。按最新范围复用人工入口。本机现有名单已包含皮夹克，最小配置变更为零。现行权限覆盖的范围超过两项只读 Job。

## 身份与配置

| 角色 | IMM 历史证据 |
| --- | --- |
| A 企业调用方皮夹克 | Open ID `<OPEN_ID_A>`，租户 `<TENANT_A>`，类型 `open_id`，`sender_type=user` |
| B 企业接收方 LLM-chatbot | App ID `<APP_ID_B>`，IMM Bot Open ID `<BOT_OPEN_ID_B>`，租户 `<TENANT_B>` |

本机 LaunchAgent 处于 running，指向安装版本为 0.2.1-rc.3 的 DSH 宿主。prototype 声明 0.2.0，HEAD 为 `728509587c9d629d21d14d72a229104ec0952803`。相邻 mashang-service HEAD 为 `57fbb4878d1e57b8a18372dc9e7f8988d3a18326`。生产构建、注册表和名单尚未经独立核实。

本机 SQLite 设置修订 14 的 Feishu 人工名单有 7 项，皮夹克已列入。Feishu 已启用，IMM 群 `<IMM_CHAT_ID>` 采用提及监听，私聊开启，同时配置了另一群，未配置群的监听为 `none`。人工白名单是 Feishu Source 级别，按 actor ID 匹配。在已监听范围内，分类为 `human` 且明确对机器人发出的请求具备显式入口。实时 CLI schema 缺少发送方 `tenant_key`，因此该入口的验收只证明当前名单匹配行为，完整应用命名空间及逐消息租户身份尚未核实。[历史证据](023-external-agent-authorization-evidence-verification.md) · [人工策略](../src/policy.ts) · [Source 监听范围](../src/sources/feishu.ts)

## 实现与权限边界

两条显式命令复用已有 Job 解析、参数 schema、排队和执行前白名单复核，最终进入 `ServiceQueries.run`。正式执行在现有受管副本准备步骤使用 `copyOnly: true`。

```text
/job order-config-mix {"generation":"LS8","dimension":"seat_count"}
/job launch-lock-summary {"generation":"LS9"}
```

现行人工入口同样允许注册表中标为 `approval: none` 的五项写入 Job，分别为 `data-refresh-daily`、`data-refresh-order-data`、`data-refresh-config-attribute`、`data-refresh-lock-attribution` 和 `update-tp-and-mix-ways-dataset`。这五项的入口权限由代码核查确认，其中订单刷新用 stub 验证了分发。普通任务可进入 Native 候选流程，经现有决策接受后启动 Worker。模拟覆盖了 Worker 派发，未验证 Shell、OpenCode 或本地文件操作的有效能力。请按该实例的 Worker 沙箱和工具配置评估下游权限。[业务路由](../src/app/business-job-route.ts) · [Job 注册表](../src/app/business-jobs.ts) · [受管查询](../src/app/service-queries.ts) · [入站分发](../src/core/intake.ts)

## 隔离模拟结果

使用临时 SQLite、测试 Feishu 客户端、受控路由模型及 mock runner。现有真实 settings 只读核查。测试制作了等效的 IMM 提及、私聊和白名单配置。

| 场景 | 结果 |
| --- | --- |
| 皮夹克在 IMM 提及机器人并请求两项只读 Job | 两项均进入 mock ServiceQueries，分别生成对应消息回执。重复 Trigger 仅执行一次，无 Ticket |
| 参数缺失、未监听群、未列名 bot、正文伪造发送者 | 均未调用查询 runner，参数缺失进入澄清 |
| 原有人工白名单操作者 | 按现有路径进入 mock 查询 |
| 皮夹克私聊发出查询 | 进入 mock 查询，确认权限可超出 IMM |
| 皮夹克请求订单刷新 | 进入 mock BusinessJobs，确认写入路由可达 |
| 皮夹克发送一般任务 | 进入 Native 候选，经模拟接受后派发到 fake Worker |

相关集成测试文件共 15 项通过。查询、刷新、模型和派发使用测试替身。旧矩阵中写入和通用入口必须拒绝的断言属于入口隔离方案，现有人工白名单机制不具备该限制。[模拟测试](../tests/task-plans.spec.ts)

## 生产核对、撤销与回滚

本机已有许可，无配置上线步骤。目标实例若准备复用该入口，先只读核对生产构建、两项 Job 可用性、IMM 监听、白名单和权限范围。若同一条名单记录已存在，沿用现有记录。若名单缺失，添加会同时授予人工入口的广泛能力，需单独审批该范围。任何生产真查询需另行批准。

撤销人工名单记录会同时影响该主体的显式 Job 和人工任务入口。若名单来源为群成员同步，应复查同步后是否重新加入，并核对已排队任务及现有 Ticket。人工名单路径下无法独立撤销单个 Job。回滚测试变更可移除对应的模拟用例和报告，生产配置无本轮改动可回滚。
