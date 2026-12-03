# 023 · Phase 4-B.1 External Agent Authorization Evidence Verification

> 生产证据核验仍为 **BLOCKED**。原核验基于 `7285095`；其后已加入默认无绑定的通用机制，见 `docs/033-external-agent-principal-binding.md`。敏感 ID 已替换为占位符。

核验日期为 2026-12-03。范围为本地源码、现有归档中与指定对象匹配的元数据，以及本机服务管理元数据。

## 1. 执行摘要

**BLOCKED。** 当前证据无法证明两条指定 IMM 消息的真实发送方，也无法为 A 企业皮夹克构造可信的 `tenantKey + appId + openId + identityNamespace`。当前代码在三条入站路径中只保留单一发送者 ID，取值规则不同。固定群范围在源码中可表达，生产 IMM 与连接器、接收应用的实际绑定仍待证明。暂缓外部授权的隔离实现和 Phase 4-B.2 验收执行。第 12 节仅交付模拟验收设计。

**证据标记**。高指明可直接核对源码、Git、指定归档字段或系统返回值，结论限于该证据覆盖范围。中指历史验收或用户提供的已定位线索，不能据此验证当前部署或平台身份。无指未取得所需证据。可信度表中 VERIFIED 表示被核验对象得到直接验证，PARTIAL 表示只有部分所需证据，UNVERIFIED 表示尚未得到可信证据，UNSUPPORTED 表示已确认当前实现缺少相应能力。

## 2. 022 设计基线

[022 修订设计](022-external-agent-authorization-design.md) 是唯一身份关系基线。皮夹克是 A 企业豆包工作伙伴在 IMM 中的 External Agent Principal。LLM-chatbot 是 B 企业的 Service Recipient，DSH 是业务能力提供方。独立区分发送主体、接收应用、接收连接器与群 Source。授权须同时通过身份、Source 和 Job。通过后复用现有 Service V1 参数、副本校验和受管查询。角色定义按用户确认和 022 记录，等级中；平台身份取证结果见下文。[021 调查](021-external-agent-authorization-current-state.md) 用于定位现有链路。

## 3. 生产与本地版本核验

