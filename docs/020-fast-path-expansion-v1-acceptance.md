# Fast Path Expansion V1 验收报告

验收日期为 2026-11-28，北京时间。两个只读 Job 已通过真实飞书验收。五项刷新获本次业务授权后逐项在生产执行。订单单表、daily、配置及 TP&MIX-ways 通过。锁单归因保留上游失败记录。范围沿用 v0.2.0 的 Decision、持久化 Effect 和 Outbox。业务实现由 Service 的已有固定入口提供。历史基线来自 [019 Fast Path 业务审计](019-fast-path-business-job-audit.md)。

## 注册清单与契约

| Business Job | Service 入口或现有能力 | 契约与范围 |
| --- | --- | --- |
| `cpca-weekly-briefing` | 现有 CPCA 编排 | 沿用 v0.2.0 |
| `order-config-mix` | `workspace.business_scripts.order_config_mix` | 只读 V1。一个家族或代际、一个配置维度。普通锁单与按快照退款状态计算的留存锁单分别使用固定指标 |
| `launch-lock-summary` | `workspace.business_scripts.launch_lock_summary` | 只读 V1。一个代际。默认使用 `snapshot_refund_status`，明确指定历史时点才使用 `refund_approval_as_of` |
| `data-refresh-order-data` | `jobs.cli --job data_refresh_order_data --format json` | production V2，仅订单 |
| `data-refresh-daily` | `jobs.cli --job data_refresh_daily --format json` | production V2，订单及下发线索 |
| `data-refresh-lock-attribution` | `jobs.cli --job data_refresh_lock_attribution --format json` | production V2，仅锁单归因 |
| `data-refresh-config-attribute` | `jobs.cli --job data_refresh_config_attribute --format json` | 沿用 production V1，仅配置 |
| `update-tp-and-mix-ways-dataset` | `jobs.cli --job update_tp_and_mix_ways_dataset --format json` | 沿用 production V1，六张上险月表 |

Service 交付提交为 `f0b58d3079a5de41edcb252d39e014378ad4f653`，本机验证执行在 `e0d184da38546d0815874c5d42e49def5786ce44`。宿主本轮记录的 Service Python 源码 SHA-256 为 `fea3980b2759b3e303fe715a47985af6ee9f39b0b9d851feafb923a9d3df981c`。提交中两个查询入口自交付提交未变动。只读回执存入独立查询记录，同时保留快照版本、逐表哈希、规则摘要和 Service 版本。配置 Mix 的合法部分结果仍交付分母、覆盖率、缺失和冲突。

## 历史任务重放

同一回放输入分别执行 Service CLI 和 DSH 受管入口。忽略生成时钟后，两路结构化回执一致。LS9 从原工单冻结文件准备 copy manifest，订单字节 SHA-256 与原 Prepare 相同，规则取原工单 checkout。另两项使用 11 月 17 日保留的只读 copy 快照 `26402169-6c50-4957-96b4-0261de5c82d9`。订单 SHA-256 与原工单一致，配置时间与历史记录吻合。原 LS8 配置文件当时由 Worker 直接读取，CM3 原快照 `3dc8317b…` 已不在当前归档。两个样本的原配置哈希缺少独立证据。

| 019 工单 | 参数和历史口径 | DSH 与 Service 回放结果 | 与原 Native 交付的差异 |
| --- | --- | --- | --- |
| `90f3d37e` LS9 上市累计 | LS9，采用原执行的 2026-11-05 截止日 | 累计 21,681，用户车 20,897，占 96.38%，留存 16,425。开放 2025-11-12 16:53:23，截止 2026-11-05 07:22:36 | 数量、用户车口径与截止相符。V1 显式标注订单类型未填 |
| `537732d6` LS8 增程座位 | LS8、增程、近 30 日、普通锁单，全订单类型 | 总分母 769，五座 660、六座 107、缺失 2、冲突 0 | 计数一致。原 Native 显示全源订单截止 22:15，V1 显示代际事件数据截止 18:29:42 |
| `01ac274d` CM3 内饰 | CM3、上市以来、普通锁单，无订单类型过滤 | 总分母 8,926，象灰米 5,844、骑士黑 3,029、大地橘 46，缺失 7、冲突 0。截止 2026-11-16 21:39:23 | 分组数、分母、按已知项计算的占比和截止一致。Native 适配器在同一回放快照与参数上返回相同 Service V1 回执 |

`ba5602e2` 的原单表通过生产软链读取，缺少独立冻结订单文件。同类上市累计已完成 `90f3d37e` 重放。三条历史单表刷新请求 `2961b082`、`40c1559e`、`b3026ce5` 只评估语义迁移并做隔离测试。

