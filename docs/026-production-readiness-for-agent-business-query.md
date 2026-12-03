# Phase 4-C.2 · 生产实例只读查询就绪核查

> 历史记录：结论为 **NOT READY**，基于 `7285095`；当前 HEAD 已为 `7ae8415`，不能据此认定当前生产已就绪。敏感 ID 与路径已脱敏。

核查日期为 2026-12-03，北京时间。**NOT READY，暂不建议发送首条真实查询。** 已将本机 LaunchAgent、有效状态库、部署 profile、磁盘 build 和受管业务 checkout 关联。仍缺运行中 build 到明确提交的证明，以及覆盖当前源文件的副本验证。现有副本通过哈希校验，但源文件已更新。本轮仅做只读检查。

## 1. DSH 运行版本、build 和 commit

LaunchAgent `local.dsh.superagent` 为 running，启动参数指向 `superagent` profile。已安装 DSH 宿主版本为 **0.2.1-rc.3**。profile 通过 link 加载本仓库的 DSH 插件，插件 manifest 为 **0.2.0**，导出为 `lib/index.js`。磁盘 build 修改时间为 2026-12-02 15:07:13 +08:00，SHA-256 为 `9fe797ab8c433bcd6cecfa2fd8d416729b6d485831523bdd26cbc9dd6ea07210`。该 build 含两项查询、显式路由与 Worker permission preset。

当前 checkout HEAD 为 `728509587c9d629d21d14d72a229104ec0952803`，工作区有未提交变更，manifest 无 `gitHead`。本机主机权限拒绝 `ps` 查询，现有启动资料无法证明该磁盘 build 与运行进程所载字节及源码提交的精确对应关系。025 模拟直接跑工作区源码和临时状态库，本实例通过编译产物运行，依赖真实配置和数据。

## 2. mashang-service 基线

LaunchAgent 显式配置的业务根指向相邻 `mashang-service` 主 checkout。Git origin 与受管项目配置匹配，HEAD 为 `57fbb4878d1e57b8a18372dc9e7f8988d3a18326`。按 ServiceQueries 的 Python 文件指纹规则计算为 `ad24b85526103a07b7207bcc97a55ecac45e174fa95451bf081f1379b5d26f8d`。工作区有 `jobs/adapter.py` 修改和未跟踪文件。两项查询的固定模块均为已跟踪文件，查询脚本和规则目录未见当前 tracked diff。受管 Python 为 3.13.5，已查到 pandas 3.0.3 与 pyarrow 24.0.0 的安装元数据。[受管项目校验](../src/app/managed-projects.ts) · [服务指纹与执行](../src/app/service-queries.ts)

## 3. order-config-mix 注册与 Schema

磁盘 build 有该 ID 和显式解析入口。此状态库保留两条该 Job 的 Fast Path 记录，结果均为 `partial_success`，可证明历史路由。当前执行健康仍待确认。

参数为严格 JSON 对象。必须提供 `dimension`，且在 `generation` 与 `family` 中恰选一项。可选 `metric`、`time_window`、`start_date`、`end_date`、`order_type`、`test_drives`、`internal_test_orders`、`group_by`、`power_type`。区间起止日期、上市口径与测试单组合受交叉校验，`group_by` 和 `power_type` 仅适用于 `seat_count`。[参数 Schema](../src/app/service-query-params.ts)

## 4. launch-lock-summary 注册与 Schema

磁盘 build 有该 ID 和显式解析入口。此状态库保留两条该 Job 的 Fast Path 记录，结果均为 `partial_success`。严格 JSON 对象要求 `generation`，可选 ISO 日期 `as_of` 和 `retention_basis`。留存口径允许 `snapshot_refund_status` 或 `refund_approval_as_of`。[参数 Schema](../src/app/service-query-params.ts)

## 5. 写入 Job 与入口

五项均在部署 build 的业务注册与显式路由范围内，当前源码的注册项均为 `approval: none`。SQLite 各有历史 Fast Path 记录，前四项各 1 条，最后一项 2 条。当前上游写入可用性本轮未执行验证。

- `data-refresh-daily`
- `data-refresh-order-data`
- `data-refresh-config-attribute`
- `data-refresh-lock-attribution`
- `update-tp-and-mix-ways-dataset`

## 6. IMM Source

LaunchAgent 对应的 SQLite 当前设置修订为 **14**。Feishu 已启用，实例未暂停，IMM 的精确配置为 `<IMM_CHAT_ID>`、`listen: mentions`。

## 7. 皮夹克人工名单

