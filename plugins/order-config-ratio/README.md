# dsh-order-config-ratio

`order_config_ratio` 是 Native Worker 的只读配置查询入口。插件使用 Data Prepare 绑定 copy 快照，再由 `query.py` 将 V1 范围内的请求提交给 `workspace.business_scripts.order_config_mix`。车型别名、参数和旧 Tool 的结果字段由适配器转换。Service 回执随工具结果返回。

## 接口

```json
{
  "vehicle": "LS8 NEO",
  "metric": "locked_orders",
  "dimension": "seat_count",
  "refresh": false
}
```

- 指标包括普通锁单 `locked_orders`、留存锁单 `retained_locked_orders`、交付和开票。维度支持座位、动力、产品版本、订单类型、精确配置属性名或 `config:<属性编码>`。
- 支持 `start_date`、`end_date`、`time_window`、`order_type`、`test_drives`、`internal_test_orders`。座位查询支持 `group_by=power_type` 和 `power_type=增程/纯电`。旧 `exclude_test_orders` 字段继续表示排除试驾车。
- 对比小 F 两类动力时使用 `vehicle=小F`、`dimension=seat_count`、`group_by=power_type`。如需从实际开放时间计数，使用 `time_window=since_launch_open`。返回每个动力组的总分母、已知分母、缺失和冲突。
- `snapshot_dir` 可指定已登记的 Data Prepare 快照，也可使用 `business_job.refresh_snapshot` 返回的 `snapshot.directory`。已授权刷新绑定的旧快照会经校验并实体化成只读 copy manifest。显式快照校验失败时停止查询。
- 如需写入，由原请求通过单独的 `business_job` 授权相应范围。`refresh=true` 返回错误。隔离回放可从 Service 目录用 `.venv/bin/python -B` 执行 `query.py --request JSON`，并传入既有只读快照目录。

## 输出

回执兼容 `result.markdown`、`result.denominator`、`result.known_denominator`、`result.missing`、`result.coverage`、`result.groups`、`data.snapshot` 和 `warnings`。对于 Service V1，`service_receipt` 保存完整契约及规则、输入文件哈希和业务截止。`share` 为已知项占比，`share_of_total` 为全量占比。

带城市筛选、仅指定起始日或使用其他旧指标的调用仍可通过 Native 兼容分支在已校验快照上执行。Service V1 的异常由适配器原样传播其结构化错误码。