## 权限、稳定性与生产状态

- 独立请求通过 Source 准入后，Luna 和 DeepSeek Flash 使用同一 8 项 Job 候选。Luna 失败后由 Flash 重新决策。本地参数校验发现查询范围未覆盖时交给 Native。显式命令跳过两次模型决策。
- 通过 Trigger 去重、独占执行标记和持久化回执控制查询次数。准备使用只读 copy manifest，查询使用固定模块和固定依赖。隔离路径覆盖重复 Trigger、拒绝额外参数、Natural 超范围回 Native、原消息 Outbox 交付和零通用 Worker。
- 只读查询与生产刷新分别进入各自固定入口。刷新根据 Source 发送者和原消息写入范围校验，订单请求不能扩大到 daily 或配置。Run ID 随 Trigger 和 Job 固定。中断先查同编号 Service status，必要时调用 recover，复用已有业务回执。
- V2 读取内层 production 回执，分别核对状态、写入范围、逐表执行、发布、验证及业务截止。外层 CLI 状态和退出码用于诊断。局部写入独立标注，既有订正独立于新增。V1 继续读取兼容的业务截止和文件更新时间。

| 项目 | 生产验收状态 | 已有证据 |
| --- | --- | --- |
| `launch-lock-summary` | 真实飞书通过 | Luna 直接选中，统计截止 2026-11-26 21:43:52。累计 21,890，用户车 21,052，占 96.17%，留存 16,596 |
| `order-config-mix` | 真实飞书通过 | 显式命令及 Luna 回退 Flash 均完成。CM3 内饰 9,388 笔，已知 9,282，缺失 106、冲突 0，覆盖率 98.87%。订单事件数据截止 2026-11-26 21:21:46 |
| `data-refresh-order-data` | 生产通过，`all_succeeded` | 仅发布订单表，业务截止推进至 2026-11-27 21:27:41 |
| `data-refresh-daily` | 生产通过，`all_succeeded` | 订单表和下发线索表均发布并通过校验，下发线索业务日推进至 2026-11-28 |
| `data-refresh-lock-attribution` | 生产上游失败，`failed` | Tableau 视图查询 HTTP 400（400117）。正式表保持原样，业务截止 2026-11-22 |
| `data-refresh-config-attribute` | 生产通过，`success` | V1 单表刷新，文件更新时间 2026-11-28 06:32:46，配置表无独立业务截止 |
| `update-tp-and-mix-ways-dataset` | mobile 生产复验通过，`no_new_data` | 六个视图全部导出，跨层事务发布完成。六张表最新月均为 2026-10，办公地址首轮 DNS 失败留档 |

真实飞书首轮两条查询各完成一次。在回执交付阶段，通用的 100 词限制拦截了结构化结果。修复仅针对 Business Job 的固定回执，保留通用消息长度检查。LaunchAgent 重启后，原两个 Trigger 从持久化查询记录恢复，经原有 Outbox 发回同一父消息，每个原线程回读到一条匹配结果。未重发请求、重新准备快照或重新执行查询。

复测两条自然语言请求后，飞书服务端回读核实四次交付均匹配原消息。四个 Trigger 均为 Fast Path，未创建 Ticket 或通用 Worker Session，通用执行模型调用为 0，也未触发生产刷新。LS9 首轮与复测使用相同订单哈希，CM3 首轮与复测使用相同订单及配置哈希，分别返回相同业务结果。

## 获授权的生产刷新记录

2026-11-28 06:27–06:34，北京时间。五项使用同一白名单操作者通过机器人私聊分别提交显式命令，等待上一项终态和 Outbox 回执后再提交下一项。订单单表首次收到两行重复命令，宿主要求澄清，该 Trigger 无 Job 运行记录。随后使用单行命令，各有效 Trigger 只启动一次。飞书服务端回读确认五条业务回执的父消息与原请求匹配，每条只出现一次。通用 Worker、决策模型、通用执行模型均为 0。

