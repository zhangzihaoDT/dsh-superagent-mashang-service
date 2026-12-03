# 022 Phase 4-B External Agent Authorization 设计（历史稿）

> **已被当前决策取代。** 本文保留 2026-12-03 的原始草稿，尤其是独立 External Agent Grant / Job Permission 的部分；这些不再是实施方案。当前设计与边界见 `docs/033-external-agent-principal-binding.md`。当前实现不创建 External Agent Permission、Role 或 Job ACL。

状态为待评审。适用于 `dsh-superagent-mashang-service`。本阶段交付架构设计，详见 [021 现状调查](021-external-agent-authorization-current-state.md) 和 [020 只读 Job 验收](020-fast-path-expansion-v1-acceptance.md)。

## 目标架构

```mermaid
flowchart LR
  A["A 企业豆包工作伙伴（皮夹克）"] --> IMM["飞书跨租户群 IMM"]
  IMM --> F["B 企业 LLM-chatbot（Service Recipient）"]
  F --> B["B 企业接收连接器 → dsh-superagent-mashang-service"]
  B --> I["可信发送者解析及 Trigger 去重"]
  I -->|人工| H["现有人工准入及白名单"]
  I -->|外部 Agent 或机器 Job 请求| G["专用授权入口"]
  P["B 企业受控租户、身份、Source、Job 授权"] --> G
  G -->|拒绝| D["终止并记录审计"]
  G -->|通过| Q["Service V1 参数校验 → 持久化查询 Effect"]
  Q --> R["执行前复核 → 现有 ServiceQueries"]
  R --> S["登记只读副本 → 固定 Job → 校验回执"]
  S --> O["结果封套 → Outbox → LLM-chatbot 回复皮夹克原线程"]
  G -.-> L["关联审计"]
  Q -.-> L
  R -.-> L
  O -.-> L
```

## 身份、租户与授权模型

| 身份层次 | 本次 PoC 定义 |
| --- | --- |
| 消息发送方 / External Agent Principal | A 企业的豆包工作伙伴，在 IMM 的机器人身份为 **皮夹克**。由 B 企业核实身份并授予指定 Business Job 权限。 |
| 消息接收方 / Service Recipient | **LLM-chatbot**，B 企业在 IMM 的接收机器人，对应 `dsh-superagent-mashang-service`。 |
| 接收连接器 | B 企业接收飞书平台事件的受控实例，记录独立的 `ingressId`，并校验其接收应用绑定。 |
| 群聊 Source | 飞书跨租户群 IMM，以 DSH Source 实例及固定 `chatId` 标识。 |

| 待核实字段 | 状态与归属 |
| --- | --- |
| A 企业 Tenant ID（`tenantKey`） | UNVERIFIED |
| 皮夹克 App ID（`appId`） | UNVERIFIED |
| 皮夹克 Open ID（`openId`） | UNVERIFIED |
| 皮夹克 Open ID 命名空间（`identityNamespace`） | UNVERIFIED |
| 此前识别的 LLM-chatbot Open ID `<BOT_OPEN_ID_B>`、App ID `<APP_ID_B>` | UNVERIFIED，待以可信平台证据重新核验接收侧归属和命名空间。这两个值禁止用于构造皮夹克主体。 |
| B 企业接收连接器、LLM-chatbot 接收应用绑定、IMM Source 实例及固定 `chatId` | UNVERIFIED，待实施阶段核实。 |

| 实体 | 最小建模 |
| --- | --- |
| External Tenant | A 企业，以可信平台 Tenant ID 隔离租户。PoC 在主体中保存租户字段。 |
| External Agent | 皮夹克是独立主体，内部 `agentId` 关联发送方租户、App ID、Open ID 和 Open ID 的接收/解析命名空间。显示名称只用于管理和审计。 |
| Service Recipient | B 企业 LLM-chatbot，接收应用身份与 B 企业服务绑定，独立于发送主体。 |
| Source Binding | 精确匹配 Source 实例、IMM 固定 `chatId`、B 企业接收连接器与 LLM-chatbot 接收应用。要求群聊、真实 @ LLM-chatbot、命中具体群配置行。 |
| Capability Grant | B 企业向 A 企业皮夹克发放的版本化授权，绑定 B 企业服务、LLM-chatbot 和 IMM；记录启用状态和管理变更。PoC 使用受控服务配置。 |
| Job Permission | 授权内显式 Job 列表与服务端固定只读集合取交集。未知 Job、新增 Job、刷新和 CPCA 默认拒绝。 |
| Authorization Audit | 独立结构化授权事件，关联现有 Trigger、路由、回执和投递记录。包括拒绝与撤权后的执行前复查。 |