Feishu 人工名单有 7 项，已核对包含皮夹克的 Open ID `<OPEN_ID_A>`。按现有机制，以 Feishu Actor ID 查表并结合普通显式路由条件，A 方皮夹克保留人工入口能力，B 方 LLM-chatbot 为接收侧。该机制采用已有运行时 ID，逐消息租户匹配不属于现有名单条件。

## 8. 私聊和其他群

`directMessages: true`。第二个明确配置的群为 `<SECOND_CHAT_ID>`，同样只监听提及。未配置群走 `otherChats: none`。人工名单为整个 Feishu Source 的策略，因此在满足对应接收条件的聊天中可走现有查询、写入 Job 和普通任务入口。[Source 行为](../src/sources/feishu.ts) · [入口策略](../src/policy.ts)

## 9. Worker 实际权限

最近一个本机真实 Worker Session（`worker-b5d403109051dc7eedcb2f9536f99eb4`）的权限事件明确记录从 `workspace-write` 切换至 `danger-full-access`，之后有 34 条 `bash` 调用。部署 build 也为 Worker Session 设定 `danger-full-access`。配置包含 Shell 及文件读写工具，工作目录为 DSH 的工单目录，`maxWorkers=1`、`blockedCommands=[]`。工单目录本身无法证明文件访问仅限此目录。外层 OS 限制仍可能适用。

本机 PATH 有 OpenCode 可执行文件，历史 Worker 的 Shell 调用涉及 OpenCode，但本轮未启动它，也未验证有效凭据、子进程可达范围或外部文件系统读写能力。上述证据足以确认 Worker 可用 Shell 且有效 DSH sandbox mode 为全访问。端到端 OpenCode 和外层 OS 权限仍未核实。[Worker 权限设定](../src/app/sessions.ts) · [Worker preset](../cordis.patch.yml)

## 10. 数据副本与 ServiceQueries

| 对应查询 | 当前状态目录中的相符 copy manifest | 依赖与核查结果 |
| --- | --- | --- |
| launch-lock-summary | `b15f8ff0-5860-4be9-b74c-88217747bae5` | 含 `order_data` 与 `business_definition`，文件哈希匹配 manifest |
| order-config-mix，seat_count | `e906784c-e0ca-4b55-ac3e-764a69b7b43c` | 含 `order_data`、`config_attribute` 与三项规则 `business_definition`、`metrics`、`config_semantics`。文件哈希均匹配 manifest |

这两份副本的订单数据截止字段均为 `2026-11-27T08:28:53`，沿用 manifest 的未带时区值。受管根的两份当前源数据可读，文件时间均更新至 2026-12-03 09:30 左右（北京时间），文件大小也与旧副本不同。两项的规则文件存在。现有准备逻辑会跳过源文件已变化的旧副本，尝试从当前源创建新的受管 copy。该过程不刷新业务源，但会写入 DSH 快照目录，超出本轮只读核查。文件时间也无法确认当前源数据的业务截止。旧副本的完整性、磁盘 build 的注册证据和历史结果均不足以确认当前副本与实时执行链已就绪。[副本选择和校验](../plugins/dsh-data-prep/index.js) · [ServiceQueries copy-only 路由](../src/app/service-queries.ts)

## 首次真实查询计划

先由实例维护方提供运行时 build 与 commit 的对应证据，核对实时 Feishu Source 绑定及 Job 注册，再在单独授权下确认覆盖当前源的 copy、规则和业务截止。通过就绪门槛并获准真实查询后，由皮夹克在 IMM 发送一条实际提及 LLM-chatbot 的文本消息，建议先选依赖较少的锁单汇总。首条完成并核对原线程回执、运行号、快照版本、规则摘要与业务截止后，再决定是否执行座位 Mix。

```text
@LLM-chatbot /job launch-lock-summary {"generation":"LS9"}
@LLM-chatbot /job order-config-mix {"generation":"LS8","dimension":"seat_count"}
```

这里的 @ 应由飞书结构化提及生成。命令每次单独发送。未获批准前两条均不执行。

## 失败和回滚

若出现拒绝、澄清、超时、部分成功或数据校验失败，先按消息 ID 和运行号查路由终态、回执及快照校验信息。确认是否已执行或发送后，再决定是否提交新请求，避免重复执行。副本不符合条件时停止验收。数据刷新、改权限、重启和部署均须另行授权。只读查询无业务数据变更需要回滚，可能生成 DSH 运行记录和副本，本轮未创建这些产物，也无生产配置变更可回滚。

**结论为 NOT READY。** 026 记录运行环境证据与尚未验证的事项。025 的模拟结果继续仅用于本地行为验证。
