# 013 Controlled production data jobs

This document records the audit and the minimal design that lets an authorized person refresh Mashang production data from Feishu or the DSH Web session without opening a terminal. It builds on [002 Authorization](002-authorization.md), [003 Execution](003-execution.md) and [011 Workspace preparation](011-workspace-prepare.md).

## Why the agent refused

Before this change, four independent layers prevented a production update:

1. **Worker prompt.** `prompts/work.md` said "No data updates, production jobs, repository writes or PRs." The saved team scope also said "Never modify production data, trigger formal data updates, run production jobs or deploy."
2. **No controlled tool.** The Executor had shell access but no registered business-job tool. The only safe-looking action was to ask the person to run `make data-refresh-daily` and `make data-status` in a terminal.
3. **Wrong directory.** Prepare creates a Ticket worktree from the clean checkout and copies declared data read-only. The worktree is for code and read-only queries, not the production checkout. Running `make` there would either fail or write into the wrong checkout.
4. **Sandbox and approval.** The worker's shell is `workspace-write` rooted at the DSH checkout, with approval `ask`. The production repository is outside that root. Even with the prompt relaxed, a direct shell write would be blocked or require an approval the Feishu flow could not complete.

The repository boundary is intentional: `mashang-service` owns business execution, while DSH-SuperAgent owns authorization, routing and delivery.

## Design

Two layers, each with one job:

| Layer | Owns | Does not own |
| --- | --- | --- |
| `mashang-service` `jobs/production.py` | Fixed job allowlist, production-root verification, cross-process lock, timeout, process-group termination, `make data-refresh-daily`, automatic `make data-status`, before/after dataset snapshots, JSON/JSONL logs | Who may ask, identity checks, chat routing |
| DSH-SuperAgent `src/app/business-jobs.ts` and `business_job` tool | Requester allowlist check, explicit-ticket check, job allowlist, direct execution, detached run and record recovery | Business command implementation, metric definitions, data files |

The order refresh job is `data-refresh-daily`:

```text
make -j1 data-refresh-daily   # order_data + assign_data, daily scope
make -j1 data-status          # automatic verification
```

No arbitrary command, shell string or user-supplied argv reaches either layer.

The separate `data-refresh-config-attribute` entry calls service Job
`data_refresh_config_attribute`, which refreshes and verifies only `config_attribute`.

### Refresh and analyze

The Worker loads `refresh-and-analyze` by name with the DSH `skill` tool
for a combined refresh and analysis request. It calls `business_job operation=refresh_snapshot`
with a fixed list of jobs and query datasets. For example, the LS8 plan uses
`data-refresh-config-attribute` and reads `config_attribute` plus `order_data`.
The lock attribution Job is also registered. No query text or user-defined command
is accepted by the tool.

### Worker business skills

The Worker preset adds the business checkout's `.opencode/skills/` to DSH's
existing filesystem Skill provider. Set `DSH_SUPERAGENT_BUSINESS_SKILL_DIR` to an
absolute path to override discovery independently of the production Job checkout.
Otherwise discovery uses `DSH_SUPERAGENT_BUSINESS_ROOT`, defaulting to
`~/Documents/github/mashang-service`. Set these variables in the DSH service environment.

Add a top-level `<name>/SKILL.md` with YAML frontmatter containing a lowercase
kebab-case `name` and a nonempty `description`. The provider lists valid skills
when the Worker requests its catalog, loads the file by name on demand and
watches for additions and removals. Keep business names unique and use the
`dsh-superagent-` prefix for built-in and team skills. A nearer DSH scope wins
a name collision. Within one scope, project `.dsh/skills` and `.agents/skills`
outrank runtime registrations, followed by the configured business directory
and then user directories. Built-in and team Skill registration is unchanged.

Discovery supplies instructions and resources. Production Jobs still require
the existing registered job IDs and authorization for the original human
trigger, and use the existing audit path.

The tool checks authorization for the whole plan before the first job. The
service copies registered datasets under the refresh lock and checks the copy
against each applicable verified run record. The host atomically binds one
analysis snapshot with the trigger, run IDs, file paths and cutoffs. Older
bindings remain intact after a failed refresh, verification or snapshot attempt.
Completed upstream writes remain in the service audit log. A continuation for
the same request can add a dependency refresh by naming the current snapshot
version. On success, pass the returned `snapshot_path` directly to a maintained
read-only query. The result includes the input version, metric cutoff and query
checks. Refresh results expose service command durations and host timings for
refresh/verification and snapshot binding.