```ts
// 仅表示 A 企业的皮夹克。身份字段均须由可信平台证据确认。
type FeishuAgentPrincipal = {
  kind: 'external-agent'
  tenantKey: string
  appId: string
  openId: string
  identityNamespace: string
}

type ExternalAgentGrant = {
  grantId: string
  revision: number
  enabled: boolean
  agentId: string
  principal: FeishuAgentPrincipal
  binding: {
    sourceId: string
    ingressId: string
    chatId: string
    recipientAppId: string // 经核验的 LLM-chatbot 接收应用标识
  }
  service: 'dsh-superagent-mashang-service'
  jobs: ('order-config-mix' | 'launch-lock-summary')[]
}
```

身份材料来自现有可信飞书连接器所取得的平台事件或经授权的平台查询。字段不齐时，只允许使用同一命名空间、经平台证据验证的唯一绑定关系补齐，保留证据来源和版本。皮夹克的租户、App ID、Open ID 或命名空间任一项仍为 UNVERIFIED 时拒绝请求。配置内填写预期身份本身不能证明消息发件人。消息正文、群别名、显示名、转发引用及接收应用凭据均不能补齐发送者身份。映射缺失或歧义、租户不匹配、连接器来源不可信，全部拒绝。精确比较平台标识，并按 B 服务和接收连接器隔离；相同显示名或其他租户中的同名 Agent 无继承权限。

## 调用时序

```mermaid
sequenceDiagram
  participant A as 皮夹克（External Agent）
  participant M as IMM 跨租户群
  participant F as LLM-chatbot / B 企业接收连接器
  participant I as Intake 与授权入口
  participant E as 持久化查询 Effect
  participant Q as ServiceQueries
  participant O as Outbox
  A->>M: 真实 @ LLM-chatbot /job ID JSON
  M->>F: 飞书平台投递事件
  F->>I: 真实发送者证据、接收应用与连接器身份、原消息地址
  I->>I: Trigger 去重并解析真实发送方
  I->>I: 校验 A 企业租户及获准的皮夹克身份
  I->>I: 校验 IMM Source、LLM-chatbot 接收绑定及 Job 权限
  I->>I: 授权通过后校验 Service V1 参数
  alt 未授权或参数无效
    I->>I: 持久化拒绝，终止路由
  else 授权与参数通过
    I->>E: 持久化授权决策和验证后的查询
    E->>E: 复查当前授权、原命令和参数
    alt 权限已变更
      E->>E: 标记拒绝
    else 权限有效
      E->>Q: 固定 QueryCommand 与 Trigger ID
      Q->>Q: 校验登记只读副本
      Q->>Q: 执行固定只读 Job 并校验 Service 回执
      Q-->>E: 受控运行回执
      E->>O: 白名单结果字段及原消息地址
      O->>O: 投递前复核授权与回复目的地
      O-->>F: 按原消息地址和幂等键投递
      F-->>M: 以 LLM-chatbot 回复皮夹克原始消息所在 Thread
    end
  end
```

## 最小改造与兼容性

| 位置 | 拟改动 |
| --- | --- |
| `sources/feishu-trigger.ts`、`sources/feishu-loops.ts` | 分别归一化真实发送方证据、接收应用和接收连接器，并保留真实消息类型。保留 `human: false`。实时、历史、话题来源只有达到同等证据要求才具备执行资格。 |
| `policy.ts`、`sources/registry.ts` | 添加默认空授权及严格 schema。校验精确绑定和只读 Job 集合。授权更新有版本与操作者记录，由 B 企业管理权限控制。 |
| `core/intake.ts`、`core/part.ts`、`app/runtime.ts` | 在 Source 过滤、Trigger 持久化之后、Ticket fanout 和 Eval 之前接专用终止路由；Source 过滤结果也关联拒绝审计。在 IMM 消费机器消息，在其他 Source 消费已识别的外部主体请求和飞书机器显式 Job 尝试。已有非 IMM、非 Job 的机器人上下文沿用既有规则。 |
| `app/business-job-route.ts`、`app/effects.ts` | 使用只接收 `QueryCommand` 的外部查询 Effect，复用 `ServiceQueries.run`。Effect 记录授权版本和原 Trigger，并在运行前重新解析原命令、对比负载和验证当前策略。外部授权记录不产生人工 Mandate 或通用 Worker 权限。 |
| `app/outbox.ts`、飞书回复适配及 KV 审计 | 使用已有 Outbox 幂等和原消息回复，外部回执携带授权引用，用于发送前复核。补充外部授权事件，保留原有人工 Decision、路由与回执格式。 |

