# DSH SuperAgent · Mashang Service

**Mashang 体系的本地 SuperAgent 运行与编排平台。**

当前正式版本为 **v0.2.0**，对应 P5.3 生产验收基线。 [变更日志](CHANGELOG.md) · [生产基线](docs/018-p53-production-baseline.md)

## 仓库职责边界

DSH SuperAgent 与三个独立业务项目协作。

| 仓库 | 负责内容 |
| --- | --- |
| `dsh-superagent-mashang-service` | Agent 运行与编排：launchd 生命周期、DSH 集成、任务路由与执行协调、权限策略、菜单栏控制器及 Web 管理控制台。 |
| `mashang-data` | 外部汽车行业数据资产的获取、归档、标准化与出口校验。 |
| `mashang-knbase` | 公开文章解析、原文 Markdown 导出及知识资产维护。 |
| `mashang-service` | 汽车业务数据与分析：数据采集与更新、业务数据模型、指标口径、查询、分析及业务输出。 |

普通任务在获授权的业务工作副本中执行，业务代码和正式产物留在所属仓库。
`cpca-weekly-briefing` 支持 Data 官网更新和 Knbase 微信原文摄入。两个入口都通过 Data 的
Canonical Export 向 Service 提供已校验的快照。 [调用与审批流程](docs/013-business-jobs.md#cpca-weekly-briefing) · [P3 验收记录](docs/016-cpca-p3-acceptance.md)

系统只保留两条执行路径。**Fast Path** 直接运行已注册 Business Job，由 Outbox 交付结果。**Native Path** 通过 Harness 的 Ticket、Worker Session 和 Agent Loop 完成开放任务。
独立自然语言任务由 Luna 优先判定。Luna 失败时，DeepSeek Flash 沿用同一组选项。显式 Job 命令通过本地校验后直接执行。 [统一 Decision 与双路径](docs/015-task-plans.md)


This independently maintained repository is based on
[DeepSeek DSH SuperAgent](https://github.com/deepseek-ai/dsh-superagent-prototype).
It retains the original Git history and MIT license, including the DeepSeek
Harness Team copyright notice in [LICENSE](LICENSE). It is not an official
DeepSeek product. Local additions include launchd service management and the
native macOS menu-bar controller for the Mashang workflow.

Canonical repository: [zhangzihaoDT/dsh-superagent-mashang-service](https://github.com/zhangzihaoDT/dsh-superagent-mashang-service).
The previous [public Fork](https://github.com/zhangzihaoDT/dsh-superagent-prototype)
is retained as a migration backup.

> **Research prototype for reference only, not an official DeepSeek product.** This code grew out of our team's day-to-day development work, with much of the engineering done by coding agents. Treat it as research code, not production-ready software. It may still contain bugs, and its coding style and engineering practices may be inconsistent. Review and adapt it before using it in your own environment.
>
> We have adapted it for publication, so it is not identical to our internal version or the implementation described in *Exploring Super-agent Design: Towards a More Autonomous Agent System*. Some designs discussed in the article are directions for future development and are not implemented in this prototype.

dsh-superagent is a proactive coding agent for one GitHub repository, packaged as a bundle for [DeepSeek Harness](https://www.deepseek.com/en/harness/). It listens to GitHub and, optionally, Feishu. When someone allowed asks the agent for work, it opens a work item, works on it in its own agent session and directory, and answers in the original conversation, for example with a pull request. A web panel shows what needs a person.

It is also a way of working with an agent: **take as little human attention as possible, and give as much value as possible.** An agent that can act for a whole team can also waste a whole team's attention, so it acts only when asked or when a rule the team wrote allows it, and speaks only when someone must act or can use a result. [docs/000-philosophy.md](docs/000-philosophy.md) explains the principle and what it asks of the operator.

## Setup

Setup has many steps, so an agent does it with you. Ask your coding agent:

> Read SETUP.md in this repository and set up dsh-superagent with me.

It asks one short question at a time, shows the full plan once, and then installs and configures everything. [SETUP.md](SETUP.md) is what it follows.

## Documentation

Read the numbered documents in order; each builds only on the ones before it.

- [000 Philosophy](docs/000-philosophy.md)
- [001 Domain model](docs/001-domain.md)
- [002 Authorization](docs/002-authorization.md)
- [003 Execution](docs/003-execution.md)
- [004 Prompts](docs/004-prompts.md)
- [005 Panel](docs/005-panel.md)
- [006 Deployment](docs/006-deployment.md): manual setup, configuration, upgrades and troubleshooting
- [007 Architecture](docs/007-architecture.md)
- [008 Cookbook](docs/008-cookbook.md): adding a Source
- [009 Local runtime setup](docs/009-local-runtime-setup.md)
- [010 macOS UI design](docs/010-macos-ui-design.md)
- [011 Workspace preparation](docs/011-workspace-prepare.md): clean worktrees, read-only business data, official query entries and timing
- [012 Prepare acceptance](docs/012-prepare-acceptance.md): the read-only Prepare acceptance record
- [013 Controlled Business Jobs](docs/013-business-jobs.md): existing Service refresh jobs and the CPCA cross-project Fast Path
- [014 Historical offline decision experiment](docs/014-decision-experiment.md)
- [015 Unified Decision and execution paths](docs/015-task-plans.md)
- [016 CPCA P3 isolation acceptance](docs/016-cpca-p3-acceptance.md)
- [017 CPCA P4 production acceptance](docs/017-cpca-p4-production-acceptance.md)
- [018 P5.3 production baseline](docs/018-p53-production-baseline.md)

## Development

`pnpm check` runs the typecheck, the tests and the build.

### Inspecting a persisted Session

`dsh-session-inspect` is a read-only CLI for reviewing a ticket and its Worker
Session transcript. It reads the ticket from `orchestrator.sqlite`, resolves
`worker-<ticket-id>` under the DSH session store, and emits paginated JSON.
Reasoning blocks and non-transcript events are omitted.

```sh
DSH_HOME="$PWD/.artifacts/superagent-setup/dsh-home" \
  node scripts/dsh-session-inspect.mjs 52ce780acbb9c19698e2301cabd53199
```

If the DSH home contains multiple profile databases, select one with
`--db <path>`. Use `--offset <n>` and `--limit <n>` to page through transcript
messages; `--dsh-home <path>` can override `DSH_HOME`.

## License

[MIT](LICENSE)

## Local macOS runtime and menu-bar controller

This fork adds a user LaunchAgent (`local.dsh.superagent`) and a native AppKit
menu-bar controller. See [reproducible local setup](docs/009-local-runtime-setup.md)
for a fresh Mac, [deployment](docs/006-deployment.md) for operations and
[UI Design Spec](docs/010-macos-ui-design.md) for menu behavior.
Runtime state and credentials stay outside version control; regenerate the App
with `./scripts/build-macos-app`. Quitting the controller leaves launchd running.

For a new installation, clone the independent repository:

```sh
git clone https://github.com/zhangzihaoDT/dsh-superagent-mashang-service.git
cd dsh-superagent-mashang-service
```

Then follow the local macOS setup guide above. Existing installations should
keep their checkout directory unchanged: the LaunchAgent and controller embed
absolute paths. Changing Git remotes does not require restarting the service.