## Authorization and direct execution

The Source user allowlist is the execution authorization. A person on it may ask in Feishu or the DSH Web session to run a registered regular job; `data-refresh-daily` is such a job.

1. The person sends an explicit request such as “更新订单数据”.
2. The existing gate admits the explicit request and creates a Ticket.
3. The worker calls `business_job operation=run`. The tool resolves the latest
   human request or the primary origin automatically. A known explicit
   `trigger_id` selects that request, including the primary origin on an
   origin-only Ticket.
4. The tool checks that the Ticket is live and explicitly authorized, that the job is registered and marked `approval: 'none'`, and that the request is a human on the current Source allowlist.
5. The service job starts immediately. There is no second confirmation, no pending state and no confirmation code.

A failed, timed-out or busy job is never retried automatically. A job marked `approval: 'required'` is refused until a high-risk approval path is implemented; the `approval` field is the extension point, and no current job uses it.

The tool is registered only on Executor Sessions, not on the main Session. An unauthorized person is stopped by the Source gate; if a message nevertheless reaches a Ticket, the tool rechecks the actor and refuses. Repeating the request, quoting text or using another chat does not add authority.

## Execution safety

- **Production root.** `DSH_SUPERAGENT_BUSINESS_ROOT` names the production checkout, defaulting to `~/Documents/github/mashang-service`. The service job refuses a path whose `.git` is a file, which excludes linked worktrees and submodules. It also requires `Makefile`, `.venv/bin/python` and the dataset registry, and verifies `git rev-parse --show-toplevel`.
- **Lock.** An `fcntl` lock at `logs/production-jobs/data-refresh-daily.lock` blocks a second refresh across processes. A busy run returns `busy` with the holder's PID and start time.
- **Timeout.** The service job allows 30 minutes by default and terminates the whole `make` process group on timeout. The DSH tool waits up to 35 minutes for the service record.
- **Logs.** Each run writes `logs/production-jobs/records/<run-id>.json`, `latest.json`, `<run-id>.log` and `events.jsonl`. `logs/` is already ignored by the business repository.
- **Verification.** The service job snapshots `order_data` and `assign_data` before and after. It reports `success` only when a row count or data cutoff advanced. A successful refresh that produced no new records is `no_new_data`, not a failure. A data cutoff regression or row-count drop is `verification_failed`.
- **No worktree writes.** The service job validates the root before writing any log. A Ticket worktree gets no run record and no production write.
- **Early failure is inert.** A failure before the first command, such as an unreadable dataset registry, records `failed` with `commands: []` and writes no dataset. The latest data time is left unchanged.

## Result contract

The service job returns one JSON object with:

- `status`: `success`, `no_new_data`, `failed`, `timeout`, `verification_failed` or `busy`;
- `latest_data_time` and `latest_data_time_by_dataset`;
- `before` and `after` snapshots for the daily datasets;
- `changed_datasets`, `new_data`, `warnings`, `commands`, `log_path` and `record_path`;
- `summary`, an operator-readable one-line result.

The worker reports the user-visible result and the actual latest data time. It must not call a `no_new_data` run an update that produced new records.

## Safe testing

- `jobs/tests/test_production_job.py` uses temporary repositories and temporary Makefiles. It covers success, no new data, failure, timeout, worktree refusal and a second process holding the lock.
- `tests/business-jobs.spec.ts` uses a fake runner. It covers explicit-only authorization, allowlisted direct execution, inferred/unauthorized refusal, unknown-job refusal, status recovery and the detached launcher.
- `python -m jobs.production check data-refresh-daily --repo-root <path>` validates the production root without writing.
- Do not run the real `data-refresh-daily` in a test. A real run is a production write; the allowlisted request itself starts it, with no second confirmation.

## Operational notes

- The DSH service must be rebuilt and restarted after changing `src/`; prompt files are read from disk, but the `business_job` tool is registered by the built runtime.
- Existing Tickets keep the prompt revision they started under. Start a new Ticket, or let an existing one receive a new model request after the prompt revision changes, to use the new instructions.
- The production job is local to the Mac. A sleeping or offline Mac cannot execute it; the request remains a pending Ticket until a worker can run it.
- The first explicit request is the write. There is no separate confirmation step, so the allowlist and the job allowlist are the complete authorization boundary.
- The job refreshes local datasets only. It does not write Feishu tables and does not send cards. `make data-pipeline` and `make daily-ops` remain separate, higher-side-effect entries and are not registered here.

## cpca-weekly-briefing

