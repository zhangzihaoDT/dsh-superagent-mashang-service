# 021 External Agent Authorization 现状调查

> 历史调查基线：本文原针对 `7285095` 编写。当前工作区已加入身份绑定实现，详见 `docs/033-external-agent-principal-binding.md`。本文保留原始现状调查；不代表生产配置或部署已验收。

## 当前工作区补充（2026-12-03）

已实现通用的 Feishu Actor → 同 Source Human Principal 解析。入站 `ActorRef` 与 `human` 标记不改写；完整且精确匹配的可信 provenance 才可解析 Principal，之后仍由 `allowedSender(settings, principal)` 判断。`BusinessJobRoute` 在 Intake fanout/Eval 前消费外部显式 Job 尝试，并在入队与执行时复核映射和人工白名单。映射本身不授予 Job 权限。

实时 Feishu provenance 当前只有发送者 ID 及接收连接器信息，缺发送方 Tenant、App 和身份 namespace；历史/Thread 路径也只会保留平台响应确实提供的可选字段。仓库没有配置任何真实绑定。因此此改动提供机制和合成测试，**不证明或启用任何真实外部主体**。旧 021 描述是实现前状态；新的实现边界见 `docs/033-external-agent-principal-binding.md`。

调查日期为 2026-12-03。范围为本地 `v0.2.0`（`ef6633f`）、调查时 HEAD（`7285095`）及工作区源码。仓库根目录及其上一级未发现 `AGENTS.md`。调查沿用仓库 README、[002 Authorization](002-authorization.md)、[007 Architecture](007-architecture.md)、[013 Business Jobs](013-business-jobs.md)、[015 Task Plans](015-task-plans.md) 和 [020 Fast Path 验收](020-fast-path-expansion-v1-acceptance.md)。

## 结论

当前授权无法通过配置向外部机器人发放独立的只读 Job 权限。跨租户消息与 ACK 是已提供的通信验证，Job 授权仍需要显式的身份和策略入口。原始标签中没有本阶段两个 Job 的路由注册。当前源码已有注册，[020](020-fast-path-expansion-v1-acceptance.md) 记录了后续生产验收。本次未检查线上部署版本或读取实际 IMM 事件；后续设计见 022，证据核验见 023，均未将本文升级为已批准方案。

## 当前调用链

```mermaid
flowchart TD
  F["飞书实时 Watch / 群历史 / 话题补读"] --> N["Feishu Trigger 归一化"]
  N --> I["SourceContext → Runtime → Passes → Engine Intake"]
  I --> S["trigger.id 去重及 Source scope"]
  S -->|未监听| D["保存 filtered disposition"]
  S -->|已监听| H{"human 且 addressed?"}
  H -->|是| G["Policy 显式准入"]
  G -->|显式 Job 命中| J["BusinessJobRoute 校验人工白名单及参数"]
  H -->|否| E["订阅上下文 / Eval 准入"]
  G -->|未命中| E
  J -->|通过| Q["Decision / 路由记录 / 持久化 Effect"]
  Q --> V["执行前重验"]
  V --> R["ServiceQueries：只读副本及固定查询"]
  V --> W["BusinessJobs / CPCA：各自固定执行器"]
  R --> O["运行回执 → Outbox → 飞书原消息"]
  W --> O
```

| 调查项 | 当前实现与定位 |
| --- | --- |
| 飞书身份和事件 | 实时 Watch、群历史和话题补读都进入 `feishuTrigger`。Trigger 保存单一 `actor.id`，并根据 `sender_type` 生成 `human`。群历史使用 `sender.id`，话题补读优先用 `open_bot_id`。当前 Trigger 无可用于校验发送方租户、App ID、Open ID 三元组的统一证据。传给适配器的本服务 bot/app 标识用于自消息过滤和 @ 匹配。[消息循环](../src/sources/feishu-loops.ts) · [归一化](../src/sources/feishu-trigger.ts) |
| Source 与群聊 | `SourceRegistry.scope` 按登记 Source 解析配置。飞书将固定 `chatId` 映射至群配置行，并另有私聊、其他群规则。通用 `listened` 可以覆盖其他群，因此单靠它无法证明是 IMM。[Source Registry](../src/sources/registry.ts) · [飞书 scope](../src/sources/feishu.ts) |
| 人工白名单及机器人阻断 | `allowedSender` 查 Source 的 `allowed`。Intake 的显式快速入口要求 `human && addressed`；`standaloneText` 再要求真人独立消息；`BusinessJobRoute.authorized` 复核 Source 与人工白名单。通用 `bots` 仅提供 inferred 准入资格。监听范围内的机器人还可能先作为订阅 Ticket 的上下文进入 fanout，因此改造需覆盖这条路径。[Intake](../src/core/intake.ts) · [策略](../src/policy.ts) · [独立消息](../src/app/cpca-intent.ts) |
| 命令与 Registry | `BusinessJobRoute.explicit` 解析 `/job` 或 `run`，只读查询由 `SERVICE_QUERY_IDS` 和 V1 schema 定义；刷新由 `BUSINESS_JOBS` 及其审批属性定义；CPCA 单独注册。自然语言选 Job 经过 Task Planning。[Job 路由](../src/app/business-job-route.ts) · [参数与只读 ID](../src/app/service-query-params.ts) · [刷新 Registry](../src/app/business-jobs.ts) · [Task Plans](../src/app/task-plans.ts) |
| 执行分流 | 只读进 `ServiceQueries.run`，验证受管项目、用 `copyOnly: true` 准备登记副本、检查 manifest 和受管能力，再调用固定模块和校验 Service 回执。刷新进 `BusinessJobs.executeTrigger`，使用独立人工授权、固定 Job、审批和请求恢复逻辑。CPCA 有独立编排器。[查询](../src/app/service-queries.ts) · [刷新](../src/app/business-jobs.ts) |
| 去重与审计 | 飞书消息 ID 派生 Trigger ID，Intake 在 scope 与路由前去重。Decision、KV 路由记录及 Effect 关联 Trigger。只读 `runId` 由 Trigger ID 派生，独占 `started` 标记与持久化结果用于恢复；刷新使用 `fast-path:<trigger.id>` 请求键。Outbox 原子登记回执和投递 Effect，飞书回复使用持久化幂等键。现有各层编号需关联，外部授权拒绝需新增结构化记录。[Trigger](../src/sources/feishu-trigger.ts) · [Effect](../src/app/effects.ts) · [查询回执](../src/app/service-queries.ts) · [Outbox](../src/app/outbox.ts) · [飞书回复](../src/sources/feishu-channel.ts) |

前一轮在当前工作区运行 `tests/policy.spec.ts`、`tests/task-plans.spec.ts` 和 `tests/sources.spec.ts`，共 413 项通过；查询路由测试使用替身。该结果是现有行为的回归基线。外部身份字段、拒绝分支及授权撤销须按 022 设计（后续草稿，待评审）单独验收。
