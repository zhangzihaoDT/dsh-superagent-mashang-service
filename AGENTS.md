# Coding Agent 项目说明

## 数据分析查询

- 仅使用当前请求者和 Ticket 均有权查询的本地数据。优先使用登记的只读查询或受管快照。文件可读、路径可见或来源公开均不代表获得数据访问权限。
- 禁止为分析查询联网取数，包括网页搜索、抓取、外部 API 和通过 Shell、脚本、技能或子代理访问网络。不得用公开来源、其他统计口径或模型记忆填补缺口，也不得为只读查询触发刷新。
- 数据缺失、超出权限或未覆盖请求期时，明确说明受影响的指标、可核实的数据截止时间和无法回答的范围。请求中可独立回答的部分只使用授权本地数据。

## Session Inspection CLI

`dsh-session-inspect` 用于只读检查一个 Ticket 的元数据及其 Worker Session transcript，适合验收、排障和核对历史执行记录。它从 `orchestrator.sqlite` 读取 Ticket，并查找 `sessions/*/worker-<ticket-id>/` 下支持的 Session 日志，输出 JSON。仅投影 user/assistant 消息和 tool/result；忽略 reasoning 内容及非 transcript 事件。

### 调用

```sh
# 在已安装本包 bin 的环境中
DSH_HOME=/path/to/dsh-home pnpm exec dsh-session-inspect <ticket-id>

# 在仓库中直接运行
DSH_HOME=/path/to/dsh-home node scripts/dsh-session-inspect.mjs <ticket-id>
```

`DSH_HOME` 默认是 `~/.dsh`。可用 `--dsh-home <path>` 显式选择 DSH home；若其中存在多个 `orchestrator.sqlite`，必须用 `--db <path>` 指定数据库。分页参数为 `--offset <n>` 和 `--limit <n>`：offset 从 0 开始，按投影后的 transcript 消息计数；limit 默认 100，范围 1–500。响应中的 `next_offset` 是下一页 offset；持续读取时将其传给下一次调用，直到为 `null`。每次调用都会重新读取日志并给出全 Session 计数，不要将 `offset + limit` 当作游标。

```sh
pnpm exec dsh-session-inspect <ticket-id> --offset 100 --limit 50
```

### 只读与边界

- CLI 只读打开 SQLite，并以流方式读取 Session 日志；不创建、续写、压缩、修复或删除 DSH 状态文件。
- 仅用于已授权的 Ticket；transcript 可能含敏感信息，按最小必要原则读取和分享。
- 不要通过此 CLI 或验收操作修改 DSH 运行时存储、Ticket、Session 或生产配置；不要为检查重启生产服务。
- `.zstd` 日志需要系统 `PATH` 中有 `zstd` 命令。缺失时 CLI 会报错，不会改写或解压源文件。
- 日志按最高 `session.vN.jsonl[.zstd]` 版本优先选择；相同版本同时存在压缩与未压缩文件时优先压缩文件。若 Ticket 在多个 workspace 下找到同一 Session，CLI 会报错而不自行猜选。

修改 CLI 时，运行 `pnpm exec vitest run tests/session-inspect.spec.ts` 和 `pnpm check`，并保留只读边界。