| Job | Service 版本 / 结果 | Service 耗时 / 飞书端到端 | 写入和业务截止 | Run ID 前缀 |
| --- | --- | ---: | --- | --- |
| `data-refresh-order-data` | V2 / `all_succeeded` | 23.890 / 26.368 秒 | `order_data` 发布且校验通过，锁单时点从 2026-11-26 21:43:52 推进至 2026-11-27 21:27:41 | `dsh-065b264a…` |
| `data-refresh-daily` | V2 / `all_succeeded` | 42.500 / 46.644 秒 | 订单表发布且锁单截止相同。下发线索发布且业务日从 11-27 推进至 11-28。两表均校验通过 | `dsh-5718a849…` |
| `data-refresh-lock-attribution` | V2 / `failed` | 16.180 / 19.472 秒 | Tableau 视图查询 HTTP 400 / 400117，Content Exploration 服务返回 121。归因表发布状态为 `unchanged`，原表验证通过，业务截止为 2026-11-22 | `dsh-c0f05dc6…` |
| `data-refresh-config-attribute` | V1 / `success` | 24.790 / 27.391 秒 | 只发布配置表，1,968,173 行，文件更新时间为 2026-11-28 06:32:46 | `dsh-54ded44c…` |
| `update-tp-and-mix-ways-dataset` | V1 / `failed` | 4.300 / 7.755 秒 | Tableau 登录阶段主机名解析失败，六张发布表范围均未变化，最新月均为 2026-10 | `dsh-7734e49c…` |

两项上游失败的 `changed_datasets` 均为空。Service 的 `data-status` 校验命令退出正常，飞书业务回执仍明确显示刷新失败。随后通过 Service 的原办公地址进行只读探测，主机名仍无法解析，归因视图查询也无法在该连接上复核。首轮按原回执冻结基线。逐表证据、飞书回读和探测分别保存在本地验收目录的 `production-refresh-evidence.json`、`production-refresh-feishu.json` 和 `tableau-read-only-check.log`。

## TP&MIX-ways 移动地址复验

首轮 DNS 故障后，确认 Service 的 Tableau mobile 地址能解析并完成 REST 登录，同时能读取已登记的上险视图。以下历史复验当时由 DSH 为该项指定 mobile 地址，固定 Job 入口、运行编号、Service V1 和六表发布范围沿用首轮契约。

11 月 28 日 06:43 的生产复验 run ID 为 `dsh-332e21931414ef54513d086f8e7ffceddbd99de7`。Service 导出六个视图，完成 raw、Parquet、registry 和 quality 的同一发布事务，并返回 `no_new_data`。六张表均已更新文件，最新月和行数与刷新前相同，最新月份均为 2026-10。Service 耗时 149.050 秒，飞书服务端端到端 151.561 秒。原线程回读为一条同 run ID 的回执，通用 Worker、决策模型和执行模型均为 0。回执与逐表证据保存在本机 `tp-mobile-feishu.json` 和 `tp-mobile-evidence.json`。

## Tableau 共用回退

各受管 Tableau 刷新由 Service 的 `tableau_export.select_tableau_mobile` 选择连接。办公地址优先，其 DNS 或 TCP 连接失败时切换至 mobile。两类入口均读取 Service 已有的地址配置，且显式 `--mobile` 可直接选用移动路径。TP&MIX-ways 的六个视图共用一次连接选择，DSH 按注册入口传递运行编号和调用人。

此 DSH 修复依赖 mashang-service 提交 `310b49f4028b3969994a452f50078d969f4685a9` 或包含该提交的版本。Service 的 Job ID、CLI 和 V1 回执契约沿用原版本。

隔离验证覆盖办公可达、办公不可达回退、显式 mobile，以及各 Service 刷新范围的参数传递。DSH 类型检查、构建和全量 1,295 项测试通过。本机已加载去掉宿主覆盖的构建，Business Job 和飞书实时 Source 均为 ready。生产写入证据沿用前述 mobile 复验。

## 性能对照

历史 Native 耗时由 Trigger 到首个 ready Worker 报告。调用和 Token 取该工单已落盘 Worker 事件，包含追问和重试。历史决策调用及用量不可独立归属。回放为确定性运行，准备和业务时间分别计量，准备栏对已有快照仅计绑定开销。飞书时延来自服务端原消息至首个匹配最终回复的毫秒时戳。

| 工单 | Native Worker 调用 / 已知 Token | Native 到报告 / 飞书端到端 | 回放准备 / Service 执行 | 回放模型调用 / Token |
| --- | ---: | ---: | ---: | ---: |
| `90f3d37e` | 11 / 519,862 | 68.566 / 77.543 秒 | 1.843 / 5.519 秒 | 0 / 0 |
| `537732d6` | 30 / 1,965,874 | 167.699 / 173.067 秒 | 0.045 / 4.864 秒 | 0 / 0 |
| `01ac274d` | 4 / 116,901 | 145.384 / 150.509 秒 | 0.043 / 5.308 秒 | 0 / 0 |
| `ba5602e2` | 44 / 3,311,700 | 333.187 / 341.126 秒 | 缺原冻结快照 | — |
| `2961b082` | 34 / 2,350,066 | 362.366 / 370.302 秒 | 仅隔离验证 | — |
| `40c1559e` | 23 / 909,433 | 无 ready 报告 / 29.869 秒至失败回执 | 仅隔离验证 | — |
| `b3026ce5` | 41 / 1,822,470 | 165.296 / 170.756 秒 | 仅隔离验证 | — |