「全国乘用车市场零售简报」通过宿主的固定 Capability 编排三项业务。已启用 Source 的白名单用户可在私聊或以 @机器人开头的消息中发起。匹配成功的请求进入持久化队列。命令行复用同一个运行器。

### 项目与固定入口

| 项目 | 生产根与运行环境 | 授权入口 |
| --- | --- | --- |
| `mashang-knbase` | 默认是 Service 的平级目录 `mashang-knbase`。`DSH_SUPERAGENT_KNBASE_ROOT` 可覆盖，`DSH_SUPERAGENT_KNBASE_REPOSITORY` 默认 `zhangzihaoDT/myknbase`。`DSH_SUPERAGENT_KNBASE_NODE` 默认 `node`，需要 Node.js 22+ 和项目依赖 | `mashang-knbase.resolve_url` → `server/fetch-engine/cli.js --managed` |
| `mashang-data` | 默认是 Service 的平级目录 `mashang-data`。`DSH_SUPERAGENT_DATA_ROOT` 可覆盖，`DSH_SUPERAGENT_DATA_REPOSITORY` 可固定 origin。 `DSH_SUPERAGENT_DATA_PYTHON` 默认 `python3`，需要 Python 3.10+ 和 CPCA 资产 | `mashang-data.cpca.refresh` → `scripts/cpca_refresh.py`。 `mashang-data.cpca.ingest` → `scripts/cpca_ingest.py`。交叉验证调用 `scripts/validate_cpca_briefing.py --export <快照>` |
| `mashang-service` | `DSH_SUPERAGENT_BUSINESS_ROOT` 或现有默认目录，origin 固定为 `zhangzihaoDT/mashang-service`。运行时为项目的 `.venv/bin/python` | `-B -m jobs.cli --job cpca-market-retail-poster`。Source 请求进入 `mode=dry-run` 预检。生产付费续跑需要同一父任务的单次授权 |

参与当次运行的根须解析为独立的主 Git checkout。宿主校验 Git 根目录、已配置的 origin 以及受管入口的文件路径。Capability 以参数数组启动，使用项目自己的工作目录和最小化环境。 [生产项目注册](../src/app/managed-projects.ts)

### 参数与执行路径

| 请求 | 数据路径 | Service 行为 |
| --- | --- | --- |
| `mode=dry-run date=latest\|YYYY-MM-DD` | 读现有 Canonical Export。默认 `dry-run` 和 `latest` | 校验指定期次并预检 |
| `mode=refresh` | 直接调用 Data 官网检查与更新，`date` 只接受 `latest` | 新周度期次通过交叉校验后预检 |
| `mode=refresh url=<HTTPS 微信原文>` | 先调用 Knbase，校验 Markdown，再原样交给 Data 摄入。Data 识别业务期次 | 新周度期次通过交叉校验后预检 |
| `mode=refresh preflight_if_current=true`，可附微信原文 URL | 更新或摄入后使用同一父任务校验最新 Canonical，包括 Data 返回 `no_new_data` 或最新周度期次未前进的情况 | 预检现有最新期。CLI 参数为 `--preflight-if-current` |
| CLI `--mode dry-run --url <HTTPS 微信原文> --isolation-root <绝对路径>` | 向隔离 Data 工作区摄入，`date` 只接受 `latest` | 对隔离 Service 工作区预检 |
| `redraw=preview` / CLI `--redraw preview` | 显式预检已存在的最新期。微信文章须为最新周度期次，历史补录或月末审计按原状态结束 | 校验同一出口、准备绘图输入 |