语法仅接受完整的一条 `/job <id> <JSON 对象>`。要求独立纯文本和经验证的 @，拒绝多命令、自然语言补充、重复键、未知字段、附件和转发。参数从现有 `explicitQuery` 校验，Job 必须属于固定只读集合。数据源、快照路径、模块、argv、文件和回复目标均由服务决定。外部路由本身无 Shell、OpenCode、文件或刷新接口；受管 runner 只按现有机制读取登记通过的副本并调用固定查询模块。

旧 Trigger、旧 Effect 和人工配置缺少外部字段时照常恢复，其身份不会被提升。实时事件和补读使用同一消息去重键。首次看到证据不全的消息时保留审计并终止，该消息后续副本不重新执行。此取舍优先保证去重和拒绝语义；开启前须验证实际消息渠道的证据覆盖率。

## 权限矩阵

| 主体与 Source | 请求 | 决策 |
| --- | --- | --- |
| 已授权皮夹克，IMM | `order-config-mix`，显式单 Job 且参数有效 | ALLOW，继续副本校验 |
| 已授权皮夹克，IMM | `launch-lock-summary`，显式单 Job 且参数有效 | ALLOW，继续副本校验 |
| 已授权皮夹克，IMM | `data-refresh-daily`、`data-refresh-order-data`、`data-refresh-config-attribute`、`data-refresh-lock-attribution`、`update-tp-and-mix-ways-dataset` | DENY |
| 已授权皮夹克，IMM | 其他 Job、CPCA、Shell、OpenCode、文件、自然语言或多 Job 请求 | DENY |
| 未授权机器人，IMM | 两个只读 Job 中任一个 | DENY |
| 同名冒用者，IMM | 两个只读 Job 中任一个 | DENY |
| 皮夹克，其他群、私聊或非授权 Source | 两个只读 Job 中任一个 | DENY |
| 皮夹克，IMM，任一发送方身份字段尚未核实 | 两个只读 Job 中任一个 | DENY |
| LLM-chatbot 被呈报为外部调用方 | 两个只读 Job 中任一个 | DENY |
| 原授权人工调用者 | 原有显式、自然语言及审批入口 | 保持原行为 |

## 审计、异常及交付

- 以持久化 `triggerId` 作为关联主键。外部封套的 `request_id` 由服务从该键派生，禁止用正文提供的值作去重键。分别记录 External Agent（皮夹克真实发送方的租户、App ID、Open ID、命名空间及证据类型）、Service Recipient（LLM-chatbot 及接收应用标识）、接收连接器 `ingressId`、IMM Source 与 `chatId`、原始 `message_id`、Trigger ID、授权版本、Business Job、阶段、结果码和时间。拒绝记录中的缺失身份字段标记为 UNVERIFIED。执行后关联 `run_id`（内部 `runId`）、Service 回执、快照版本、依赖哈希及 Outbox 投递状态。记录访问沿用宿主管理权限，日志避免凭据和原始业务数据。
- 授权记录与 Effect 入队原子持久化。失败或撤销保留审计。身份、Source 或 Job 拒绝使用通用状态，具体原因仅在内部可见。无可信回执地址时静默终止。参数错误可向已授权主体回传语法提示。副本缺失、校验失败、运行中断和超时使用有限状态回执；无需刷新或转入其他路由。
- 结果封套包含 `request_id`、`job`、`status`、`run_id`、适用的数据截止及经跨租户发布审批的结构化聚合结果。屏蔽内部路径、原始行、堆栈、凭据和诊断输出。IMM 群成员可见线程回执，正式开放前审批群受众和两个 Job 的输出字段。由 LLM-chatbot 回复皮夹克原始消息所在的 IMM Thread，目标来自可信入站地址。拒绝正文指定的回复目的地。
- 重投共用 Trigger ID、查询运行记录及 Outbox 幂等键。只有开始标记而缺少可信回执时沿用中断状态，禁止隐式补跑。撤权在调度及投递前分别检查；已启动查询尽可能取消并抑制未发出结果。在途外部投递及已发布消息无法靠本地撤权收回。