| 飞书生产样本 | 决策 / 执行模型调用 | 已知 Token | 准备 / Service 执行 | 业务完成 / 飞书端到端 |
| --- | ---: | ---: | ---: | ---: |
| LS9 首轮，019 `90f3d37e` 原句 | Luna 1 / 0 | 672 | 1.544 / 5.933 秒 | 9.801 / 257.595 秒 |
| CM3 内饰首轮，显式 Job | 0 / 0 | 0 | 4.204 / 7.573 秒 | 12.915 / 139.971 秒 |
| LS9 修复后，019 `ba5602e2` 原句 | Luna 1 / 0 | 658 | 1.829 / 8.417 秒 | 13.377 / 14.600 秒 |
| CM3 内饰修复后，019 `01ac274d` 原句 | Luna 1、Flash 1 / 0 | 1,451 | 0.991 / 5.254 秒 | 15.478 / 16.676 秒 |

首轮端到端包含交付失败、进程重启和原回执重投。修复后样本使用当时生产快照。与旧请求复跑同一快照的数值一致性以历史回放表为准。

按 019 的 31 个 Native 主任务逐条取支持范围，以上 7 个原请求可表达为单个 Business Job，关联整工单已知 Worker Token **10,996,306 / 120,266,166（9.14%）**。其中 3 个只读请求已完成历史回放，对应 **2,602,637 / 120,266,166（2.16%）**。整工单曾出现的追加分析可能仍需 Native。这些比例衡量可匹配请求的已知历史成本，实际节省还受决策用量、后续轮次和真实飞书时延影响。

## 剩余高消耗 Native 任务

- `ed4bb820` 的含糊销量口径及多轮款式分析涉及 19,627,175 已知 Worker Token。把“销量”明确为锁单、开票或交付后，单一款式维度可使用 Mix。
- `4048ca32`、`6f7f0f18` 的内饰按动力拆分关联 13,460,187 Token。Service V1 的动力筛选和分组限于座位，内饰交叉拆分维持 Native。
- 指定上险月至 2026 年 10 月的 `ef18698c` 关联 6,931,435 Token。现有 TP&MIX-ways V1 刷新上游可用最新月，显式目标月需要独立契约。
- 预售小订、ATP、月度市场走势、开放性结构分析和刷新后重算继续走 Native。多步骤请求保持各子操作的数据口径和授权范围。

## 旧入口治理

Native `order_config_ratio` 保留工具名、基本参数、Markdown 和旧分母字段。已迁移参数通过同一个 Service CLI，原 Python 的刷新、快照猜测和 live dataset 分支已移除。城市筛选、非 V1 指标及仅有起始日等旧范围保留在已校验 copy 快照上的 Native 兼容计算中。

仓库调用点包括 Native 工具、Worker 提示和守卫、Data Prepare 插件及两个开发验证器。原 `launch-monitor` Prepare 声明继续服务旧 Native 分析及监控流程，标准上市累计通过新 Service V1。证据记录在 `.artifacts/fast-path-v1/`，含历史输入与回执对照、Native 工具结果、隔离和生产核验日志。


## 类型检查、构建与全量回归

首轮验收构建的 `lib/index.js` SHA-256 为 `b913a765529e815a248e5ed7281df7d924682a44ae82a7c3490a000241e46047`。本机 LaunchAgent 已加载，runtime、Business Job、Outbox reply 和飞书实时 Source 均为 ready。首轮构建保留只读路径，并收紧了刷新请求中相互冲突的范围表述。

- DSH TypeScript 类型检查和 ESM/CJS 构建通过。
- DSH Vitest 全量 66 个文件、1,294 项通过。部署脚本的测试使用临时回环 HTTP 服务。
- DSH Python 运维测试 20 项，19 项通过、1 项既有跳过。Service 快照查询、刷新与恢复的定向回归 33 项通过。
- Data Prepare 与 Native 配置插件的真实数据集只读联调均通过，包括快照复用、显式绑定及旧 CLI 调用。另在历史回放上核对了 Native 适配结果。

飞书原消息、回执、服务端时戳与源码摘要保存在 `.artifacts/fast-path-v1/feishu-readback.json`。该文件和历史回放归档包含本地业务数据，沿用本机验收目录留存。
