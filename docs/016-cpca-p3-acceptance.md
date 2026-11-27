# P3 三项目 CPCA Business Job 验收

2026-11-27，以三个独立 checkout 验证 CPCA Job。Data 基线包含 107 期，最新为 2026-11-15。所有 Service 调用均为 `dry-run`。付费图片与正式飞书交付均为零。 [项目注册与调用契约](013-business-jobs.md#cpca-weekly-briefing)

## 真实运行

| 场景 | 结果 |
| --- | --- |
| 微信新增 | Knbase 实时取得乘联分会原文。Data 返回 `updated`，由 107 期推进到 108 期。Service 预检通过 |
| 同一请求重放 | CLI 返回同一结果，Service 事件数量保持一致 |
| 微信重复，新请求编号 | Data 返回 `no_new_data`，保持 108 期，跳过 Service |
| 显式重绘预检 | Data 返回 `no_new_data`，`redraw=preview` 校验同一出口并预检 |
| 微信冲突 | 隔离副本更改一个指标后，Data 返回 `period_conflict`。记录字段差异，副本保持不变，未调用 Service |
| 原文无法解析 | Knbase 返回 `incomplete_article`，无 Markdown，后续步骤未运行 |
| 原文解析超时 | 隔离包装器缩短真实 CLI 时限。Knbase 返回退出码 124 和 `deadline_exceeded`，后续步骤未运行 |
| 官网新增 | Data 从官方锚点识别新期，返回 `updated`，由 107 期推进到 108 期。Service 预检通过 |
| 官网重复 | Data 返回 `no_new_data`，跳过 Service |

首次官网预检因隔离副本已有同一期原文归档而返回 `refresh_failed`。在副本中移走冲突归档后，使用新请求完成更新。最新期为 2026-11-22。 [乘联分会公众号原文](https://mp.weixin.qq.com/s/0DBljG2119GfgPEChpnGUQ) · [乘联会官网原文](https://www.cpcaauto.com/newslist.php?types=csjd&id=4396)

## 父子关系和一致性

| 路径 | 子步骤耗时 |
| --- | --- |
| 微信新增 | 原文解析 830 ms，摄入 487 ms，出口校验 41 ms，Service 预检 1,721 ms |
| 官网新增 | 官网更新 4,819 ms，出口校验 39 ms，Service 预检 1,746 ms |

Knbase Markdown 与 Data 摄入回执及原文归档逐字节一致。两条更新路径获得相同的标准表。108 期 Canonical 中，前 107 期相同，最新期只在来源信息上有差别。Service 的业务对象等于各自的 Canonical 期次对象，排版一致。显式重绘预检复用微信出口和同一排版输入。

## 回归

类型检查、构建及 DSH 全量回归通过。66 个测试文件，1,295 项通过、1 项跳过。Service 两项离线测试通过，覆盖重绘请求字节稳定性、批准、复用和拒绝。原始回执、快照、日志和隔离副本保存在本地验收目录。

P3 验收覆盖预检。正式根目录和可信 origin、付费授权以及原线程交付在后续生产验收核验。
