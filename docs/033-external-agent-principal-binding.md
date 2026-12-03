# External Agent → Human Principal 身份绑定实现记录

> 工作区实现记录（2026-12-03）。代码和合成测试已加入当前工作区，尚未提交/推送。真实发送方身份、生产配置和部署均未验收；**没有配置任何真实绑定**。

## 决策与授权边界

采用 **External Agent Actor → 可信身份绑定 → Human Principal → 现有 Human Allowlist**。

- 不创建 External Agent Permission、Role、Grant 或 Job ACL。绑定只回答“这个可信来源 Actor 对应哪个同 Source Principal”，本身不授予权限。
- 人类与外部身份最终都调用现有 `allowedSender(settings, principal)`。Principal 必须已在该 Source 的 `allowed` 列表；原有 Job Registry、参数 Schema、审批、执行器、副本校验和执行前复核不变。
- 保留真实 `Trigger.actor` 和 `human: false`。Principal 单独保存于策略 basis / Job 决策记录；不伪造 Human Actor，不让消息正文或 `meta` 选择 Principal。
- 映射被移除或 Principal 从人工名单撤销后，策略复核或 Job 执行前复核拒绝。未知、缺失、矛盾或不唯一的身份材料不解析 Principal，默认 DENY。
- 未映射的非人类显式 Job 尝试会在 Intake fanout/Eval 前被消费并拒绝；已有通用 `bots` 规则不因此变成人工白名单授权。非 Job 消息仍沿原机器消息准入规则处理。

## 绑定契约

Feishu Source Policy 的可选 `identityBindings` 行包含：

| 字段 | 含义 | 必须与 |
| --- | --- | --- |
| `tenantKey` | 发送方租户 | Trigger `identityProvenance.tenantKey` |
| `appId` | 发送方 App ID | `identityProvenance.senderAppId` |
| `openId` | 发送方 Open ID | `identityProvenance.id`，且 `idType === 'open_id'` 和 `actor.id` |
| `identityNamespace` | Open ID 所属命名空间 | `identityProvenance.identityNamespace` |
| `connectorAppId` | 接收侧 Connector App ID | `identityProvenance.connector.appId`，不是发送方 App |
| `principalId` | 同一 Feishu Source 中的人工 Principal open_id | 现有 `allowed` 列表，经 `allowedSender` 检查 |

五项身份/连接字段都要求 provenance 中实际存在且精确相等。重复的五元组配置无效。Actor 与 provenance ID 冲突、ID 类型不是 Open ID、身份字段不完整、任一租户/App/命名空间/接收 Connector 不匹配或没有唯一映射时不绑定。显示名、正文、引用、附件、任意 `meta` 值均不作为身份材料。

目前实时 `realtimeIdentity()` 仅提供 `sender_id` 及接收 Connector 字段，不提供发送方租户、发送方 App 或 namespace，因此不能匹配。历史及订阅线程适配器只会从其输入实际存在时保留可选 `tenant_key`、`app_id`、`identity_namespace`；没有证据证明飞书会为目标消息提供这些字段。`subscription_thread` 的 Open ID 类型不明时也会被拒绝。此设计不以接收方 App ID 填补发送方 App ID。

## 代码路径

1. `src/sources/feishu.ts` 在 Feishu Policy schema 和设置面板中声明身份映射字段，默认不生成任何绑定。
2. `src/sources/feishu-trigger.ts` / `src/sources/feishu-read.ts` 只保留适配输入确实包含的可选身份字段；实时路径不推测或补齐。
3. `src/policy.ts::resolvePrincipal` 只做可信匹配；`principalForTrigger` 为人工 Actor 原样返回自身，外部 Actor 仅在绑定完整时返回映射 Principal。
4. `settingsPolicy` 对已绑定外部 Actor 仅在已监听且 addressed 时使用该 Principal 调用同一 `allowedSender`。Mandate 保存真实 Actor、Principal 和所用 binding；后续策略复核检查 binding 仍存在且 Principal 仍在人工白名单中。
5. `src/core/intake.ts` 将 addressed Trigger 交给既有 Job router 预检；外部显式 Job 在 fanout/Eval 前被消费。`BusinessJobRoute` 用同一 `allowedSender` 校验入队权限，并在 Handler 执行前重新解析映射、白名单和 Source。
6. `TaskDecisionRecord.identityAuthorization` 分别记录原始 `actor`、解析的 `principal`、解析状态和命中的绑定（如有）。身份拒绝没有伪造成 Human 身份。

除 `ServiceQueries` 现有 fast path 外，`BusinessJobs` 中仅真人可触发的生产刷新防线未被放宽；审批要求和执行安全未改变。身份映射不会绕过这些既有 Job 特定限制。

## 合成验收

以下用例使用合成 Trigger / provenance、测试宿主和 mock 查询执行器，不连真实飞书、不跑生产查询、不修改 mashang-service：

- 精确完整绑定映射到已列入人工名单的 Principal：一个只读查询恰好执行一次；审计同时保留外部 Actor 和人工 Principal。
- 缺 Tenant / sender App / namespace、Actor 与 provenance 冲突、错误 ID 类型、租户/App/接收 Connector 不匹配：不执行查询。
- 正文追加伪造 Principal：不能改变解析身份，严格请求解析拒绝无效命令。
- 删除映射、撤销 Principal 白名单：分别由策略 Mandate 复核和排队 Job 的执行前检查拒绝。
- 原 Human Allowlist 行为、普通 bot 行为及既有 Job 路由由原有回归测试覆盖。

验证结果：`pnpm typecheck` 通过；`pnpm test` 为 71 个测试文件通过、1 个跳过，1360 项通过、1 项跳过；`pnpm build` 完成。此前历史测试 `docs/025` 是以 `human: true` 直接把发送者放入白名单的模拟，**不等同于本次绑定验收**。

## 未完成与上线门槛

- 没有生产身份四元组、事件样本或平台字段语义证据；没有真实身份绑定行。
- 没有真实 IMM 群、生产 Connector、部署版本或接收应用绑定证据；没有连接真实 Feishu / Service。
- 代码机制的合成测试不代表外部主体已经可信，也不构成生产授权。
- 在任何真实绑定前，需由授权方核实 Tenant、发送 App、Open ID、namespace、接收 Connector App，并验证实时/历史/Thread 路径都能提供对应 provenance。任一缺失都保持 DENY。

相关历史：[021 现状调查](021-external-agent-authorization-current-state.md) · [022 原设计稿（已取代）](022-external-agent-authorization-design.md) · [023 证据核验](023-external-agent-authorization-evidence-verification.md) · [024 验收方案](024-external-agent-authorization-acceptance-plan.md) · [025 历史人工名单模拟](025-external-agent-readonly-job-grant.md)
