# DSH-superagent Local API Security Hardening V1 验收

记录日期为 2026-12-02。独立黑盒结果由验收人回报，部署与隔离测试证据来自本轮实施记录。

| 验收项 | 状态 | 范围 |
| --- | --- | --- |
| Code Readiness | PASS | 25 条自有路由的认证覆盖、同源校验和 Handler 入口测试通过。仅应用安全源码补丁的隔离树通过 32 项 HTTP 与已安装宿主认证测试。 |
| Cross-user Authentication | PASS | 独立 macOS 用户 `ai-worker`（UID 502）对生产 3082 的无凭据验收 7/7 通过。 |
| Production Deployment | PASS | `local.dsh.superagent` 从 PID 512 切换至 40564，继续监听 `127.0.0.1:3082`。DSH 为 `0.2.1-rc.3`，沿用原 profile 和认证材料。 |
| Security Hardening | PARTIAL | 自有 API 的跨用户认证已验收。宿主公开资源、动态路由及启动日志的剩余风险见下。 |
| Business Regression | PARTIAL | 159 项隔离业务定向回归通过，生产已验证只读概览、设置及原生插件面板。生产业务执行、首次登录和认证 WebSocket 握手仍待验收。 |

## 独立跨用户黑盒实测

| 生产 DSH-superagent 探针 | HTTP |
| --- | --- |
| 根路径 `/` | 401 |
| Orchestrator `HEAD /orchestrator/api/state` | 401 |
| `GET /orchestrator/api/state` | 401 |
| `GET /orchestrator/api/overview` | 401 |
| `GET /orchestrator/api/settings` | 401 |
| `GET /orchestrator/api/models` | 401 |
| `GET /orchestrator/api/prompts` | 401 |

合计 **7/7 PASS**。结论覆盖上述生产探针。其余自有路由只有隔离矩阵证据。主账户另外验证了合成无效 Cookie 读取概览、设置均返回 401，外站 Origin 返回 403。测试未触发生产业务写入。

同批回报的 Knbase 结果单独记载：`/`、`/login`、`/api/health` 均为 200，11 项私有 HEAD 请求均为 401，未认证资产 Range 请求为 401，合计 **15/15 PASS**。DSH-superagent 的判定只采用上表 7 项。

## 生产发布证据

- 发布基于部署前的 `lib/`。32 个文件中仅 `index.js` 变更，加入宿主 Connection 依赖和统一认证检查。部署路径通过全部 32 项校验。发布 `index.js` 的 SHA-256 为 `9fe797ab8c433bcd6cecfa2fd8d416729b6d485831523bdd26cbc9dd6ea07210`。
- 本机发布清单和备份保存在 `.artifacts/local-api-hardening-v1.YK8B89/`。备份包含部署前构建、控制器和相关启动脚本，发布目录与备份目录权限均为 `0700`。
- CLI 实测返回退出码 0、`authentication_required: true`、`health: null`。该状态表示端点可达。组件健康与 setup 状态在已认证面板查看。

## 遗留检查及风险

- 生产 HMR SSE 和一个已公布的浏览器插件 bundle 均可匿名访问。SSE 实测发布 71 条插件记录，包含 ID、修订号、bundle URL、注入依赖和加载标记。完整公开资源范围与宿主动态 RPC 的逐项授权仍待审查。
- Inspector 前端探针返回 404，生产 HMR 图中无 Inspector 条目。证据范围是该前端入口和客户端图，宿主动态注册仍待完整枚举。
- DSH 仍为当前首次登录流程输出携带启动 Token 的 URL。日志目录为 `0700`，stdout 和 stderr 为 `0600`。真实凭据和日志正文均未读取，外部日志收集及分发范围未核实。新 tmux 日志按 `0600` 创建，启动错误只报告日志路径。
- 已认证的既有 Chrome 会话可打开 Superagent 概览、设置和 DSH 原生插件面板。生产 WebSocket 在无凭据和无效凭据下均返回 401，认证握手 101 只有隔离宿主证据。生产新会话首次登录和认证 WebSocket 的正向验收仍待完成。
- 现装菜单栏控制器仍是旧构建，收到新 CLI 状态可能显示“正在启动 · 等待组件就绪”。新版源码的状态展示已通过自测。已检查的 Hub 仓库和用户 LaunchAgent 配置未发现其他直接消费者，外部监控消费者尚未核实。
- 生产 Business Job、Fast Path、审批、任务重试、Agent 执行和文件写入没有进行主动回归验收。部署的源码差异保持原有业务授权和审批规则。
