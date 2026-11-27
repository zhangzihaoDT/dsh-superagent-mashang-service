# Fast Path Business Job 建设状态审计报告

2026-11-27 · DSH-superagent `v0.2.0`（`ef6633f190a4`）· 时间均为北京时间

## 1. 当前建设状态总览

**已注册 5 个 Business Job，5 个均在 Luna 和 DeepSeek Flash 共用的自然语言候选目录中，1 个通过自然语言 Fast Path 生产验收。** `cpca-weekly-briefing` 已在生产飞书完成自然语言请求、确定性预检和原线程回执。四项 Service 刷新已有宿主直跑入口和严格的自然语言范围校验，均待逐项验证真实请求、实际执行和交付。三项留有历史成功执行记录，路径为旧版 Ticket、Worker 或其受控业务调用。 [注册规格](../src/app/business-jobs.ts) · [决策目录](../src/app/task-plans.ts) · [P5.3 基线](018-p53-production-baseline.md)

最近 30 个日历日内，本地记录可核实 **33 个进入执行路径的主业务请求，其中 2 个走 Fast Path（6.1%）**。两个 Fast 请求都是 CPCA 发布验收，一条为自然语言，一条为显式命令。P5.3 切换后仅观察到 3 个进入执行路径的样本，另有 1 个澄清。历史路径占比覆盖了旧版本运行，仅适用于本机可核实样本。 [历史统计](#4-历史任务需求与执行路径) · [覆盖率口径](#5-fast-path-覆盖率)

下一阶段优先迁移三种边界明确的需求，分别是**按维度查订单配置 Mix、查上市以来累计锁单、只刷新订单数据**。配置 Mix 关联 10 个主任务，已有确定性查询工具。累计锁单已有官方快照查询。单表订单刷新已有独立 Service Job，能满足“只更新订单数据”的原始请求。当前 `data-refresh-daily` 同时刷新下发线索，宿主对“更新订单数据”会要求澄清或交由 Native 判断。 [路线图](#6-下一阶段建设路线图)

### 1.1 审计范围和生产配置

| 核对项 | 观察结果 |
| --- | --- |
| 发布与部署 | `HEAD` 与 `v0.2.0` 指向同一提交。`lib/index.js` SHA-256 为 `5000940c59c85fd7dcdd153beb61b887ebc85e526144fd6760522044bc92378c`，与发布归档一致。P5.3 切换时间为 11-27 14:28:47。 |
| 生产 LaunchAgent 与模型 | `local.dsh.superagent` 的 `superagent` Profile 启用 `lunaGoOnly: true`。本机只读状态接口显示 runtime、assessment、models、businessJob、CPCA、实时 Feishu 和 delivery 均为 `ready`，且未暂停。`history=error`，发布归档记录有群历史读取失败，机器人未入该群。 |
| Source 与工作区 | Feishu 启用私聊及 2 个配置群，其他群范围为 `none`，Source 白名单 6 项。GitHub Source 已启用，仓库为 `zhangzihaoDT/mashang-service`，Issue、PR、Comment 和 CI 的通用观察开关关闭，Source 白名单 1 项。Worker Prepare 使用生产 Service Profile。 |
| 生产业务根 | LaunchAgent 指向三个独立主 checkout。`mashang-service`（`845b648`，本地有修改，含运行中的 CPCA 海报入口）用 `.venv/bin/python`。`mashang-data`（`b15d273`，MIIT 子模块有本地变动）用 `/opt/homebrew/bin/python3`。`mashang-knbase`（`fddeb3d`，本地分支领先 1 个提交，origin 为 `zhangzihaoDT/myknbase`）用 `/opt/homebrew/bin/node`。Data 下的 CPCA 和 MIIT 按子项目盘点。 |
| 其他入口 | 生产 Profile 安装 `dsh-data-prep` 和 `dsh-order-config-ratio`。`data-prep.registeredJobs` 只列 daily、配置和归因三项，这是 Worker 数据准备允许的刷新列表。Service scheduler、macOS 运维控制、Knbase Web 以及其他本机仓库按其实际接入层核对。当前 DSH 业务项目注册和 Service 工作区为上述三个仓库。 |

来源为 `~/Library/LaunchAgents/local.dsh.superagent.plist`、生产 Profile、SQLite 最新设置版本、三个仓库的 Git 状态和运行时只读状态接口。报告以实际 checkout 为依据，Service 海报源文件及配置的本地变动计入审计证据。 [生产项目声明](../src/app/managed-projects.ts) · [生产配置基线](018-p53-production-baseline.md)

### 1.2 注册、决策、授权和交付

- **注册和候选。** Service 的 `BUSINESS_JOB_IDS`、`BUSINESS_JOBS` 提供 4 个固定刷新，CPCA 的 Job 规格及 Capability 授权在 `managed-projects.ts`。`routeChoices` 汇集 CPCA、`approval: none` 的 4 个刷新及 `native`。Luna 和 DeepSeek Flash 读同一目录，Flash 可选择任一 Job 或 Native。Luna 先查 Go 额度（5 秒）再分类（8 秒），失败、超时或置信度不足等情况由 Flash（10 秒）回退。模型只返回候选 ID。 [注册](../src/app/business-jobs.ts#L33) · [候选目录](../src/app/task-plans.ts#L57) · [Decision](../src/app/task-planning.ts#L29) · [Luna](../src/app/luna-decision.ts)
- **自然语言与显式命令。** Decision 处理单条、被直接寻址、明确授权、无已有候选 Ticket 的请求。宿主从原文重新判定参数和范围。转发、附件和引用等受 `standaloneText` 约束。`/job` 或 `run` 命中注册项时可跳过 Decision。模糊范围或缺少链接可进入澄清。开放性分析、需会话上下文的追问及多 Job 请求继续沿用 Native。 [自然语言参数](../src/app/cpca-intent.ts#L35) · [直接路由](../src/app/business-job-route.ts#L42) · [Native 调度](../src/app/task-planning.ts#L108)
- **权限与运行。** Fast 调度要求人类消息、Source 范围被监听、身份与 Source 匹配、发送者白名单以及明确指令。Job 入持久化 Effects 队列，执行前重查权限，Outbox 回复原消息。Service 运行按 `fast-path:<triggerId>` 持久化、复用同一运行编号，恢复时观测已有任务。CPCA 父任务也按原请求做幂等并串行化有写入的步骤。运行 Fast 时通用 Worker、接单和交付模型均为零。旧路径中的 `business_job`、`data_prepare`、`order_config_ratio` 可出现在 Worker 事件里，相应任务仍是 Native。 [宿主编排](../src/app/runtime.ts#L145) · [Effects 与回执](../src/app/business-job-route.ts#L66) · [Service 恢复和权限](../src/app/business-jobs.ts#L266)

### 1.3 五个注册 Job 的实证

四项 Service 刷新与 `jobs/config/jobs_config.json` 的下游 Job 一一映射。宿主用无 shell、固定 argv 调用 `python -m jobs.cli --job … --format json`，最多等待 35 分钟。Service 校验生产主 checkout，用 `jobs.production` 加锁，执行固定 Make 目标和 `data-status`，保存行数、文件及业务截止时点的前后对比、`new_data`、告警和终态。四项参数均为空，`approval: none` 受 Source 白名单约束，`approval: required` 会被拒绝。宿主当前 Fast 回复确定性地返回**标签、终态、运行编号**，逐表截止日和差异留在 Service 记录中。 [Service 启动与落盘](../src/app/business-jobs.ts#L191) · [Fast 回执](../src/app/business-job-route.ts#L122) · Service `jobs/production.py`、`jobs/adapter.py`

| Job ID · 业务项目 | 接受的独立需求与下游 Capability | Luna / Flash / Worker | 最新运行与生产验收 |
| --- | --- | --- | --- |
| `cpca-weekly-briefing` · 三项目协作 | 检查官网并按需更新、摄入一篇有效的 HTTPS 微信原文、预检既有期次、数据已是最新时继续预检。Knbase `mashang-knbase.resolve_url` → Data `mashang-data.cpca.ingest`，或 Data `mashang-data.cpca.refresh` → Data `validate` → Service `cpca-market-retail-poster`。 | 两候选均有。P5.3 Luna 自然语言、显式直达均已成功；实际 Flash 回退验证到澄清，隔离测试覆盖回退后成功执行。Fast 无通用 Worker 或执行模型。 | 11-27 14:34:54 自然语言 `preflight_passed`（`69a16dc3…`），14:35:36 显式同状态（`d508e428…`），均已送达。P4 有获授权的重绘、审核及原线程交付回读。**Production Ready**。 |
| `data-refresh-daily` · Service | “请刷新每日订单与下发线索。” → `data_refresh_daily` → `make data-refresh-daily` → `order_data`、`assign_data`。仅“更新订单数据”范围不相等。 | 两候选均有，严格范围通过后或显式命令可直跑，无通用 Worker 或执行模型。 | Service 记录 6 次，5 成功、1 失败。最新 11-23 12:36:57 `success`，22.22 秒，`dsh-be83bfdf…`。历史受控刷新有证据，v0.2.0 自然语言 Fast 生产验收未见。**Registered**。 |
| `data-refresh-config-attribute` · Service | “请刷新配置数据。” → `data_refresh_config_attribute` → `make data-refresh-config-attribute` → `config_attribute`。带“再重算某车型 Mix”是复合任务。 | 同上。本地整路由用例还覆盖配置刷新的显式命令。 | Service 记录 4 次，均成功。最新 11-23 12:37:11 `success`，13.16 秒，`dsh-d8691867…`。历史刷新和快照绑定有证据，v0.2.0 自然语言 Fast 生产验收未见。**Registered**。 |
| `data-refresh-lock-attribution` · Service | “刷新锁单归因数据。” → `data_refresh_lock_attribution` → `make data-refresh-lock-attribution` → `lock_attribution`。指定期间的归因分析是另一种需求。 | 两候选均有，严格范围通过后或显式命令可直跑，无通用 Worker 或执行模型。 | 本地 Service 与 DSH Job 记录未见该独立 Job 的近 30 日执行。其他运维流水线的表状态可以核实。v0.2.0 自然语言 Fast 生产验收未见。**Registered**。 |
| `update-tp-and-mix-ways-dataset` · Service | “请刷新 TP&MIX-ways 上险数据。” → `update_tp_and_mix_ways_dataset` → `make update-tp-and-mix-ways-dataset` → Tableau 更新器和六张月表。指定“更新至 2026-10”超出现行无参契约。 | 两候选均有，严格范围通过后或显式命令可直跑，无通用 Worker 或执行模型。 | 11-17 两次，一次失败、重试成功。最新 10:36:17 `success`，68.70 秒，`dsh-bde9c1ce…`，六表回执存在。来自 Worker 工单 `ef18698c…`，v0.2.0 自然语言 Fast 生产验收未见。**Registered**。 |

CPCA 请求 Schema 为严格 `mode=dry-run|refresh`、`date=latest|YYYY-MM-DD`、可选一个 HTTPS 公众号原文 `url`、`redraw=preview`、`preflight_if_current=true`。默认读取最新期并预检，更新或摄入限定 `latest`。条件预检仅用于刷新，且与重绘预检互斥。生产 Source 的带链接请求须为 refresh。CLI 的隔离模式可摄入至独立副本。宿主校验 checkout、origin、受管常规文件路径、最小环境、子回执 v1 Schema、退出码、请求关联、原文及快照 SHA-256、标准表和业务期次。普通 Fast 回复可确定性交付期次、状态和运行编号。已发布资产可校验复用。正式重绘由操作员使用原父任务执行 `render`、`approve/reject`、`deliver`，绑定单次授权、固定模型、候选指纹与原线程。P4 的独立续跑确有一次付费模型调用。 [参数 Schema](../src/app/cpca-intent.ts#L14) · [回执校验](../src/app/cpca-capabilities.ts) · [父任务及续跑](../src/app/cpca-briefing.ts) · [P4 生产回读](017-cpca-p4-production-acceptance.md)

### 1.4 测试与验收证据

| 核对范围 | 本次证据与边界 |
| --- | --- |
| DSH 路由、授权、幂等、Prepare、Skill 和 CPCA | 本次运行 5 个定向套件，**81 项通过**。现有测试以替身验证 CPCA 的 Luna、Flash 回退成功与澄清、Native、显式命令、权限和原线程交付。Service 覆盖 CLI 启动与记录恢复、Worker 权限、快照及配置显式命令。另直接调用 v0.2.0 的 `selected` 参数检查，用替身截住调度，四项刷新各验证一条精确输入和一条超范围输入，均符合预期。真实分类与回执逐 Job 留待生产验收。 |
| Service | 本次运行生产 Job、CPCA Loader/海报、车辆监控和月报相关离线定向套件，**135 项通过**。生产刷新测试在临时仓库覆盖成功、无更新、回退或异常、超时与锁。车辆监控的快照 fixture 验证其只读且不发送通知。 |
| Data 与 Knbase | Data 用生产 Python 运行离线 CPCA 更新/摄入套件，**23 通过、1 跳过**（需真实微信 Markdown 的可选样本）。现有 Canonical 只读交叉校验通过，108 期，最新业务期 2026-11-22。Knbase 受管解析 **5 项通过**，覆盖受控输出、正文提取和失败回执。三份 DSH 子回执 Schema 与上游逐字节相同。 |
| 生产验收归档 | P5.3 当时全量回归 66 文件、1,287 项通过。P4 验证受控生成和人工送达，P5.3 验证自然语言 CPCA、显式 CPCA、开放性 Native 与 Flash 回退澄清。运行记录见第 4 节。 |

来源为 [DSH 路由测试](../tests/task-plans.spec.ts)、[业务 Job 测试](../tests/business-jobs.spec.ts)、[CPCA 测试](../tests/cpca-briefing.spec.ts)、[Prepare](../tests/prepare.spec.ts)、[Skill](../tests/skill-routing.spec.ts)，以及 Service `jobs/tests/test_production_job.py`、`workspace/tests/test_vehicle_sales_monitor.py`、`test_cpca_briefing_loader.py`、`test_cpca_market_retail_poster_job.py`、`test_monthly_market_report.py`，Data `tests/test_cpca_{refresh,ingest}.py` 和 Knbase `tests/resolve-url.test.mjs`。测试与隔离探针使用 fixture、本地临时目录、替身或现有只读产物。

## 2. 各业务项目能力盘点

### mashang-service

- **订单、配置和客资。** `workspace/business_scripts/vehicle_sales_monitor.py` 提供 `--snapshot`、`--series`、`--phase`、`--as-of` 及 JSON Result Contract。`launch-monitor` 是实际 Prepare Profile 的官方入口。累计锁单包含已审批退款的订单，留存口径单列，用户车按订单类型拆分。`presale_intention_funnel.py` 和 `workspace/utils/monitors/presale.py` 处理小订池、留存及转化。另有 `daily_lock_count.py`、`lock_by_model.py`、`monthly_sales_order_type_to_feishu.py` 的 JSON 提前返回路径，以及 `shared/operators/assign_conversion.py` 的日期区间聚合。对内车系、代际、开票、锁单和小订需分别复用 `business_definition.json`、`metrics.json` 与对应算子。 [Prepare 示例](../examples/workspace-profiles/mashang-service.example.json) · [本地工作区准备实现](../src/prepare/workspace.ts)
- **结构、配置和价格。** 生产 `order_config_ratio` 通过 `dataPreparation.ensure` 取得或复用只读分析快照，由 `query.py` 解析车系、时间窗、指标、配置维度并按订单号去重，输出分组、分母、缺失与覆盖。当前 Tool 的结果 Schema 较宽，未指定快照时存在历史回退路径，`refresh=true` 可写生产。候选先固定只读快照。`ls8_configuration_selection_report.py` 是针对 LS8 的固定报告，适合做对照。`atp_price_report.py` 已有按车型、月份/区间的 JSON/CSV/HTML 路径，数据来自内部订单与开票口径。终端 TP 来自 TP&MIX-ways 月表，需单独定义加权口径。 [配置 Tool 契约](../plugins/order-config-ratio/index.js#L111) · [计算入口](../plugins/order-config-ratio/query.py#L1179) · [数据准备](../plugins/dsh-data-prep/index.js)
- **数据更新与运维。** Service `jobs/config/jobs_config.json` 有 11 个 `feature_jobs`（含海报和 `daily_lock_count`）。DSH 直跑使用其中四项刷新，海报作为跨项目子 Capability。其余 Service 条目包括单表订单、下发线索、库存、试驾，和 Tableau HS 范围更新。`data-status`、`dataset_validate.py --json` 已可查就绪/新鲜度。`data-pipeline` 会更新、校验并写飞书多维表/发通知，`daily-ops` 再加监控。macOS 控制与 `sales_scheduler.py` 独立：11-19 调度归档有四环节退出码 0，11-27 09:43 有 macOS `daily` 完成记录。最后保存的 scheduler health 为 `OFFLINE`，其时间早于该次手工运行。DSH Profile `schedule.json` 仅留有一项 `inactive` 任务。批量调度、手工运行和 Job 回执分别计数。 [macOS 运维入口](../scripts/business_runtime.py) · [调度控制](../scripts/scheduler_service.py)
- **市场和报告。** `shared/loaders/tp_and_mix_ways_loader.py` 读取注册与 Parquet，六张月表按车辆、品牌、地区、能源等各自粒度维护，可支撑车型趋势、市场同比和终端 TP 的标准查询。`run_monthly_market_report.py`、`monthly_market_report_queries.yaml`、`watchlist_brand_monthly_report.py` 与 `tesla_wholesale_export_report.py` 有实际 CLI 或固定输出，后两者分别依赖归因合同和本地月度 CSV。`cpca_weekly_early_signal.py` 生成候选事实，数据来源与 Canonical CPCA 发布链分开。上市深挖的 CLI/报告代码和 CM3、LS8Neo Result Contract 样本已存在。`refresh-and-analyze`、`vehicle-launch-deep-dive`、`launch-user-profile-insights`、品牌 HTML、公文渲染、搜索和图表 Skills 支持组合型 Worker 任务。通用 Feishu、通知、OCR、搜索、图表与文档渲染是可重用底层能力。业务需求需给出稳定的输入与交付物。

### mashang-data（CPCA / MIIT）

- **CPCA。** 生产 `scripts/cpca_refresh.py` 官网增量和 `scripts/cpca_ingest.py` 受管 Markdown 摄入共用 pipeline、事务发布、锁及标准出口。`scripts/validate_cpca_briefing.py` 校验期次、来源及业务数值。CPCA 子模块 `cfdf96e` 中包含官方和 legacy 回填、`build_standard_dataset.py`、`export_weekly_retail.py`、`coverage_audit.py` 和 `render_report.py`。后者可在已有最新期的标准表上固定渲染 HTML，指定历史期需同一期标准表。`cpca-weekly-ingest`、`cpca-weekly-report`、`cpca-official-history`、`cpca-legacy-history` 各对应这些维护或报告任务。Data 官方更新及摄入已经由 CPCA 父 Job 暴露，现阶段沿用该父入口。 [CPCA 回执](../contracts/cpca-refresh.v1.schema.json) · [摄入回执](../contracts/cpca-ingest.v1.schema.json)
- **MIIT。** 子模块工作树 `f7754c3`。`Makefile` 串接扫描、批次归档、EIDC/正式来源取数、车辆数据/宽表与分类报告，`scripts/00_run_gov_batch.py` 接公告 URL，也有 Workbench 批次流程。`scripts/09_generate_category_report.py` 能按批次、分类生成 HTML，依赖批次数据、税信息和分类配置，`runs/batch_*.md` 及 Workbench SQLite 表显示有独立项目运行记录。当前 DSH 的 Data Capability 包含 CPCA 三项，MIIT 未经宿主受管和 Source 授权。批次报告可先补齐完整性与结果契约。发布型长流程继续由原项目调度、Workbench 和操作员维护。

### mashang-knbase

- `server/fetch-engine/cli.js --managed` 调用 `managed.js`，以固定输出根、超时和请求编号产出单行 v1 回执与 Markdown。已在 CPCA 父任务中由微信原文验证。独立“给我这篇公众号原文的 Markdown”可复用同一 Capability，并为该请求单独确定原文交付权限与大小限制。 [解析回执](../contracts/resolve-url.v1.schema.json) · [CPCA 绑定](../src/app/managed-projects.ts#L30)
- `server/search.mjs` 与 `/api/search` 提供资料库搜索。`scripts/knbase.mjs` 管理服务，Web 的 `import-link`、文件导入和卡片编辑可写 library，`myknbase-editor`、`todayai-weekly-weibo` 还涉及选材、摘要和归档迁移。本地 `local.knbase.web` 与 DSH 父任务的受管解析属于不同入口。固定检索缺 Source 到资料访问范围的契约。人工编辑、开放式综述和批量归档继续走 Native 或原应用。

## 3. Business Job 成熟度矩阵

**Production Ready** 按真实 Source 自然语言请求、确定性业务结果和原线程生产回执认定。**Registered** 指 DSH 已注册，余下差项见表。**Ready** 指现有代码已能完成列定的业务边界，后续主要工作为固定宿主入口、参数约束与回执投影。**Partial** 需新增业务契约、补流程或进一步验证依赖。**Native Only** 保留上下文推理或原运维入口。表中「共用」表示 Luna 与 Flash 都在候选目录，`*` 表示拟注册 Job ID。「未验」指未见对应需求的 DSH Fast Path 生产验收。

| 业务项目 | 业务需求 | Job ID | Capability / 源码证据 | 成熟度 | Decision 接入 | 生产验收 | 缺失能力 | 建设优先级 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 跨项目 | CPCA 官网/原文更新与条件预检 | `cpca-weekly-briefing` | Knbase resolve、Data ingest/refresh/validate、Service poster | Production Ready | 共用 | P5.3 已通过，P4 已验证续跑 | Flash 实际执行成功可补测 | 已交付 |
| Service | 刷新订单及下发线索 | `data-refresh-daily` | `jobs.production` → `make data-refresh-daily` | Registered | 共用 | 历史刷新成功，Fast 未验 | 真实自然语言及逐数据集截止回执 | P1 |
| Service | 单独刷新配置 | `data-refresh-config-attribute` | `jobs.production` → 配置单表 | Registered | 共用 | 历史刷新成功，Fast 未验 | 明确刷新与重算边界、生产路径验证 | P1 |
| Service | 单独刷新锁单归因 | `data-refresh-lock-attribution` | `jobs.production` → 归因单表 | Registered | 共用 | 未见独立运行 | 仓库内执行及真实 Source 验收 | P1 |
| Service | 刷新 TP&MIX-ways 六表 | `update-tp-and-mix-ways-dataset` | `update_tp_and_mix_ways_tableau.py`、分层校验 | Registered | 共用 | 历史重试成功，Fast 未验 | 逐表月份回执，目标月份表达及发布校验 | P1 |
| Service | 上市以来累计锁单、用户车与占比 | `launch-lock-summary` * | `vehicle_sales_monitor.py --snapshot`、`launch-monitor` | Ready | 待接 | Native 已用 | 快照版本、截止及口径字段直出 | P0 |
| Service | 按座位、款式、内饰等维度查订单 Mix | `order-config-mix` * | `order_config_ratio/query.py`、`data_prepare`、配置语义 | Ready | 待接 | Native 已用 | 宿主只读入口、分母与缺失强校验 | P0 |
| Service | 只刷新订单 | `data-refresh-order-data` * | Service `data_refresh_order_data`、单表 Make target | Ready | 待接 | Service 独立记录成功 | DSH 注册、明确写入授权、逐表回执 | P0 |
| Service | 查询累计小订和留存 | `presale-intention-summary` * | `vehicle_sales_monitor.py` 预售模式、`presale_intention_funnel.py` | Ready | 待接 | Native 已用 | 固定代际及统计状态、验证预售窗口 | P1 |
| Service | 只读查询数据集截止和新鲜度 | `dataset-freshness-status` * | `data-status`、`jobs.production.dataset_snapshot`、`dataset_validate.py --json` | Ready | 待接 | Native 已查 | 列定 dataset ID、区分 mtime/业务截止 | P1 |
| Service | 指定日期的锁单量 | `daily-lock-count` * | Service `daily_lock_count` 配置和 JSON Result Contract | Ready | 待接 | 同源 CLI 在 Native 使用 | 明确单日边界、净留存字段可选 | P1 |
| Service | 指定月份的用户车开票数量 | `monthly-invoice-count` * | `monthly_sales_order_type_to_feishu.py --format json` | Ready | 待接 | Native 需求已执行 | 固定 JSON 分支、开票指标及用户车过滤 | P1 |
| Service | 固定月度/年度内部开票 ATP 报告 | `internal-atp-report` * | `atp_price_report.py`、`shared/operators/atp_analysis.py` | Ready | 待接 | Native 启动 CLI 有记录 | 明确数据时点和期段，隔离产物 | P1 |
| Service | 只刷新下发线索 | `data-refresh-assign-data` * | Service `data_refresh_assign_data`、单表 Make target | Ready | 待接 | 未验 | 独立需求样本、生产授权与回执 | P1 |
| Service | Tesla 月度批发/零售/出口固定报告 | `tesla-monthly-report` * | `tesla_wholesale_export_report.py` 本地 CSV、JSON/HTML | Ready | 待接 | 未验 | 固定数据表和产物范围、显示来源与截止 | P1 |
| Service | 车型月度走势、市场与新能源同比 | `tp-mix-monthly-market-query` * | TP&MIX-ways loader、模型/能源两种粒度、历史 Native 查询 | Partial | 待接 | 未验 | 统一车型映射、同比规则、截止与可选固定图 | P1 |
| Service | 下发线索月度同比 | `assign-leads-yoy` * | `assign_conversion`、`assign_conversion_analysis.py` | Partial | 待接 | Native 有结果 | 同比窗口、缺日与零基数、结构化结果 | P1 |
| Service | 固定月度市场简报 | `monthly-market-report` * | `run_monthly_market_report.py`、查询 YAML、月报测试 | Partial | 待接 | 未验 | 固定输入版本、缺图/缺数降级、稳定产物清单 | P1 |
| Service | 当日经营观察预检 | `daily-observation-preview` * | `observe-dry-run`、`skills_order_observation_daily.py` | Partial | 待接 | Native 流程核对，已运行调度链 | 结构化只读回执、预测失败与空数据状态 | P1 |
| Service | 标准未售库存/库存变化报告 | `inventory-availability-report` * | `make inventory-status/inventory-report`、`dealer_unsold_inventory.py` | Partial | 待接 | 未验 | 库存时点、仓/店范围与本地输出契约 | P2 |
| Service | 固定窗口锁单归因摘要 | `lock-attribution-summary` * | `lock_attribution_analysis.py`、`make lock-attribution` | Partial | 待接 | 未验 | 归因枚举、匿名聚合、发布时间窗 | P2 |
| Service | CPCA 早源监测事实（非正式期次） | `cpca-early-signal-facts` * | `cpca_weekly_early_signal.py`、`--capture-json` | Partial | 待接 | 未验 | 来源证据、估算标记、与正式数据的隔离 | P2 |
| Service | 固定 D1/D5 上市核心报告 | `vehicle-launch-milestone-brief` * | `launch_deep_dive.py`、`launch_deep_dive_report.py`、已有样本 | Partial | 待接 | 样本可查，Fast 未验 | 阶段和数据版本冻结、可用性 gate、解释字段范围 | P2 |
| Service | 品牌关注清单月报 | `watchlist-brand-monthly` * | `watchlist_brand_monthly_report.py`、watchlist YAML、历史归因 JSON | Partial | 待接 | 样本可查，Fast 未验 | 指定版归因输入、缺失语义及发布隔离 | P2 |
| Service | 先刷新再做开放诊断或上下文重算 | — | `refreshSnapshot`、`refresh-and-analyze`、Native Tool 链 | Native Only | Native | 历史任务可查 | 工作范围依赖上下文，优先迁移其中可单独请求的读写能力 | Deferred |
| Service | 全量更新、库存/试驾等运维刷新、正式日报同步与监控推送 | — | `allupdate`、Service 更新配置、`sales_scheduler.py`、macOS 控制 | Native Only | 原运维入口 | 运维运行可查 | 批量写入、通知和外部表格订阅需独立授权，当前沿用原运维入口 | Deferred |
| Service | 开放性上市归因、竞品研究、预测及用户画像 | — | `launch_deep_dive.py`、`market_state_assessment.py`、各 forecast 算子 | Native Only | Native | Native 任务可查 | 需研究方法、证据取舍及解释，固定事实子查询可复用 | Deferred |
| Service | 数据治理、代码和仓库变更 | — | updater、raw guard、GitHub Ticket | Native Only | Native | 历史工单可查 | 变更与验证范围依个案确定 | Deferred |
| Data / CPCA | 基于已齐备最新期标准表生成固定 HTML | `cpca-latest-retail-html` * | CPCA `scripts/render_report.py`、标准表与期次 JSON | Ready | 待接 | 未验 | 最新期一致性、隔离输出；历史期须先有同版标准表 | P1 |
| Data / CPCA | 两指定可比期的零售指标事实查询 | `cpca-period-facts` * | Canonical briefing v1、period JSON | Partial | 待接 | Native 有比较实例 | 指标窗口与可比性错误、明确零售范围 | P2 |
| Data / MIIT | 对已齐备批次生成分类报告 | `miit-batch-category-report` * | `09_generate_category_report.py`、既有批次记录 | Partial | 待接 | 项目内有运行证据 | 批次完整性、数据依赖、受管 Capability 与产物清单 | P2 |
| Data / CPCA | 历史回填、冲突修复、不同统计窗的原因解释 | — | `fetch_*_history`、`coverage_audit.py`、原生分析 | Native Only | Native/原维护入口 | 比较与分析样本可查 | 来源冲突与业务解释需人工判断 | Deferred |
| Data / MIIT | 从新公告取数、归档、补税及发布全流程 | — | `miit-run`、`00_run_gov_batch.py`、Workbench | Native Only | 原运维入口 | 项目内有运行证据 | 外部取数、缺件处理、发布权限与恢复 | Deferred |
| Knbase | 把单篇有效公众号原文交付为 Markdown | `wechat-article-to-markdown` * | `--managed`、`resolve-url.v1` | Ready | 待接 | CPCA 子步骤已验 | 独立交付权限、大小及内容格式 | P1 |
| Knbase | 指定资料库范围的条目查找 | `knbase-library-lookup` * | `server/search.mjs`、`/api/search` | Partial | 待接 | 未验 | Source 到库/目录的 ACL、字段与结果上限 | P2 |
| Knbase | 开放资料综述、编辑、周度素材选编和归档 | — | 编辑/周报 Skills、`import-link`、资料库写入接口 | Native Only | Native/原应用 | 无 DSH Fast 记录 | 内容取舍和可变的资料操作范围 | Deferred |

| 业务项目 | Production Ready | Registered | Ready | Partial | Native Only | 需求条目 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 跨项目 CPCA | 1 | 0 | 0 | 0 | 0 | 1 |
| Service | 0 | 4 | 10 | 9 | 4 | 27 |
| Data / CPCA | 0 | 0 | 1 | 1 | 1 | 3 |
| Data / MIIT | 0 | 0 | 0 | 1 | 1 | 2 |
| Knbase | 0 | 0 | 1 | 1 | 1 | 3 |
| **合计** | **1** | **4** | **12** | **12** | **7** | **36** |

跨项目 CPCA 只计一个父 Job。Service 的 `feature_jobs`、Worker Skill、调度计划和 CPCA 的五个子 Capability 均按所在层级记录。同一业务的原始脚本、CLI 别名与算子不重复计为候选。旧版 LS8 Mix 专用刷新操作已经退役，现有组合请求复用通用 Worker 快照操作。P0 只读 Mix 复用同一查询实现。 [Worker Tool 入口](../src/app/tools/executor.ts) · [快照回归](../tests/business-jobs.spec.ts#L166)

## 4. 历史任务需求与执行路径

### 4.1 覆盖范围与归并方法

目标窗口为 **10-29 至 11-27**，按北京时间自然日计。生产 `orchestrator.sqlite` 以 `mode=ro` 读取单个事务（含 WAL）。保留的 Trigger 跨 **11-02 16:56:43 至 11-27 14:35:35**，共 317 条，其中人类消息 268 条。共有 45 个 Ticket，其中 8 个为非人类 Prepare 回归，2 个为人类发起且正文明确标为 LS9 Prepare 回归，4 个为入口验收、仓库结构/访问盘点或数据生产契约治理。其余 **31 个 Ticket** 对应 31 条人类主业务 Trigger，另有 **2 个 Fast 完成**与 **1 个仅附链接的澄清请求**。同一 Ticket 的后续回复、重复投递、现有 Ticket 续问和独立操作员 CLI 另作旁证。P4/P5 的真实业务验收样本保留并标明用途。

关联用 `ticket.origin.triggerId` → `trigger.id`，并以 `kv` 的 `task-plan:<triggerId>`、`task-execution:<ticketId>`、Outbox 的 `triggerId`、`jobResult.runId` 和 Job 回执核对路径。旧 Ticket 无统一路由字段时用接单结果、Worker 或 Prepare 记录确认 Native。读取的 317 条中包含一般聊天、观察消息与重复输入。机器人未入的群、窗口前段和其他部署的业务数据无法覆盖。历史分布代表样本中的任务数。

### 4.2 实际需求、耗时、调用和 Token

每行以主任务为频率单位。Native 耗时为原 Trigger 至首个 `ready` Worker 报告，表中为有值样本的中位秒数。失败、停止、澄清及无 `ready` 的样本单列或留空。Worker 用量按整张 Ticket 的本地 `session.v4.jsonl.zstd` 聚合，含其追问和重试。调用数统计 `assistant/message`、`assistant/attempt`、`compaction/start` 事件；后两种可无用量。已知 Token 使用事件 `totalTokens`，缺该字段时加总回执的输入、输出、缓存读写。Worker 总计与首个报告耗时采用不同观察粒度。除第 4.4 节发布样本外，多数历史主 Session 调用和 Token 无法稳定归属到具体请求。

| 主要需求（Native） | 次数 | 首个报告中位耗时（秒，覆盖） | Worker Session 覆盖 | Worker 调用事件（有用量） | 已知 Token | 可追溯 Ticket 前缀 |
| --- | ---: | --- | --- | ---: | ---: | --- |
| 锁单数量、上市累计与用户车口径，含按车系月查和一次刷新后查询 | 4 | 294.1（4/4） | 4/4 | 159（152） | 11,492,462 | `9ce7ee9e` `ba5602e2` `90f3d37e` `1f318b19` |
| 预售小订累计 | 1 | 250.2（1/1） | 1/1 | 54（54） | 6,364,821 | `b4f186c3` |
| 锁单结构和订单配置 Mix，含款式/轮毂、内饰、座位、近 7 日结构及一次配置刷新后重算 | 10 | 328.6（10/10） | 10/10 | 546（545） | 57,873,030 | `0d399ecd` `ed4bb820` `4048ca32` `37b283ba` `37f7415f` `f8785fe5` `537732d6` `6f7f0f18` `01ac274d` `0e9589db` |
| 订单/TP&MIX-ways 更新、刷新后查测试单 | 5 | 412.6（4/5） | 5/5 | 254（254） | 22,826,066 | `2961b082` `40c1559e` `b3026ce5` `32be26f4` `ef18698c` |
| 更新并产出每日观察 | 1 | —（0/1） | 1/1 | 27（27） | 1,880,111 | `18715a46` |
| 用户车月度开票、下发线索同比 | 2 | 113.5（2/2） | 2/2 | 34（34） | 1,538,456 | `51075d0b` `b74d559d` |
| 内部 ATP、终端 TP | 2 | 316.5（2/2） | 2/2 | 126（125） | 9,808,003 | `3b55ba1c` `6c4c98be` |
| 车型月销量走势、市场及新能源同比 | 3 | 152.5（3/3） | 3/3 | 83（83） | 4,295,175 | `b1f02152` `cb914dc7` `9fd10590` |
| CPCA 更新预检和近两期开放对照（P4/P5 验收） | 3 | 123.9（2/3） | 2/3 | 76（65） | 4,188,042 | `77ed8150` `6e3d9ac6` `b34792d7` |
| **样本合计** | **31** | **28/31 有首个报告** | **30/31** | **1,359（1,339）** | **120,266,166** | |

其中两条 LS9 上市累计需求分别出现在 11-03、11-05，另有同类追问及明确标注的 Prepare 回归。LS8/LS8Neo、CM3、DM2 反复出现同一类结构问题，只变化时间窗、动力、维度或订单口径。座位比例追问、LS8 内饰重跑、CM3 复查、指定月份重试均保留在原 Ticket 的会话。`3b55ba1c` 的主请求先找 ATP 脚本，后续明确要求执行 1–10 月报告，整张 Ticket 归入价格/ATP。`77ed8150` 于 P4 先进入旧 Native 接单，后由操作员按原 Trigger 恢复生产 CPCA 父 Job。原接单、恢复执行及获授权重绘分别保有记录。 [P4 路由与恢复](017-cpca-p4-production-acceptance.md)

### 4.3 已有标准能力上的 Native 开销

| 证据样本 | 重复操作和迁移价值 |
| --- | --- |
| `90f3d37e`、`cf4f2809`（后者为回归） | 实际调用 `vehicle_sales_monitor.py` 查询上市累计。`90f3d37e` 有 11 次 Worker 调用、14 次已落盘工具调用。`cf4f2809` 另有 1 次数据文件搜索和多次文档/入口检查。固定快照与权威口径可由宿主一次提供。 |
| `01ac274d`、`6f7f0f18`、`0e9589db` | CM3 内饰可由 1 次 `order_config_ratio`、3 次工具调用、4 次 Worker 调用完成。对比复杂样本，`6f7f0f18` 有 5 次配置 Tool 调用（含 2 次报错）和 14 次带 `grep/rg` 的 shell 调用，已出现同一工具入口的多处搜索。`0e9589db` 有 55 次已落盘工具调用，含 12 次配置查询、反复读同一 Prepare 文件、3 次针对配置工具的代码搜索，另有 1 次压缩。近 7 日开放性结构分析仍可能需要多维推理，单维只读 Mix 已有直接路径。 |
| `b3026ce5`、`ef18698c` | 前者重复定位 `business_job` 的 allowlist 和定义，最终通过 `data-refresh-daily` 运行。后者反复搜索 TP&MIX-ways 的 Job、Make、注册和说明，历史两次 Service 运行中一次失败、一次成功。76 次 Worker 调用覆盖该 Ticket 的续问与重试。用户指定目标月，现行 Fast 未提供月参数。补的是范围验证和逐表月份回执。 |
| `b1f02152`、`9fd10590` | 各有 2 次 `data_prepare`。前者重复定位六表的业务文档、注册和市场数据路径，后者多次读取同一六表注册文件来生成月销量图。固定粒度映射和一次性准备可省去脚本探查。 |
| `6e3d9ac6`（P5.1） | 同一 CPCA 目标的 Native 日志有反复查工作区、生产 Job 目录和指令入口。P5.3 的自然语言 Fast 完成同一范围，提供可直接核实的端到端节省。 |

证据来自上述 Ticket 的 `execution-timings`、Worker Session 和 `prepare/<ticket>.json`。工具数取落盘的完成调用；`rg/grep` 计含该命令的 shell 调用，可能包含同一命令中的多项检查。事件未标记每次检索的必要性，报告只用重复入口定位、重复文件读取及可复用 CLI 推断可省的步骤。不同口径或失败恢复中的计算可能有必要。CPCA 同请求对照之外，候选节省量待实测。

### 4.4 P5.3 生产样本与同请求对照

| 样本 | 实际结果 | 全链路模型调用 | 已知 Token | 入队至业务完成 | 飞书原消息至回执 |
| --- | --- | ---: | ---: | ---: | ---: |
| 11-27 14:31 仅发公众号链接 | Luna 置信度不足，Flash 选 CPCA，宿主澄清 | 2 | 937 | — | 5.552 秒（至澄清回复） |
| 11-27 14:34 CPCA 原文更新、已最新则预检 | Luna → Fast，`no_new_data` 后 `preflight_passed` | 1 | 490 | 3.288 秒 | 5.263 秒 |
| 11-27 14:35 近两期乘用车/新能源零售比较，并解释统计窗 | Luna → Native，Worker 出具事实和解释 | 28 | 3,543,742 | 116.523 秒 | 122.626 秒 |
| 11-27 14:35 显式请求指定期次预检 | 显式命令 → Fast，`preflight_passed` | 0 | 0 | 0.348 秒 | 2.342 秒 |

两个 Fast 请求由本地 Outbox 记录送达，生产验收飞书回读核对了各自的原消息。开放性 Native 的 28 次包括 Luna 1 次、DeepSeek Flash 主 Session 接单/交付 4 次、Worker 23 次。澄清的 937 Token 由 Luna 432 加 Flash 输入 253、输出 124、缓存读 128 得出。

同一 CPCA 原句在 P5.1 生产 Native 记录为 **40 次模型事件（含 2 次无用量压缩）、4,661,012 已知 Token、129.975 秒到业务完成、146.236 秒飞书端到端**。在 P5.2 隔离 Fast 用 8.325 秒、1 次模型决策。P5.3 生产 Fast 用 3.288 秒到业务完成、5.263 秒端到端，分别较 P5.1 降低 **97.5%**、**96.4%**。这是逐次对照，同一 Ticket 后续追问已排除在此对照之外。 [P5.3 性能口径](018-p53-production-baseline.md#同请求性能对照)

本地归档索引为 `.artifacts/p5-3/release.5AYIfR/{acceptance.json,native-models.json,feishu-*.json,production-acceptance.md}`、`.artifacts/p5-2/acceptance.json`、`.artifacts/cpca-p4/{production-official-check.json,feishu-routing-recovery.json,feishu-delivery-verification.json}`。原始消息、运行人身份、正式业务结果及生产资产保留在本地状态和验收目录。

## 5. Fast Path 覆盖率

| 指标 | 分子 / 分母 | 结果与适用范围 |
| --- | --- | --- |
| DSH 已注册 Business Job | 4 个 Service + 1 个 CPCA 父 Job | **5** |
| 已接入自然语言 Fast Path（候选及可达性） | 5 / 5 个注册 Job | **100%**。代码已接入共用 Decision，并具备宿主参数和直跑分支。 |
| 真实自然语言 Fast 生产验收 | 1 / 5 个注册 Job | **20%**。CPCA 已通过；四项 Service 待验。 |
| 候选存量 | 12 Ready、12 Partial | **24 个**拟建候选。另有 7 个 Native Only 需求条目。 |
| 最近 30 日可核实执行样本 Fast 覆盖率 | 2 Fast /（2 Fast + 31 Native） | **6.1%**，含显式命令和真实发布验收，按进入执行路径计。自然语言 Fast 贡献为 **1/33（3.0%）**。 |
| P5.3 切换后已知执行样本 | 2 /（2 Fast + 1 Native） | **66.7%**。样本均为发布验收。若按进入 Decision/显式路由的请求数纳入 1 个澄清，则为 2/4（50.0%）。 |

上述实际任务覆盖率的分母排除日常聊天、跟帖、纯澄清、服务定时任务、单独运维 CLI 和明确标注的非业务回归。P4 恢复的同一请求按原 Native 接单记一次。运行记录的可见性和 v0.2.0 上线时长限制了对正式用户采纳率的推断。

## 6. 下一阶段建设路线图

### 6.1 建设顺序

| 优先级 | 建设动作 | 依据与验收目标 |
| --- | --- | --- |
| P0 | 接入只读配置 Mix、上市累计锁单、独立订单刷新。先上线两条只读查询，再验证单表写入。 | Mix 与锁单需求重复出现，已有计算或官方查询入口。订单单表刷新有真实 Service 成功记录，能避免扩大写入范围。分别用原始自然语言样本和当前 Canonical 口径验收。 |
| P1 | 先补现有四项刷新 Job 的生产路径验收和数据截止回执；按需求进入小订、市场月查询、数据新鲜度、月度开票、日报预检、客资同比与固定报告。 | 已注册项可先通过 fixture 覆盖每个候选的 Luna 和 Flash、权限和回执，再在获授权时做生产回放。市场月查询先固定车型月度与全市场/新能源月度两类请求。逐月范围的 TP&MIX 更新单列合同，在能验证六表最大月和指定目标月之前，由用户选择刷新最新或澄清。 |
| P2 | 补 MIIT 分类报告、CPCA 可比期事实、早源及归因等业务契约。推进固定上市里程碑、库存与品牌报告的输入版本化。 | 这些能力存在脚本与结果样本，数据依赖或业务判断还需收敛。按数据所有方和现有受管入口逐项接入。 |
| Deferred | 开放性研究、需要上下文的刷新后重算、全量写入、调度发布及知识库编辑继续保留原入口。 | 正常 Native 可以调用已受控的底层能力。正式 CPCA 续跑沿用 P4 的人工授权与审核。 |

### 6.2 前五个候选的建设与验收

工作量为规划人日，按现有 runner、计算代码和测试夹具可复用估计，包含代码、定向回归与一次获授权的验收准备。生产许可等待、上游数据修复及排期另计。

#### 1. P0 · `order-config-mix` · 2–3 人日

- **请求示例。** “查 LS8 增程近 30 天用户车锁单的五座、六座占比。”或“查 CM3 上市以来用户车锁单内饰 Mix。”
- **现有能力与开发仓库。** DSH 的 `plugins/order-config-ratio/query.py` 与 `data-prep`，Service 的代际、配置语义和快照数据。优先在 DSH 把同一查询入口接到现有 Business Job runner。Service 负责口径 fixtures 和必要的语义映射修订。
- **契约。** 首版限定单个车辆/代际、一个维度、明确指标或默认锁单、受支持的时间窗、可选订单类型。动力拆分仅用于已有支持的座位场景。宿主绑定只读快照、数据截止与质量；`refresh`、任意路径、输入快照地址都由宿主控制。结果需包含每个分组的数量和分母、缺失数、覆盖率与过滤规则。
- **验收。** 在同一份快照上逐项对齐 Worker Tool 结果，覆盖五/六座、内饰、未知代际和缺配置数据。两种 Decision 接入测试均核对本地参数校验。真实 Source 路由过程中只准备一次快照、执行一次查询，返回可复核的数字与截止，通用 Worker、执行模型和生产刷新均为零。

#### 2. P0 · `launch-lock-summary` · 1–2 人日

- **请求示例。** “查 LS9 自上市以来累计锁单，分别给我全量、用户车和用户车占比。”
- **现有能力与开发仓库。** Service `vehicle_sales_monitor.py --snapshot` 与 `launch-monitor`，DSH Prepare 已识别官方查询。Service 核对 Result Contract 和代际别名，DSH 建设参数、快照绑定和固定回复。
- **契约。** 固定 `generation` 与 `as_of`，首版仅 `since_launch`，输出上市开放起点、业务截止、总锁单、用户车、占比及单列留存。快照缺失、车型歧义或发布时间不完整应成为明确状态。
- **验收。** 同一快照对齐官方入口的 LS9 历史样本。验证 LS9 代际歧义、数据为空、退款对累计与留存的区别。真实 Source 一次确定性查询，保留快照版本与时间范围，通用 Worker 和外部推送为零。

#### 3. P0 · `data-refresh-order-data` · 1–2 人日

- **请求示例。** “请更新订单数据，只刷新订单表，完成后告诉我数据截止到什么时候。”
- **现有能力与开发仓库。** Service `data_refresh_order_data` 已在 `jobs/config/jobs_config.json` 注册，`jobs.production` 有独立单表支持及 11-26 成功记录（`dsh-recover-…`，27.94 秒）。DSH 接入现有 Service Job 表、两种 Decision 候选及回执，Service 保持单表边界。
- **契约。** 自然语言只承诺 `order_data`；显式命令无额外参数。授权绑定 Source 发送者和明确写入请求。区分成功、无新数据、正在执行或失败，返回前后业务截止、是否新增、运行编号。较大的订单/线索联刷仍由 daily 处理。
- **验收。** 隔离测试验证运行参数只有订单范围，拒绝未授权请求，失败、超时及同 Trigger 重送保持同一执行关联。获授权的生产验收确认 `before/after` 的目标均只有订单表、无额外发布，回执命中原线程，通用模型调用为零。

#### 4. P1 · `tp-mix-monthly-market-query` · 3–5 人日

- **请求示例。** “查询极氪 7X 今年各月上险量，生成固定柱状图。”或“查 2026 年 10 月乘用车和新能源上险量，各同比去年多少？”
- **现有能力与开发仓库。** Service TP&MIX-ways registry、loader、模型月表、市场能源月表及图表能力。Service 完成固定查询、车型口径和输出，DSH 接入现有 Business Job 目录。
- **契约。** 显式区分 `model_monthly` 与 `market_yoy`、固定上险指标及车型别名、起止月、同比基期和国家市场范围。结果包含截止、渠道口径、缺月与零基数状态。图为可选的固定样式，数字以结构化表为准。内部 ATP 与终端 TP 分别定义业务合同。
- **验收。** 用固定六表快照对齐小鹏 GX、极氪 7X 和 10 月整体/新能源的现有可复核查询。验证未匹配车型、缺月、重复粒度、缺去年基期、图表数据一致性。真实请求一次快照准备、一次查询，无更新或通用 Worker。

#### 5. P1 · `presale-intention-summary` · 1–2 人日

- **请求示例。** “查 LS8 NEO 截至现有数据日的累计小订，单列退款后留存。”
- **现有能力与开发仓库。** Service `vehicle_sales_monitor.py` 的 presale 模式、`utils/monitors/presale.py`、`presale_intention_funnel.py`。Service 固定事件时点和阶段口径，DSH 接入只读宿主、候选与回复。
- **契约。** 参数为一个显式代际和可选 `as_of`，结果区分累计付款、退款及留存，并附预售区间、截止、数据快照。已进入上市或需按上市后继续追踪时，明确采用预售历史统计或请求澄清。现有 `--force-phase` 只由宿主从明确请求推导。
- **验收。** 对比同快照官方口径并覆盖预售中、已上市、取消和未知代际。复核 11-03 真实需求的别名解析，用 fixture 锁住退款与测试单处理，原 Source 回复带数据截止，全路径无生产写入或通用 Worker。

### 6.3 共用改造边界和验收指标

候选保持同一 Decision 目录与同一持久化 Job 调度机制。业务仓库负责计算、数据权威和结果合同。DSH 在当前 Job 执行分支内使用受管入口、固定 argv、参数白名单、只读快照及结果校验，再用现有 Outbox 交付。执行分支沿用 v0.2.0 的 Fast/Native 两条路径，Source 继续使用原有授权机制。

每个优先候选按同一冻结输入验证数值、权限、坏参数、重复请求、失败状态和原线程回执。按同一请求记录 Decision、队列至完成、完成至送达和各阶段调用/用量。读 Job 的目标为 0 通用 Worker、0 通用执行模型、0 生产数据写入。独立刷新 Job 增加目标数据集及副作用范围验收。持续统计以主 Trigger 归并，给日常任务、验收和显式命令保留可查询分层。无用量回执需显式保留分母和未知次数。

### 证据位置

| 证据 | 复核位置 |
| --- | --- |
| 架构、注册和部署 | [运行架构](007-architecture.md)、[任务计划](015-task-plans.md)、[业务 Job 契约](013-business-jobs.md)、[发布基线](018-p53-production-baseline.md)、生产 LaunchAgent 与 Profile |
| 生产主请求、路由及送达 | `.artifacts/superagent-setup/dsh-home/state/superagent/orchestrator.sqlite` 的 `trigger`、`disposition`、`ticket`、`kv`、`outbox`；`business-jobs/cpca-weekly-briefing/<run-id>.json`；P4/P5 本地验收归档 |
| Native 取数、工具和模型用量 | 同一状态目录的 `prepare/`、`execution-timings/` 及同一 `DSH_HOME` 的 `sessions/*/worker-<ticket-id>/session.v4.jsonl.zstd` |
| Service 执行与独立调度 | Service `logs/production-jobs/records/`（逐 `run_id` 去重）、`logs/scheduler/`；本库 `.artifacts/business-runtime/{controls,scheduler-health.json}` |
| 业务实现与测试 | LaunchAgent 指定的三个本机 checkout，以 §1.1 所列版本和工作树为准。另见各能力和矩阵所列脚本、CLI、Schema 与测试路径。 |