1. Knbase 固定参数为 `--managed --url <URL> --output-dir <独占目录> --request-id <子任务 ID> --timeout-seconds 120`，宿主下发 `KNBASE_ARTIFACT_ROOT`。DSH 对单行 JSON、v1 Schema、退出码、关联编号及微信来源执行校验，再核对 Markdown 常规文件路径、UTF-8、首部元数据、大小和 SHA-256。摄入上限为 8 MiB。
2. Data 两个入口都接收 `--request-id <子任务 ID> --timeout-seconds 300`。摄入附加 `--input-md <绝对路径> --source-type wechat --source-url <最终响应 URL>`。DSH 对单行回执、Schema、退出码和关联编号做校验。摄入成功回执还须证实读取的文件名、字节数、摘要、来源和期次。离线 Schema 随构建提供。 [Knbase v1](../contracts/resolve-url.v1.schema.json) · [Refresh v1](../contracts/cpca-refresh.v1.schema.json) · [Ingest v1](../contracts/cpca-ingest.v1.schema.json)
3. 两条更新路径使用 Data 已发布的 `exports/cpca/briefing.v1.json`。DSH 用回执核对原始字节 SHA-256、最新期次、数据截止日与总期数，并对只读快照执行标准表和逐期 JSON 的交叉校验。通过 `MASHANG_DATA_CPCA_BRIEFING` 和显式 `date` 把快照交给 Service。Service 调用前后再核对出口、标准表与快照指纹。DSH 核对 Service 返回的数据源、数据版本和简报对应的完整业务期次对象。
4. `no_new_data` 和 `no_new_edition` 默认结束。请求条件预检时，继续校验现有最新期并执行 `mode=dry-run`。《车市扫描》月末文章同时作为月度收盘和当月最后一个周度快照，会推进周度 Canonical Export；非《车市扫描》的纯月末审计才只归档、不推进出口，并在 `archived_month_ends` 标注。解析失败、冲突、超时、回执或产物不一致均阻断后续步骤。条件预检与 `redraw=preview` 分别表达更新后预检和重绘预检，参数互斥。

### 任务审计与人工验收

父记录位于 `<stateDir>/business-jobs/cpca-weekly-briefing/<run_id>.json`。每个子步骤记录标准化的项目与 Capability、子编号、父编号、输入生产者编号、开始时间、耗时、产物路径及可用的退出码。Knbase、Data 和 Service 的回执保存在对应子记录。私有 `artifacts/` 保留已校验的原文和 Canonical 快照。部署内的父任务锁串行化请求，业务项目各自保留原有并发控制。相同请求编号与参数复用已完成记录。中断后，已校验的 Data 回执可用于重新校验出口，结果未知的 Data 调用须先核对事务和运行记录。

Knbase 和 Data 的外层时限分别为 130 秒和 330 秒。出口校验为 120 秒。Service 内层 Job 为 240 秒，外层 CLI 为 260 秒。父任务上限为 16 分钟。宿主对外层超时或取消终止子进程组，Data 原入口负责恢复中断的写入。

Service 继续负责 V1.1 Prompt、2026-10-31 参考图和固定模型基线。DSH 保留 `pending_review`、人工批准、驳回和同版本正式产物复用。正式交付只引用通过人工验收和 SHA-256 校验的图文。正式重绘使用 Service 的指定期次、`mode=render` 和独立的 32 位小写十六进制 `redraw` 编号。完整入口见 Service 的 `docs/数据获取/cpca_market_retail_poster_job.md`。

### 生产续跑

白名单用户在飞书发送带 `redraw=preview` 的正式请求。预检回执包含父任务编号。DSH 将原请求消息和会话写入父记录，供后续回复同一消息线程。操作员从生产状态目录读取父记录，并在获得明确单次授权后执行 `render`。授权绑定当前期次、Canonical SHA-256、固定模型和一次调用。DSH 在提交前持久化稳定重绘编号及子任务记录。结果未知时保留尝试，供核对 Service 日志和账单。

Service 回执新增 `result.service_run_id` 和可选 `result.dsh_child_run_id`。模型阶段在可用时返回用量、费用和请求摘要。DSH 核验子任务关联，记录排版快照与图片 SHA-256。人工审批在实际核对候选图后使用 `approve` 或 `reject`，绑定候选图摘要并保存审核记录。`deliver` 使用已部署的机器人，把通过审批与指纹校验的图片发给原消息线程，并保存飞书回执。

```bash
job_args=(--job cpca-weekly-briefing --state-dir "$state" --run-id "$run_id")
node lib/business-job.js "${job_args[@]}"
node lib/business-job.js "${job_args[@]}" --phase render --sha256 "$export_sha256" --authorization-ref "$render_approval"
node lib/business-job.js "${job_args[@]}" --phase approve --sha256 "$candidate_sha256" --authorization-ref "$visual_approval" --note "$review_note"
node lib/business-job.js "${job_args[@]}" --phase deliver --feishu-cli "$bot_cli"
```

### 调用示例

```text
/job cpca-weekly-briefing mode=refresh
/job cpca-weekly-briefing mode=refresh url=https://mp.weixin.qq.com/s/0DBljG2119GfgPEChpnGUQ
/job cpca-weekly-briefing mode=refresh url=https://mp.weixin.qq.com/s/0DBljG2119GfgPEChpnGUQ preflight_if_current=true
/job cpca-weekly-briefing mode=dry-run date=2026-11-22
/job cpca-weekly-briefing redraw=preview
```

