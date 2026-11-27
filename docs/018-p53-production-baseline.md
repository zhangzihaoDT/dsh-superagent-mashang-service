# P5.3 生产验收基线 · v0.2.0

2026-11-27，生产通过统一 Decision 与双路径验收。Git 发布固定已经验收的源码及可复现构建。 [架构](007-architecture.md) · [Decision 与执行路径](015-task-plans.md)

## 架构与交付边界

- **Fast Path** 直接执行注册 Business Job。宿主验证来源、授权和参数，持久化调度，Outbox 回执。通用 Worker Session 和通用执行模型调用均为零。
- **Native Path** 使用原有 Harness、Ticket、Worker Session 和 Agent Loop 执行开放性任务。
- GPT‑6 Luna Decision 优先。超时、不可用或无效判定由 DeepSeek Flash 回退。两者均使用相同候选并可选择任一执行路径。显式 Job 命令经本地校验直接执行。澄清、拒绝和决策不可用是任务结果。

在 P1–P4 形成的 Knbase、Data、Service 固定 Capability 及回执契约上，P5.2 增加 CPCA 条件预检。一个父任务即可完成微信原文解析、摄入判重、Canonical 校验及简报预检。P5.3 验证原有权限、付费授权、人工审批及交付门控。 [业务契约](013-business-jobs.md#cpca-weekly-briefing) · [P4 生产验收](017-cpca-p4-production-acceptance.md)

## 真实生产验收

| 请求 | 决策模型 | 路径 | 模型调用 | 已知 Token | 业务完成 ms | 飞书端到端 ms |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| P5.1 CPCA 原请求 | GPT‑6 Luna Decision | Fast | 1 | 490 | 3,288 | 5,263 |
| 开放性业务分析 | GPT‑6 Luna Decision | Native | 28 | 3,543,742 | 116,523 | 122,626 |
| 显式 CPCA Job | 无 | Fast | 0 | 0 | 348 | 2,342 |

开放性分析的 28 次包括 DeepSeek Flash 主 Session 接单和交付共 4 次、Worker 23 次，以及 Luna 1 次。CPCA 验证 `no_new_data` 和 `preflight_passed`。三条飞书结果均回读并核对到原输入。付费图片生成和海报正式发布均为零。

实际生产还验证了 Luna 置信度不足后的 DeepSeek Flash 回退与参数澄清。隔离探针验证凭据、额度、无效回执、HTTP 失败、异常恢复和时限。Go 额度查询 5 秒、Luna 推理 8 秒、DeepSeek Flash 回退 10 秒。最终全量回归 66 个测试文件，1,287 项通过。P4 的 1,298 项收集数包含 1 项跳过。减少的 11 项与退役 A/B 用例及新增条件预检的测试变更对齐。

## 同请求性能对照

| 阶段 | 路径 | 入队至业务完成 ms | 飞书服务端端到端 ms | 模型调用 |
| --- | --- | ---: | ---: | ---: |
| P5.1 生产 | Native | 129,975 | 146,236 | 40 |
| P5.2 隔离验收 | Fast | 8,325 | — | 1 |
| P5.3 生产 | Fast | 3,288 | 5,263 | 1 |

P5.2 的本地 Outbox 确认用时 8,326 ms。P5.3 的生产端到端按飞书服务端原消息与最终回复时间差计算，比 P5.1 降低 96.4%。业务完成耗时降低 97.5%。这是同一自然语言请求的单次对照。

## 构建与回滚

| 项目 | 值 |
| --- | --- |
| 生产对应 Git 版本 | Annotated tag `v0.2.0`，用 `git rev-parse 'v0.2.0^{commit}'` 解析 Commit |
| P5.3 构建前的 Git 基线 | `653349216c45ff4c1dd19ef0192c17a15ea53dcd` |
| 构建环境 | Node.js 26.5.0，DeepSeek Harness 0.2.1-rc.3 |
| 生产 `lib/index.js` SHA-256 | `5000940c59c85fd7dcdd153beb61b887ebc85e526144fd6760522044bc92378c` |
| 部署快照中新旧构建文件清单 SHA-256 | `f019a28887a92015c85d7268004e91b0517e2dbcf2718320d510e7df482d7126` |
| 回滚构建 `lib/index.js` SHA-256 | `b4def734d9a257d84a3641df5abaa6aefbb065021bd8d71b50924adef1b008b9` |

P5.3 已归档旧构建和部署配置，SQLite 一致备份通过完整性检查。回滚恢复旧构建和已核对的运行配置，保留当前数据库，生产状态恢复另行决定。完整记录、会话、备份和业务资产存于本地受控目录。
