# Phase 4-C.3.1 · Runtime Capability Diagnostics

> 历史基线：本报告基于 `62d9641` 前后的工作区，记录了诊断实现和本地验收；后续 `62d9641` 的部署验收见 032 报告。PID 已脱敏。

2026-12-03，北京时间。已实现运行能力只读诊断并完成本地验收，等待代码评审。本轮未部署。

## 接口与认证

`GET /orchestrator/api/admin/runtime/capabilities` 由现有 loopback 管理路由提供，要求同源请求规则、`X-Orchestrator-Request: 1` 和 DSH 宿主的已认证管理会话。缺失或无效认证在读取运行时对象前拒绝。接口仅提供 GET，响应使用现有 `Cache-Control: no-store`。没有新增飞书消息、Agent 工具或 Job 入口。响应仅包含运行身份、被核对的入口路径和两个 Job 的能力摘要。它不读取或返回 Cookie、Token、Secret、配置目录或环境变量快照。

## 运行时证据来源

| 字段 | 证据 |
| --- | --- |
| `pid` | 当前处理管理请求进程的 `process.pid` |
| `profile` | 当前进程唯一可识别的显式 `--profile` 参数。现有 LaunchAgent 使用 `--profile superagent`，参数缺失或不明确时返回 `null` |
| `plugin.version` | 插件入口包含的 package manifest 版本 |
| `plugin.entry` | 模块执行时的 `import.meta.url` 转成的文件路径，仅返回需要核对的入口 |
| `plugin.evaluatedAt` | 入口模块执行时捕获的时间。模块缓存复用时仍表示该模块首次求值时间 |
| `plugin.loadSha256` | `null`，原因是现有宿主没有对已加载模块字节提供摘要。监听期间重新哈希磁盘文件无法证明加载字节 |
| `jobs[].registered` | 从当前 BusinessJobRoute 使用的 `SERVICE_QUERY_IDS` 中查找两个目标。缺项保留在响应中并返回 `registered: false` |
| `jobs[].schema` | 对显式解析实际使用的 Zod 输入 Schema 转成 JSON Schema 后，计算 `JSON.stringify` 的 UTF-8 SHA-256。另用对象身份检查该 Schema 是否是 dispatcher 的实际契约。缺失时返回 `null` |
| `jobs[].handler` | 将当前 Effects 中 `businessJob` 的回调与本 BusinessJobRoute 注册的函数按身份比较，并核对该路由所持 runner 是 `ServiceQueries` 实例且方法绑定匹配。核对通过时报告 `businessJob → ServiceQueries.run`，缺失时返回 `null` |

字段不可用时附带 `unavailable_reason`。输入 Schema 摘要可与同一构建和工具链生成的预期摘要比较。Zod 自定义跨字段 refinement 不保证能投影到 JSON Schema，摘要覆盖的是投影。运行时对象身份检查补充验证使用了同一解析对象。诊断检查绑定，实际请求执行、数据副本可用性和任务排队状态仍需独立证据。诊断 GET 不调用解析后的 Job、不入队、不写业务执行记录。

[HTTP 认证入口](../src/app/http.ts) · [插件入口身份](../src/index.ts) · [运行时诊断](../src/app/runtime-capabilities.ts) · [Job 和处理器绑定](../src/app/business-job-route.ts) · [Schema 映射](../src/app/service-query-params.ts)

## 本地验收

- `tests/http.spec.ts` 覆盖管理请求未授权、两个 Job 的实际 dispatcher 绑定、注册缺失、Schema 缺失和不一致、handler 未绑定、加载时摘要不可用、GET-only，以及读取前后的业务 effect 和执行记录不变。
- `tests/task-plans.spec.ts` 验证既有查询路由和模拟执行。与 `tests/dsh-host-auth.spec.ts` 一起运行，3 个测试文件共 **51 项通过**，后者使用本机已安装的宿主认证包与隔离传输。
- TypeScript 检查通过。使用独立临时源目录构建成功，并核对产物包含管理路由和模块求值元数据。诊断产物的入口 SHA-256 为 `9e2276816f4f76f6bc29434d1204676eebe9a8f3921f44dfde1f2df9300f4148`。该构建用于验证本地工作区，发布仍需提交后的干净构建和 release manifest。
- 本机运行实例仍为 PID `<pid>`。运行目录入口 SHA-256 仍为 `9fe797ab8c433bcd6cecfa2fd8d416729b6d485831523bdd26cbc9dd6ea07210`。

[诊断与认证测试](../tests/http.spec.ts) · [任务路由测试](../tests/task-plans.spec.ts)

## 后续部署步骤

评审时先区分本次改动与现有工作区变更。经单独批准后建立独立 Git 基线，从干净提交构建并签录发布摘要。在隔离实例通过已认证管理会话调用诊断，核对 PID、profile、入口版本、模块求值时间、两项注册、Schema 摘要和处理器绑定。正式部署仍需单独批准。若沿用 030 的加载时字节摘要为硬性门槛，还需宿主提供可信加载审计或等效构建来源证明。本接口将保持如实报告该字段不可用。

本轮未部署、重启、执行真实 Job、刷新数据、改动 IMM 或人工白名单，也未提交或推送 Git。 [030 部署验收前置条件](030-runtime-build-deployment-acceptance.md)