自然语言“生成最新一期的乘用车市场周报”会编译为 `mode=dry-run redraw=preview`，只做最新期的重绘预检并返回父任务编号。自然语言“更新 CPCA 数据并生成最新一期的周报”会编译为 `mode=refresh redraw=preview`，在同一父任务内先刷新数据、再准备绘图输入。付费图片生成仍需操作员在同一父任务上单次授权后执行 `render`；人工审批和正式交付不变。

隔离工作区须位于 `--state-dir` 下，包含独立的 `mashang-data`、`mashang-knbase` 和 `mashang-service` checkout。官网复跑可以在同一隔离配置中传 `--mode refresh`，并省略 URL。

```bash
state="$PWD/.artifacts/cpca-p3"
node lib/business-job.js --job cpca-weekly-briefing \
  --state-dir "$state" --isolation-root "$state/checkouts" \
  --request-id cpca-wechat-2026-11-22 --mode dry-run \
  --url 'https://mp.weixin.qq.com/s/0DBljG2119GfgPEChpnGUQ'

node lib/business-job.js --job cpca-weekly-briefing --status \
  --state-dir "$state" --request-id cpca-wechat-2026-11-22
```

## 汽车上险月度查询

Service 的 `jobs.automotive_sales` 复用 `automotive-sales-query/scripts/automotive_query.py`。SuperAgent 识别完整的单项请求并走 Fast Path，也接受 `/job <Job ID> <JSON 对象>`。例如 `列出小鹏汽车26 年 11 月销量数据组成` 对应 `/job auto-brand-breakdown {"brand":"小鹏汽车","month":"2026-11"}`。品牌别名和车型歧义由 Service 处理。

| Job ID | 查询 | 必填参数 |
|---|---|---|
| `auto-market-overview` | 全国市场销量、同比和新能源渗透率 | month |
| `auto-brand-sales` | 品牌销量 | month、brand |
| `auto-brand-breakdown` | 品牌分车型组成 | month、brand |
| `auto-model-sales` | 车型销量 | month、model |
| `auto-model-energy-sales` | 车型指定动力销量 | month、model、energy |
| `auto-model-ranking` | 车型销量排名 | month |
| `auto-brand-ranking` | 品牌销量排名 | month |
| `auto-geo-sales` | 区域销量 | month |
| `auto-price-segment` | 价格带结构 | month |
| `auto-product-segment` | 产品细分结构 | month |
| `auto-sales-trend` | 按主题查询趋势 | topic，以及 month 或 start_month 和 end_month |
| `auto-dataset-status` | 六张表的覆盖范围和可用性 | 空对象 |

月份格式为 `YYYY-MM`。趋势支持 `market`、`brand`、`model`、`geo`、`price`、`product`。各 Job 的可选筛选项随底表变化，运行时能力接口提供已加载的参数 Schema。授权版本缺月时，回执给出 `DATA_NOT_AVAILABLE` 和已核验的截止月份。查询阶段仅读取本地交接文件。

### 宿主绑定本地授权版本

部署方将已获授权的不可变文件交接目录绑定到具体请求主体、投递线程和 Job。目录内存放原始宿主交接清单 `manifest.json` 和清单对应的同名 Parquet。登记文件为宿主管理的 `<stateDir>/business-jobs/automotive-sales/grants.json`，仅由受信宿主维护。以下是字段示意。

```json
[{
  "principal": {"source": "feishu", "id": "<已核验主体 ID>"},
  "thread": "<Trigger.channel.thread>",
  "jobs": ["auto-brand-breakdown"],
  "directory": "/absolute/path/to/authorized-handoff",
  "manifestSha256": "<manifest.json 的 64 位小写 SHA-256>"
}]
```

执行时宿主复核消息准入、主体、线程和 Job，匹配唯一授权后校验清单摘要。Service 再核对来源目录、表名、下载状态、大小、哈希与实际月份。缺少匹配授权时返回 `ACCESS_DENIED`。清单版本无法确认时返回 `DATA_VERSION_UNVERIFIED`。新版本通过宿主授权交接流程登记。每个 Trigger 使用原有查询执行记录和 Outbox 去重。

跨仓库验收可在 SuperAgent checkout 运行以下命令。它调用指定 Service 的 Python 环境生成临时合成数据，逐一通过宿主消息入口执行十二个 Job，并重放原始小鹏查询。

```sh
DSH_TEST_AUTOMOTIVE_SERVICE=/absolute/path/to/mashang-service pnpm exec vitest run tests/automotive-jobs.spec.ts
```
