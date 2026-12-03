# 024 Phase 4-B.2 外部 Agent 授权验收方案（原计划）

> 原方案写于 2026-12-03、基于 `7285095`。其独立 External Agent 权限矩阵已被当前设计取代（`docs/033-external-agent-principal-binding.md`）。当前机制已用合成数据完成定向验证；真实身份和生产验收仍 **BLOCKED**。敏感标识已省略。

## 原计划状态（历史）

原稿计划在证据关闭后实施独立授权。该授权方式已取消：现在只实现身份映射，授权仍由 Human Allowlist 决定。生产证据核验仍参见 [023](023-external-agent-authorization-evidence-verification.md) 并保持 **BLOCKED**。

## 前置条件

1. 外部 Agent 设计获批，且只开放两个只读 Job：`order-config-mix` 与 `launch-lock-summary`。
2. 发送方绑定已在指定 IMM Source、接收连接器、接收应用和固定群上得到证明。
3. 缺失或歧义的身份字段默认拒绝；消息正文、显示名、转发内容或附件都不能补齐身份。
4. 现有人工白名单、Job 白名单、审批策略、生产目录校验和执行锁继续生效。

## 测试边界

所有用例使用合成飞书事件、临时 SQLite、模拟查询执行器和模拟 Outbox。不得读取生产订单数据、生产快照，不启动真实 Service，也不连接真实飞书消息。

## 验收矩阵

| 场景 | 预期 |
| --- | --- |
| 已授权外部主体请求一个合法只读 Job | 模拟 `ServiceQueries.run` 恰好一次，无 Ticket、无 Worker |
| 租户、App ID、Open ID 或 namespace 任一未核实 | 拒绝，零执行 |
| 相同显示名或其他租户的同名主体 | 拒绝 |
| 其他群、私聊或未授权 Source | 拒绝 |
| 写入 Job、CPCA、多 Job、Shell、文件或自然语言请求 | 拒绝 |
| 实时与历史路径重复投递 | 一个 Trigger，一次执行 |
| 入队后、执行前撤权 | 终态拒绝，零执行 |
| Outbox 投递前撤权 | 不发送结果 |
| 重启后存在已保存回执 | 不重复执行 |
| 原有人工白名单请求 | 行为不变 |

## 退出条件

- 每个 ALLOW 用例只调用模拟执行器一次。
- 每个 DENY 用例零查询、零 Worker、零模型、零 Shell 或文件访问。
- 审计记录关联原 Trigger、授权版本、Job、run ID 和交付状态，不泄露凭据或原始业务数据。
- 部署和任何真实生产查询仍需单独批准。

[021 现状调查](021-external-agent-authorization-current-state.md) · [022 设计稿](022-external-agent-authorization-design.md) · [023 证据核验](023-external-agent-authorization-evidence-verification.md)

## 实现后补充

使用合成 Feishu Trigger、合成完整 provenance、临时宿主与 mock `ServiceQueries.run` 完成定向验证：精确绑定到现有白名单 Principal 时，`launch-lock-summary` 模拟执行一次；身份字段缺失、Tenant/App 不匹配、正文追加伪造 Principal 均无查询执行；排队后移除人工白名单会在执行前拒绝。Actor 保持非人类身份，测试不连接真实 Feishu/Service、不读取生产数据。见 `docs/033-external-agent-principal-binding.md`。

原矩阵中的“仅允许两项只读 Job”不属于当前授权模型。没有新增 Job ACL；允许范围由所映射 Principal 的现有策略和各 Job 现有的审批、安全、执行前校验决定。
