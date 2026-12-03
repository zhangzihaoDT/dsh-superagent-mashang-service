# Phase 4-C.2.2 · Runtime Build Provenance Closure

> 历史记录：结论为 **NOT READY**，基于当时运行实例和 `7285095`；不覆盖当前 HEAD `7ae8415`。PID、绝对路径和敏感标识已脱敏。

2026-12-03，北京时间。**NOT READY。** 已复现磁盘入口的发布补丁链，并核对补丁的 Git 文件对象。当前 PID 的加载时摘要、实际 Job 注册及基础 bundle 的完整 Git 来源仍待证明。

## A. 运行实例身份

| 项目 | 核查结果 |
| --- | --- |
| LaunchAgent | `gui/<uid>/local.dsh.superagent`，状态 running，`runs=2`，核查前后 PID 均为 `86617` |
| 宿主与 profile | Node 26.5.0 进程持有 `127.0.0.1:3082` 监听、LaunchAgent 日志和 Superagent 状态库。启动配置指向 DSH 0.2.1-rc.3、`--profile superagent` |
| 插件身份 | profile 链接与 manifest 解析出的入口是 `<repo>/lib/index.js`，插件版本 0.2.0。历史堆栈支持这一路径；当前 PID 未发现入口 JS 的文件映射或加载时审计 |
| 加载时间和文件替换 | 入口文件 birth 和 mtime 均为 2026-12-02 15:07:13 +08:00，ctime 为 15:08:17 +08:00。时间戳只描述当前磁盘文件。12 月 2 日验收绑定的是 PID 40564。当前 PID 的精确启动与模块加载时间缺少证据，无法排除加载后替换文件 |
| 探针限制 | `ps` 被运行环境拒绝，`launchctl procinfo` 要求 root；前次 `vmmap` 权限不足。未干预运行进程 |

12 月 2 日部署验收记录（历史文档，未作为本报告结论） · [027 复验](027-production-query-readiness-recheck.md)

## B. 两项 Job 的运行时注册

磁盘 build 同时声明 `order-config-mix` 与 `launch-lock-summary`，包含两项严格参数 Schema，并通过 `this.host.queries.run` 分发。运行状态库中的历史 Fast Path 记录已在 026 核实，可佐证过去的注册和路由。

当前 PID 的只读管理路由定义提供状态、健康、来源和设置。其中 `GET /orchestrator/api/state` 的响应结构不含 Job 注册、Schema 或处理器绑定。对 PID 所监听端口发起了单次 GET，本执行环境未建立连接，HTTP 状态为 000。未找到现成的只读运行时 Job 注册查询，当前实例的两个 Job 注册、Schema 等价和 ServiceQueries 绑定仍待核实。本轮没有提交会触发 Job 的请求。

`lib/index.js` · [状态路由](../src/app/http.ts) · [026 核查](026-production-readiness-for-agent-business-query.md)

## C. Build 与 Git 证据

- 当前磁盘入口 SHA-256 为 `9fe797ab8c433bcd6cecfa2fd8d416729b6d485831523bdd26cbc9dd6ea07210`。32 项发布清单全部复核匹配。清单自身 SHA-256 为 `fc161413ef3c20664269de59acf84f3a5b1f0cd4fe301840be17292c77dbc20c`。
- 将归档中的二进制产物补丁 `auth-bundle.patch` 应用于部署前备份的 `index.js)，仅输出到 stdout，复算得到完全相同的入口 SHA-256。已建立可复验的磁盘链条，即部署前 bundle → 归档补丁 → 当前磁盘入口。
- 源码补丁 `auth-source.patch` 与 `operations-source.patch` 涉及的五个文件，其 Git 对象前缀均与父提交 `52dd1e56187ba87b6e0d734af50d95f3bbe45e8b` 对应，修改后的对象均与提交 `728509587c9d629d21d14d72a229104ec0952803` 对应。这验证了补丁所覆盖内容的 Git 归属。部署保留原有基础 bundle 并直接打补丁，未找到基础 bundle 的完整构建输入清单，因此整套 build 所用的源 commit 及是否还包含其他未提交变更仍未知。
- 当前磁盘 manifest 为 0.2.0，SHA-256 为 `34f4315f7e3b240eb6a16214a5fa716c66abf89dc178add5dc581f0b3e90c789`。manifest 无 `gitHead`。发布记录、入口文件和补丁链未绑定 PID `<pid>` 的加载字节。

| 归档补丁 | SHA-256 |
| --- | --- |
| auth-bundle.patch | `d98ef4224fcbe250fb6f93fedf98ed95923804a26e0d8412c8118f086ee4ce11` |
| auth-source.patch | `b717e9ab5e1112c1b89d39969fce157b6b5b0237fce32fb24633b2f84807ad6b` |
| operations-source.patch | `ab785aca5f501afc4102e87875b40ddeee89d05cadaae0b17e86a95d66428818` |

`.artifacts/local-api-hardening-v1.YK8B89/release.sha256`

关闭剩余缺口所需的最小证据：

1. 维护方提供与 PID `<pid>` 或同一启动实例 ID 绑定的现有记录，含实际加载路径、加载时间、入口加载时摘要，以及两项 Job 的注册、Schema 版本或摘要和 ServiceQueries handler 标识。
2. 提供部署前基础 bundle 摘要对应的源提交与构建清单。若有额外未提交变更，同时提供补丁或源树 SHA-256。现有发布补丁和 32 项摘要可接续这条链。

## D. 既有快照复核

仅运行现有 Data Prepare 的 `verify()`，两份快照均返回 `verified` 且零不匹配。manifest 和规则版本的完整 SHA-256 与 027 记录逐项一致，依赖覆盖仍完整。

| Job | 快照 ID | Manifest SHA-256 | 规则版本 SHA-256 | 核查 |
| --- | --- | --- | --- | --- |
| launch-lock-summary | `13cf4c2e-9196-478f-bbd6-0bd022d9c5e9` | `641f2d74b329601a130b02a07f7e99479a3124f24dcc0caec07ab83720c38053` | `9ce1f031486265abf6879d719bfab720519b741ff67d18456295a9f8219abb7c` | 1 数据集、1 规则 |
| order-config-mix | `f3874c1e-ce10-4ab3-9037-c72c6e60a4fe` | `e7d4f611ca086a22f70ada9ef69f13ddeac8c7e131f9cdc612d47ba25af63016` | `bd35dafb30ff50821a3d01362e03963e01365f8026af742f856366317a762121` | 2 数据集、3 规则 |

本轮未重新生成副本、刷新业务源、执行 Job、改动生产配置或业务代码、部署或重启服务。
