# 015 统一 Decision 与执行路径

新到达的独立自然语言请求通过 Source 准入后，由 GPT‑6 Luna Decision 优先选择一条执行路径。Luna 不可用、超时、回执无效或置信度不足时，Harness 的 DeepSeek Flash 用同一组选项重新判定。已经被 Worker 接收的追问、需要原生线程上下文的候选与主动接单评估，沿用现有原生接单流程。 [接单与权限域](002-authorization.md)

| 路径 | 适用请求 | 执行与交付 |
| --- | --- | --- |
| Fast Path | 单个已注册 Business Job 能完整满足的请求 | 校验身份和参数，持久化 dispatch，直接运行已注册 Job，由 Outbox 交付结构化回执 |
| Native Path | 开放性推理、动态工具、上下文或多项业务工作 | 交给原生主 Session 完成接单和关联，沿用 Harness Ticket、Worker 和交付生命周期 |

显式 Job 指令可跳过 Decision。Fast Path 无通用 Worker Session，业务编排和结果摘要由 Job 与本地模板完成。参数缺失或来源不满足授权时停止调度。路由模型结果只携带候选键。原消息中的 URL 和日期由本地校验，Job 注册决定固定入口和权限。模型选择与路径均保留在任务日志。

## 决策输入与运行配置

两个模型使用同一份候选和长度有上限的请求文本。链接、常见身份标识、邮箱和凭据格式在投影前遮蔽。原始触发元数据、附件、线程历史及业务资产留在本地。两种模型都可选择任一可用路径。注册的 Service 刷新 Job 使用现有 Business Job 定义。CPCA 使用既有受管项目注册和子步骤契约。 [业务 Job](013-business-jobs.md)

部署配置 `lunaGoOnly` 默认启用 Luna 优先。管理员须在 OpenCode Go 确认 Extra Usage 已关闭。尚未完成该设置的部署可设为 `false`，直接由 DeepSeek Flash 作出同样的决策。Go 额度预检检查 rolling、weekly、monthly 窗口，预检与推理分别有 5 秒及 8 秒请求边界。只接受 Go 计费来源的结构化回执。Mac 默认从 `dsh-superagent-opencode-go` Keychain 条目取凭据，也可通过部署注入 `OPENCODE_API_KEY`。启动时会从子进程环境移除该变量。 [OpenCode Go](https://opencode.ai/docs/console/go/#usage)

模型调用前记录持久化尝试。重启时 Luna 调用状态不明可改由 DeepSeek 分类。DeepSeek 调用状态不明时保留失败结果并请用户稍后重试。在 SQLite 的 `task-plan:<trigger-id>` 中记录决策尝试、模型、调用次数、可用 Token、回退原因、选择的路径及 Job 结果。Fast Path 一并记录决策、Job 完成与 Outbox 送达时间。Native Path 的 Worker 计量和送达时间保存在 `task-execution:<ticket-id>`。

## CPCA 条件预检

通过微信更新全国乘用车零售数据并预检简报时，本地提取原文 URL，并将条件预检编译为 `mode=refresh` 和 `preflight_if_current=true`。同一父任务完成解析、摄入、Canonical 校验及 Service 预检。最新期未变化时继续预检现有快照。已登记 Job 命令可用 `/job cpca-weekly-briefing mode=refresh url=<原文链接> preflight_if_current=true`。自然语言“生成最新一期的乘用车市场周报”会编译为 `mode=dry-run redraw=preview`，只做重绘预检；“更新 CPCA 数据并生成最新一期的周报”会编译为 `mode=refresh redraw=preview`，在同一父任务内先刷新再准备绘图输入。付费生成、人工审批和正式发布沿用独立授权流程。 [CPCA 参数及记录](013-business-jobs.md#cpca-weekly-briefing)

## P5.2 隔离验收

2026-11-27，从生产 Trigger 记录重放 P5.1 原句，使用相同 Canonical 指纹的独立项目副本、真实模型与公开微信原文。Outbox 使用本地交付替身。开放性任务计时至交给 Native Path。Luna 超时在测试入口即时注入，DeepSeek Flash 调用真实模型。

| 请求 | 路径 | 实际决策模型 | 调用 | Token | 耗时 |
| --- | --- | --- | ---: | ---: | ---: |
| P5.1 原句 | Fast | GPT‑6 Luna Decision | 1 | 490 | 8,326 ms |
| 开放性锁单归因 | Native | GPT‑6 Luna Decision | 1 | 444 | 2,496 ms |
| P5.1 原句，注入 Luna 超时 | Fast | DeepSeek Flash | 1 | 574 | 2,764 ms |
| 开放性锁单归因，注入 Luna 超时 | Native | DeepSeek Flash | 1 | 470 | 791 ms |
| 显式 CPCA Job | Fast | 无 | 0 | 0 | 1,612 ms |

三次 CPCA 重放均返回 `no_new_data` 和 `preflight_passed`，验证 2026-11-22 期、108 期数据与既有 Canonical SHA-256。各次运行只创建一个父任务。付费图片与正式发布均为零。P5.1 生产入队至 `ready` 为 129,975 ms，P5.2 的 Luna 重放入队至 Job 完成为 8,325 ms。
