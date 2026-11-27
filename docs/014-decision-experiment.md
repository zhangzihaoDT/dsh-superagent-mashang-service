# 014 Decision Model A/B 实验

第一轮测试 DSH SuperAgent **主动接单的语义判断**。候选样本假定已通过来源准入。两组使用同一份候选文本、线程上下文、已有工单摘要、证据缺失说明和启用的规则。每组给出 `accept`、`ignore` 或 `unavailable`。这三个结果只用于配对评分。离线入口调用模型时不给工具声明，也不启动 Agent Session、创建工单或调用 DeepSeek Harness 的执行器。线上接单仍由原评估流程处理。 [现有评估与执行链路](007-architecture.md)

| 组别 | 决策调用 |
| --- | --- |
| A | DeepSeek Harness 配置的通用模型。默认 `deepseek-account/deepseek-flash`，推理档 `max`，对应本地生产主 Session 本次核对的选型。 |
| B | OpenCode Go `gpt-6-luna-decision`，原生 System One `choice`。 |

通用模型通过 DSH 的 LLM 接口读取同一份问题和候选，只输出一个选项。B 使用 `POST https://opencode.ai/inference/go/systemone/v1/systemone` 和 Bearer key，直接读取 `answers.admission`、模型名及可用的用量。接口无需 `x-opencode-session`。 [OpenCode Go](https://opencode.ai/docs/console/go/#decision-models) · [System One 响应格式](https://docs.typesafe.ai/api/system-one)

## 运行

在仓库根目录构建。在运行环境中设置有 Go 订阅权限的 `OPENCODE_API_KEY`。`DSH_HOME` 选择已有 A 组模型凭据的 Harness 目录。

```sh
pnpm build
node scripts/decision-ab.mjs --probe
node scripts/decision-ab.mjs --baseline-probe
mkdir -p .artifacts
node scripts/decision-ab.mjs > .artifacts/decision-ab.json
```

`--probe` 只运行新能源汽车样例的 `noul` 请求。`--baseline-probe` 只用第一个样本验证 A 组。完整运行先检查 Go 连通性，再用临时 DSH profile 对每条样本各请求一次，两组交替先发。每次调用有 30 秒期限，运行器不重试或切换模型。每条仍返回可核对的结果或错误。认证预检失败时，整轮直接停止；逐样本调用出错时，整轮会输出报告并以非零状态退出。

`--cases <JSON>` 允许替换样本集，`--provider`、`--model` 和 `--effort` 可固定 A 组。内置样本是 20 条带参考答案的合成候选。默认加载仓库的接单规则，历史回放可以在样本文件的 `policy.rules` 固定规则快照。模型只收到 `candidate` 和启用的规则。`id` 与 `expected` 只用于评测。使用真实历史回放时，先脱敏、固定规则和标签，再调用两组；样本会发送到各组配置的模型供应商。

## 看结果

- 优先比较误接单数及其分母，再看漏接单、准确率、调用错误和 p50/p95 延迟。准确率按全部样本计算，调用错误算错；语义判断 `unavailable` 可以是正确答案。
- `both_valid` 是两组都成功返回的样本数，`agreed` 是其中判定一致的数量。结合 `only_A_correct`、`only_B_correct` 和逐条结果查看分歧。B 组额外保留选项概率和置信度。用量保留各提供方返回的字段，避免把不同口径当作同一计费单位。
- 合成样本用于首轮验证。实际接管前，用独立人工标注的历史候选重新估计误接单和漏接单，覆盖不同来源、需要补读上下文的样本及新近事件。这一轮量化的是固定上下文下的接单判断，正式路由、工具使用、工单字段生成和执行质量需要另行评测。