## 测试方案

1. 用脱敏或合成事件覆盖实时、历史和话题解析，分别验证皮夹克发送主体、LLM-chatbot 接收应用、B 企业连接器与 IMM 群绑定，以及本机器人过滤、真实提及和文本类型。覆盖交换收发身份、把 LLM-chatbot 当作外部调用主体、其他企业同名机器人、伪造发送者字段或正文、映射歧义。逐项测试皮夹克 Tenant ID、App ID、Open ID 或命名空间未核实均 DENY；更换接收应用、连接器或群也必须 DENY。
2. 以权限矩阵为数据驱动用例，从 Runtime 正常入口提交。两个 ALLOW 都必须命中模拟查询入口一次。所有 DENY 验证零查询、零刷新、零 Worker、零模型、零 Shell/OpenCode/文件工具调用；含已订阅的 IMM 线程以防 fanout。
3. 用临时合成登记副本和执行替身覆盖参数重复键、额外字段、多条命令、错误快照版本、缺少依赖及内容校验失败。用 spy 验证失败时固定业务模块未启动。
4. 覆盖同消息多路径重放、重启恢复、Effect 排队期间撤权、回执待发送时撤权、Outbox 重试和审计关联。首见低证据后收到重复事件仍只留一次路由终态。验证旧人工请求及在途人工 Effect 兼容。
5. 本轮为设计交付。后续授权验收使用模拟业务入口和模拟 Outbox，所有用例禁止读取生产数据或调用真实业务。

## 实施计划与风险

| 阶段 | 工作与退出条件 |
| --- | --- |
| 0. 证据核验 | 确认生产部署版本与两项 Job 注册。分别核实皮夹克的 A 企业 Tenant ID、App ID、Open ID 和命名空间，以及 LLM-chatbot 接收应用的归属与命名空间、B 企业连接器、IMM Source 和固定群 ID。检查实时、历史及话题补读的脱敏证据。任一必要字段未核实均维持拒绝。 |
| 1. 隔离实现 | 获准后实现最小接口、专用 Effect、受控配置和审计。默认零授权。本地通过矩阵与现有回归测试。 |
| 2. PoC 权限验收 | 使用脱敏回放或获准的测试 Source，验证两个 ALLOW 到模拟执行入口及全部 DENY。验证撤权和跨租户回执字段。 |
| 3. 受控启用 | 单独批准部署、固定 IMM 配置和群可见结果后，由 B 企业启用皮夹克在 IMM 调用 LLM-chatbot 所接收的两个指定只读 Job 的授权。真实业务执行另行授权。 |

| 风险 | 控制与检查 |
| --- | --- |
| CLI 或补读丢失身份字段 | 验证三条入站路径的证据覆盖；材料不足默认拒绝。记录拒绝原因与首见事件来源。 |
| 通用监听规则或共享线程扩大权限 | 精确比较绑定，外部请求在 fanout/Eval 之前终止；测试其他群、私聊和已有 Ticket。 |
| 注册扩张、篡改参数或副本失效 | 双重 Job 许可、效果执行前复核、固定模块及副本校验；缺数据时终止。 |
| IMM 群成员变更或公开诊断信息 | 审批群受众、固定结果字段和投递前复核；可疑变更时撤权。 |
| 旧版本丢失待处理的外部 Effect | 优先配置撤权，清理确认终态后再回退二进制。验证人工队列和历史审计可读。 |

## 回滚

B 企业禁用或删除该授权即可撤销新请求。在 Effect 领取及发送前按当前策略复核，待执行任务与待发送回执标记终止并保留审计。已启动查询尝试取消，保留其运行记录。若需退回旧部署，先让支持外部 Effect 的版本完成终态清理，确认没有待执行或待投递的外部任务，再按现有部署流程回退。空授权是默认安全状态，人工授权继续走原路径。