| 核查对象 | 生产环境 | 本地环境 | 证据与方法 | 状态 |
| --- | --- | --- | --- | --- |
| DSH 版本 | 当前生产包版本未取得 | `package.json` 声明 0.2.0。本机 LaunchAgent 显示 running | 读取 manifest 与 `launchctl print` 状态字段。服务存活证据等级高，仅覆盖本机 LaunchAgent；生产版本无证据 | UNVERIFIED |
| Commit / build | 缺运行产物到 commit 的可信映射 | HEAD `728509587c9d629d21d14d72a229104ec0952803`，标签 `v0.2.0^{commit}` 为 `ef6633f`。工作区有既有改动 | `git rev-parse HEAD`、解引用附注标签、`git status`，高 | UNVERIFIED |
| 飞书接收连接器 | 运行实例及 CLI 版本未知 | 实时调用受配置的 bot CLI，部署对象保存 CLI、App ID、Bot Open ID、品牌及名称 | [部署解析](../src/deployment.ts#L117) 与 [实时消费](../src/sources/feishu-loops.ts#L68) 静态追踪，高 | UNVERIFIED |
| `order-config-mix` | 有历史生产验收记录，当前注册未知 | 当前源码注册，基线标签源码无此 ID | [020 验收](020-fast-path-expansion-v1-acceptance.md) 中；[查询 ID](../src/app/service-query-params.ts#L5) 与标签 `git grep` 高 | PARTIAL |
| `launch-lock-summary` | 有历史生产验收记录，当前注册未知 | 当前源码注册，基线标签源码无此 ID | 同上，按对应 Job 分别核验 | PARTIAL |
| `ServiceQueries` | 当前运行产物未核实 | 显式查询进入 `ServiceQueries.run`，使用 `copyOnly: true` 并校验 manifest、固定模块及回执 | [路由](../src/app/business-job-route.ts#L135) · [执行与副本](../src/app/service-queries.ts#L185)，静态追踪，高 | PARTIAL |
| 人工白名单及授权入口 | 当前配置未核实 | 显式路由要求真人与 addressed，发送者按 Source 的 `allowed` 复核 | [Intake](../src/core/intake.ts#L23) · [Policy](../src/policy.ts#L119) · [Job Route](../src/app/business-job-route.ts#L164)，高 | PARTIAL |
| External Agent Authorization | 当前生产配置和构建未知 | 无独立外部授权入口和四元组 | 同上，静态追踪，高 | UNSUPPORTED（本地）；UNVERIFIED（生产） |

已按 [部署文档](006-deployment.md#user-launchd-service-macos) 查询 LaunchAgent。项目只读 `status` 命令的 `ps` 调用被沙箱拒绝，管理端状态未取得。仅凭本机服务存在、仓库路径、版本声明或过去验收无法比较当前生产配置与源码。未读取白名单成员、认证存储或业务数据。

## 4. 皮夹克真实发送方核验

| 目标字段 | 可观察候选与转换 | 平台及配置来源判断 | 三路径一致性与核验结果 |
| --- | --- | --- | --- |
| `tenantKey` | 当前三路适配均无写入 Trigger 的发送者租户字段。指定原始字段名未知 | 平台是否为两条消息提供发送方租户仍未知。当前无可信配置推导 | UNVERIFIED，缺事件原始发送者租户或平台唯一映射。源码结论高，实际值无 |
| `appId` | 实时只有 CLI `sender_id`；历史有 `sender.id`；话题有 `sender.id`。均未保留发送方 App ID 类型证据 | 本地 `bot(ctx).appId` 属于接收侧。前缀或群成员列表不足以证明发送 App | UNVERIFIED，缺发送方 App 归属及转换前后映射。源码高，实际值无 |
| `openId` | 实时 `sender_id`、历史 `sender.id`、话题优先 `sender.open_bot_id`。最终都进入 `actor.id` | 实时与话题经过 CLI；历史来自 API 响应经 CLI 取 data 后再适配。收端 `BotInfo.bot.open_id` 不能补齐发端 | UNVERIFIED，缺皮夹克平台 Open ID 与各路径字段语义证明。源码高，实际值无 |
| `identityNamespace` | 当前 schema、适配器及 Trigger 无独立 Open ID 命名空间，未见可信配置映射 | 需由平台给出 Open ID 的归属、作用域及观察应用上下文 | UNVERIFIED，不能依据显示名、`ou_` 前缀或接收凭据推断。源码高，实际值无 |

核验方法为逐项追踪 [实时/历史/话题适配](../src/sources/feishu-trigger.ts)、[话题反序列化](../src/sources/feishu-read.ts#L13) 和 [接收应用解析](../src/deployment.ts#L117)。缺原始样本和可信映射，无法构造 `FeishuAgentPrincipal`。源码可核对有哪些字段被保留，无法确认飞书平台实际向这两条消息返回过哪些字段。

## 5. Service Recipient Identity

| 核查项 | 证据、来源、方法 | 状态 |
| --- | --- | --- |
| LLM-chatbot 是 B 方接收机器人 | 用户确认及 022 架构角色，等级中。两条真实消息及部署未作独立验证 | PARTIAL |
| App ID | 此前线索 `<APP_ID_B>`。源码从配置指向的 CLI `auth status.appId` 获取接收 App ID；未取得该生产返回值。代码高，线索中 | UNVERIFIED |
| Open ID | 此前线索 `<BOT_OPEN_ID_B>`。源码从限定 bot 身份的 `/open-apis/bot/v3/info` 解析 `bot.open_id`；未取得生产返回值。代码高，线索中 | UNVERIFIED |
| B 企业 Tenant ID 与 Open ID namespace | [AuthStatus 和 BotInfo](../src/deployment.ts#L117) 无这两个字段。缺接收应用的租户与命名空间证明。代码高，实际值无 | UNVERIFIED |
| 接收连接器实例及服务绑定 | 源码校验 CLI bot ready、strict mode bot，并把 CLI、App ID、Bot Open ID 放入部署对象。当前生产实例 ID、版本及接收 App 绑定无证据。代码高 | UNVERIFIED |

上述 App/Open ID 线索仅供接收侧复核。配置的接收身份在 Trigger 层用于自消息过滤和 @ 目标比较，不能证明发送方是皮夹克。

## 6. IMM Source 核验

- 固定群 ID `<IMM_CHAT_ID>` 由任务提供，且与本地历史 QA 归档 `.artifacts/im-qa.PA7Gfq/evidence/target.json` 的 `chatId` 字段相符。通过精确值比较核对，归档字段等级高，群名及当前生产配置仍未独立核实。
- [SourceRegistry](../src/sources/registry.ts#L124) 按 Trigger Source 读取当前实例配置。[Feishu scope](../src/sources/feishu.ts#L54) 能以固定 `chatId` 命中特定配置行，另外可允许私聊和其他群。通用 `listened` 不能证明 IMM；外部授权应匹配精确群行、Source 实例、接收应用和连接器。源码高，生产绑定 UNVERIFIED。
- 别名或历史标签只用于显示。阅读 [receive 与名称刷新](../src/sources/feishu-loops.ts#L26) 和 scope 的比较字段，源码高。生产是否存在其他群、私聊、旧配置或别名 UNVERIFIED。历史 QA 目标记录不能证明现行授权行。

## 7. 三条入站路径字段对照

依据 [feishu-loops](../src/sources/feishu-loops.ts)、[feishu-trigger](../src/sources/feishu-trigger.ts)、[feishu-read](../src/sources/feishu-read.ts#L69) 和 [命令包装](../src/infra/commands.ts#L105) 逐字段静态追踪。下表是代码层证据，等级高。指定 IMM 消息的原始平台值与实际 CLI 版本均未取得。

| 检查项 | 实时 | 群历史以及原始 API Thread backfill | 订阅 Thread / 话题补读 |
| --- | --- | --- | --- |
| 输入边界 | CLI 消费 `im.message.receive_v1` 后的 JSON 行，不是平台原始封套。底层事件头未纳入 DSH schema | `GET /open-apis/im/v1/messages` 的 data items，经 CLI 及历史 schema | CLI `+threads-messages-list` 输出，经严格字段 schema；上下文读取本身不进入 Intake，订阅轮询显式适配后才入站 |
| 发送者字段 | CLI `sender_id` 和 `sender_type`（user/bot）；仅存 `actor.id` 和 `human` | 响应 `sender.id`；缺失可默认空串。只有 user 保留人类分类，其余归为 bot | 优先 `sender.open_bot_id`，缺少时用 `sender.id`。同样只区分 user 与非 user |
| 发送方租户、App/Open ID 类型及 namespace | 当前 schema 未保存；无法从单一 ID 验证 | 宽松 schema 可接收额外键，适配器只抽取 ID/type，未把额外身份凭证传入 Trigger | schema 只取 `id/name/open_bot_id/sender_type`；适配后无法恢复身份元组 |
| 接收应用、连接器 | `bot(ctx)` 传入接收 App ID、Bot Open ID 和显示名，以当前部署 CLI 启动；Trigger 无独立接收身份或连接器字段 | 调用使用当前部署的 bot CLI，适配调用传入同一套接收标识；历史消息未证明原始接收上下文 | 同一部署 bot CLI 拉取，路由可关联当前连接，但未保存消息级接收应用和连接器证据 |
| 真实 @ | 匹配 CLI `mentions[].id` 与接收标识。显示名仅在匹配成功后辅助剥离前缀 | 保留响应 mentions 或使用空数组，历史真实 @ 质量依赖 API 及字段命名空间 | 保留 CLI mentions 或空数组，实际 IMM @ 完整性未核实 |
| 群、消息、线程 | 接受 `chat_id/message_id`，保留可选 root/parent/thread；回复地址来自 chat/message | 检查 API 行的 chat_id，按 thread 扫描时同时检查 thread_id；保留原始消息 ID 与关系 | 先用原 Trigger 读取锚点，验证页面 Thread 和消息群，保留 reply message_id，缺 root 时用订阅 root 回退 |
| 外部授权适用性 | 当前 UNSUPPORTED | 当前 UNSUPPORTED | 当前 UNSUPPORTED |

`sender.id` 的具体类型与命名空间在当前历史路径中未验证。源码注释将 `open_bot_id` 描述为 app 消息所属 bot 的标识，但仅凭字段位置与注释无法证明平台/CLI 在跨租户场景中如何填充。必须用同消息的原始平台响应及 CLI 转换样本证明它确属真实发送 bot，而非接收应用或另一种命名空间。不能将两个路径的字符串直接比较为同一身份。源码未见主动以接收 App ID 覆盖 `actor.id`，仍存在上游字段语义不明或适配时丢失字段所导致的误认风险。

## 8. 真实 IMM 消息证据与去重

| 对象 | 核验方法与证据 | 结果 |
| --- | --- | --- |
| `om_x100b7e38487c5c48c4aa235947cfcbd` | 用户提供 A2A 消息索引，等级中。对附件及仓库 `docs`、`tests`、`.artifacts` 中 Markdown、文本、JSON/JSONL 进行精确 ID 检索，无匹配事件 | 皮夹克真实发件人、提及目标与主体命名空间 UNVERIFIED |
| `om_x100b7e3849c808a4c1c00df47baa163` | 用户提供 ACK 消息索引，等级中。相同检索范围无匹配事件 | LLM-chatbot 的 ACK 发送方、父消息关联及应用归属 UNVERIFIED |
| 跨路径身份比较 | 两条消息均缺实时原始事件、API 历史行和 Thread CLI 输出 | 身份区分、命名空间及 Thread 身份恢复 UNVERIFIED |
| 同消息 Trigger ID | [feishuTriggerId](../src/sources/feishu-trigger.ts#L17) 对三条成功归一化路径使用 `key('feishu', messageId)`。静态追踪，高 | VERIFIED（算法）。这两条消息实际保存的 Trigger 未核实；自身消息过滤可能先阻止 ACK 生成 Trigger |
| 首次低证据拒绝 | [Intake](../src/core/intake.ts#L23) 先检查 Trigger 是否存在，再做 scope 与路由。022 拟在拒绝时保存 Trigger 和终态。静态追踪，高 | VERIFIED（已存 Trigger 会去重）；022 低证据拒绝本身尚未实现 |

首见低证据后，如 022 所设计只保留一条终态，后续同 ID 补读不能升级授权。该行为与 022 一致，但若先收到低证据补读，随后才收到可靠实时事件，合法请求也会被拒绝。应在隔离验收覆盖不同到达顺序，并确认哪些路径能产生有执行资格的事件。当前消息 ID 键中无接收连接器命名空间；如后续支持多个接收绑定，需在实现前验证该作用域契约。

## 9. 身份可信度评估

| 项目 | 状态 | 判断依据 |
| --- | --- | --- |
| 皮夹克 Tenant ID | UNVERIFIED | 第 4 节，缺平台发送者字段 |
| 皮夹克 App ID | UNVERIFIED | 第 4 节，缺发送 App 归属 |
| 皮夹克 Open ID | UNVERIFIED | 第 4 节，缺可验证标识 |
| 皮夹克身份命名空间 | UNVERIFIED | 第 4 节，缺命名空间证据 |
| LLM-chatbot 接收身份 | PARTIAL | 第 5 节，设计角色确认，平台绑定未核实 |
| B 企业接收连接器 | UNVERIFIED | 第 3、5 节，缺生产实例与构建证据 |
| IMM Source 绑定 | PARTIAL | 第 6 节，固定群 ID 有历史佐证，生产绑定缺失 |
| 实时消息身份 | PARTIAL | 第 7 节，接受单 ID，缺样本及身份元组 |
| 历史消息身份 | PARTIAL | 第 7 节，保留 sender.id，语义未验证 |
| Thread 身份 | PARTIAL | 第 7 节，优先 open_bot_id，语义未验证 |

由此无法唯一识别皮夹克、排除跨租户同名者或证明目标消息由皮夹克发送。接收角色在 022 已明确，实际生产 App 绑定未证实。三路的地址归一化可以共用消息键，发送者身份语义无等价证据。群级 Source 可表达，生产精确绑定待证。现有待执行人工 Effect 会复查人工授权；针对外部 grant 撤销的待执行 Effect 复查当前仍 UNSUPPORTED。先到低证据终态与现有去重兼容，但后来补读没有二次执行机会。

## 10. 022 与当前代码差异

| 022 设计要求 | 当前实现及证据位置 | 差异 | 风险 | 建议 |
| --- | --- | --- | --- | --- |
| 皮夹克为唯一外部主体 | [Trigger](../src/sources/feishu-trigger.ts#L50) 只有通用 ActorRef | 无外部主体元组 | 同名、异租户或不同类型 ID 难以区分 | 先取证，再单独归一化主体 |
| LLM-chatbot 为接收方 | [部署](../src/deployment.ts#L117) 解析 CLI 应用和 bot | 生产身份及绑定未验证 | 错接应用 | 核对 B 侧 App、bot 与运行实例 |
| 接收应用独立于发件人 | [Trigger](../src/sources/feishu-trigger.ts#L32) 以接收标识过滤自身和匹配 @，actor 来自适配输入 | 无接收绑定证据入 Trigger，话题 sender 字段语义未证实 | 上游标识被误认 | 按字段记录 provenance，验证收发对照 |
| 显示名不授予权限 | [Policy](../src/policy.ts#L119) 匹配主体 ID；[Trigger](../src/sources/feishu-trigger.ts#L36) 名称仅辅助提及解析 | 无发现按显示名授予 Job 的路径 | 将来误用群名或名称补证 | 加入冒名及正文伪造用例 |
| 精确 IMM Source | [Feishu scope](../src/sources/feishu.ts#L54) 存在群行，也允许其他监听范围 | 无外部 grant 三重绑定 | `listened` 范围过宽 | 严格匹配群行、Source、接收应用和连接器 |
| Ticket fanout / Eval 前拦截 | [Intake](../src/core/intake.ts#L31) 真人显式入口后有订阅分发 | 无外部机器请求终止分支 | 机器请求进入上下文或评估 | 专用入口同时消费 ALLOW 和 DENY |
| 人工名单独立 | [Policy](../src/policy.ts#L119) 人工名单与 bots 查询分开；bots 为 inferred | 外部 grant 未实现 | 若混用会扩大能力 | 独立策略字段并验证人工回归 |
| 复用 ServiceQueries.run | [Job Route](../src/app/business-job-route.ts#L135) 已可调用 | 缺外部授权到受限查询 Effect 的衔接 | 通用执行分流过宽 | 外部 Effect 只接受固定 `QueryCommand` |
| 执行前复查 | [Job Route](../src/app/business-job-route.ts#L102) 复查人工 Source/名单 | 无外部 grant 复核 | 撤权后仍可能处理排队请求（若仅校验入队） | 运行及投递前复核当前授权 |
| 幂等及原 Thread 回复 | [Outbox](../src/app/outbox.ts#L28) 与 [飞书回复](../src/sources/feishu-channel.ts#L18) | 现有机制可复用，未关联外部授权及收发主体 | 撤权后待发结果或错发目标 | 固定原消息地址并在发出前核验 |

本表按 022 和当前源码逐项对照，代码证据等级高；生产实现仍以第 3 节状态为准。

## 11. 技术阻塞与最小取证范围

1. 由 B 企业获准的操作者提供指定两条消息的脱敏证据，覆盖实时平台封套、连接器规范化输出、历史 API 对应行和 Thread 输出。仅保留来源、版本、时刻、原始字段路径、收发标识、群及消息关系和提及字段。正文、令牌和密钥无需提供。历史或实时事件已过保留期时，记录缺失原因，另行请求授权采集最小测试消息。不得用其他人的消息替代。
2. 若事件缺皮夹克租户、App ID、Open ID 或 namespace，最小补证为平台或授权管理员提供可追溯的发送主体归属与唯一绑定证明。注明平台接口或管理证据、接收命名空间和字段映射。若平台无法提供，维持 BLOCKED。
3. 生产核验仅需只读、字段限定的版本/构建、飞书连接器版本和实例、B 租户和接收应用归属、IMM 配置精确行、两个 Job 的注册及入口标识、人工机制是否启用。不需要整套 settings、人工名单成员、认证材料或业务数据。
4. 建议待取得证据后补充 022 的路径级信任条件、字段 provenance 和首见低证据的到达顺序取舍。身份方向和两项只读权限保持 022 定义。

## 12. Phase 4-B.2 模拟验收方案

进入条件为可信主体、接收绑定和 IMM Source 证据补齐，且已批准隔离实现。以下为计划。使用合成身份和独立内存或临时测试状态，通过 Runtime 入站，在 `ServiceQueries.run` 与 Outbox 边界使用桩。三路 fixture 分别保留字段来源，以当前预期的完全验证证据形态构造 ALLOW。每个 DENY 断言查询、刷新、Worker、模型及 Shell/OpenCode/文件工具调用数均为零，并检查无 Ticket fanout、无 Eval。副本与参数检查用合成数据和替身验证，禁止连接生产业务端。

| 场景 | 预期及观察 |
| --- | --- |
| 授权皮夹克 + IMM + `order-config-mix` | ALLOW，模拟查询入口恰好一次，原消息模拟投递 |
| 授权皮夹克 + IMM + `launch-lock-summary` | ALLOW，模拟查询入口恰好一次，原消息模拟投递 |
| 皮夹克 + IMM + 写入 Job | DENY |
| 未授权机器人 + IMM + 只读 Job | DENY |
| 其他企业同名机器人 + IMM | DENY |
| 皮夹克 + 非 IMM Source | DENY |
| 分别缺 Tenant ID、App ID、Open ID、identityNamespace | 四个独立用例均 DENY |
| LLM-chatbot 被呈报为外部调用方 | DENY，可由自消息过滤终止；无外部授权 |
| 接收应用身份冒充发送方 | DENY |
| 正文伪造身份字段 | DENY |
| Thread 身份无法验证 | DENY |
| 历史消息身份无法验证 | DENY |
| 原有人工授权调用者 | 保持旧路由、白名单及执行复查行为 |
| 参数错误、多 Job、伪造副本或缺登记依赖 | 拒绝调用受管业务模块 |
| 同 ID 重放、低证据先到、重启恢复 | 至多一次模拟调用；低证据首次拒绝后为零 |
| 排队期间撤权、待投递时撤权及 Outbox 重试 | 分别阻止启动和发送；有效的重复投递使用同一幂等键 |

以断言记录提供测试证据，包括 auth 决策、分流次数、触发 ID、模拟运行编号和 Outbox 投递状态。本阶段未执行这些模拟测试。

## 13. 阶段决策

**BLOCKED。** 皮夹克身份四元组和两条消息的可信来源均未验证。LLM-chatbot 的接收角色在设计中正确，实际 App、Open ID、租户及连接器归属仍待证。当前代码未发现以接收应用赋值给发件人的路径，但三路 ID 取值不同，无法排除混淆。IMM 可作为固定授权 Source，前提是补齐生产绑定证据。022 后续仅需细化证据契约与首见低证据的处理条件。补证和评审完成前，Phase 4-B.2 保持为验收方案。

## 14. 实现后状态复核（2026-12-03）

代码现在能表达精确绑定，但并未改变本节生产证据结论。当前 Feishu 映射要求发送方 `tenantKey`、发送方 `appId`、`openId`、`identityNamespace`、接收连接器 `connector.appId` 全部来自可信 Trigger provenance 并逐项相等；Principal 只作为同一 Feishu Source 的 `principalId`，仍须在人工白名单中。实时 provenance 未提供发送方 Tenant/App/namespace；历史字段仅在 API 响应实际包含 `tenant_key`、`app_id`、`identity_namespace` 时被保留。未确认平台会提供这些值，也未写入真实身份绑定。

因此：**机制已实现，真实身份及部署授权仍 BLOCKED。** 任何字段缺失、Actor 与 provenance ID 冲突、租户/App/命名空间/接收 Connector 不匹配、无绑定或非唯一映射均不解析 Principal。正文、显示名和 untrusted `meta` 不参与身份解析。该实现后的证据状态和限制以 `docs/033-external-agent-principal-binding.md` 为准。
