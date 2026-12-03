import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { executeServiceQuery } from '../src/app/service-queries.ts'

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')

it('renders a verified synthetic Mix receipt into the structured table without production data', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-service-receipt-mix-')))
  try {
    const snapshotDir = join(root, 'snapshot-v1')
    const python = join(root, '.venv/bin/python')
    const modulePath = join(root, 'workspace/business_scripts/order_config_mix.py')
    const definitions = {
      business_definition: 'synthetic business definition',
      config_semantics: 'synthetic config semantics',
      metrics: 'synthetic metrics',
    }
    const hashes = Object.fromEntries(Object.entries(definitions).map(([id, value]) => [id, sha256(value)]))
    const orders = 'synthetic order rows'
    const config = 'synthetic config rows'
    const orderHash = sha256(orders)
    const configHash = sha256(config)
    const definitionVersion = sha256(`{${Object.keys(hashes).sort()
      .map(id => `${JSON.stringify(id)}: ${JSON.stringify(hashes[id])}`).join(', ')}}`)
    const receipt = {
      contract_version: 1,
      status: 'success',
      script: 'workspace.business_scripts.order_config_mix',
      command: 'workspace.business_scripts.order_config_mix',
      generated_at: '2026-12-03T03:00:00Z',
      scope: {
        data_source: 'verified_snapshot',
        snapshot_version: 'snapshot-v1',
        definition_version: definitionVersion,
        definition_hashes: hashes,
        inputs: {
          order_data: { sha256: orderHash, size_bytes: orders.length },
          config_attribute: { sha256: configHash, size_bytes: config.length },
        },
        filters: { generation: 'LS9', dimension: 'seat_count' },
        time_window: { type: 'since_launch', field: 'lock_time', start: '2026-01-01T00:00:00+08:00',
          end_inclusive: '2026-12-03T10:00:00+08:00', event_data_cutoff: '2026-12-03T10:00:00+08:00',
          timezone: 'Asia/Shanghai', generation_starts: { LS9: '2026-01-01T00:00:00+08:00' } },
        metric_definition: { id: 'locked_orders', event_field: 'lock_time', retention_basis: null },
      },
      result: {
        total_orders: 10, known_orders: 10, missing_orders: 0, conflict_orders: 0, coverage: 1,
        groups: [
          { value: '五座', count: 6, share_of_known: 0.6, share_of_total: 0.6 },
          { value: '六座', count: 4, share_of_known: 0.4, share_of_total: 0.4 },
        ],
        dimension: 'seat_count', attribute_code: null, latest_matched_config_event_time: null,
        config_file_mtime: null, duplicate_order_rows_removed: 0,
      },
      warnings: [],
      errors: [],
      artifacts: {},
      followup_context: {},
    }

    mkdirSync(snapshotDir, { recursive: true })
    mkdirSync(join(root, '.venv/bin'), { recursive: true })
    mkdirSync(join(root, 'workspace/business_scripts'), { recursive: true })
    writeFileSync(modulePath, '# synthetic fixed entry\n')
    writeFileSync(join(snapshotDir, 'snapshot.json'), JSON.stringify({
      mode: 'copy', manifest_version: 1, version: 'snapshot-v1',
      definitions: Object.fromEntries(Object.entries(hashes).map(([id, digest]) => [id, { sha256: digest, size_bytes: definitions[id as keyof typeof definitions].length }])),
      datasets: {
        order_data: { sha256: orderHash, size_bytes: orders.length },
        config_attribute: { sha256: configHash, size_bytes: config.length },
      },
    }))
    writeFileSync(python, `#!/bin/sh\ncat <<'RECEIPT'\n${JSON.stringify(receipt)}\nRECEIPT\n`, { mode: 0o755 })
    chmodSync(python, 0o755)

    const result = await executeServiceQuery(root, join(snapshotDir, 'snapshot.json'),
      { job: 'order-config-mix', params: { generation: 'LS9', dimension: 'seat_count' } }, new AbortController().signal)
    expect(result.table).toMatchObject({
      introduction: 'LS9 · seat_count · 普通锁单（含已审批退款）',
      sections: [{
        description: '总分母 10 · 已知分母 10 · 缺失 0 · 冲突 0 · 覆盖率 100.00%',
        rows: [
          { label: '五座', count: 6, totalShare: '60.00%', knownShare: '60.00%' },
          { label: '六座', count: 4, totalShare: '40.00%', knownShare: '40.00%' },
        ],
      }],
    })
    expect(result.table!.notes).toContain('统计窗口 2026-01-01 00:00:00+08:00 至 2026-12-03 10:00:00+08:00')
    expect(result.message).toContain('• 五座 6 笔 · 全量占比 60.00% · 已知项占比 60.00%')
    expect(result.receipt).toMatchObject({ status: 'success', result: { total_orders: 10 } })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it.each([
  { total: 2, filled: 1, userCars: 1, retained: 1, share: 0.5, label: '50.00%' },
  { total: 2, filled: 0, userCars: 0, retained: 1, share: null, label: '暂不展示（订单类型填充率低于 50%）' },
  { total: 0, filled: 0, userCars: 0, retained: 0, share: null, label: '不可计算（累计锁单为 0）' },
])('preserves the verified launch receipt and renders the user-car share as $label', async ({ total, filled, userCars, retained, share, label }) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-service-receipt-')))
  try {
    const snapshotDir = join(root, 'snapshot-v1')
    const python = join(root, '.venv/bin/python')
    const modulePath = join(root, 'workspace/business_scripts/launch_lock_summary.py')
    const definition = 'synthetic definition'
    const orders = 'synthetic orders'
    const definitionHash = sha256(definition)
    const orderHash = sha256(orders)
    const definitionVersion = sha256(`{"business_definition": "${definitionHash}"}`)
    const receipt = {
      contract_version: 1,
      status: 'partial_success',
      script: 'workspace.business_scripts.launch_lock_summary',
      command: 'workspace.business_scripts.launch_lock_summary',
      generated_at: '2026-12-03T03:00:00Z',
      scope: {
        data_source: 'verified_snapshot',
        snapshot_version: 'snapshot-v1',
        definition_version: definitionVersion,
        definition_hashes: { business_definition: definitionHash },
        inputs: { order_data: { sha256: orderHash, size_bytes: orders.length } },
        filters: { generation: 'LS9', internal_test_orders: 'exclude' },
        time_window: { start: '2026-01-01T00:00:00+08:00', end: '2026-12-03T10:00:00+08:00', timezone: 'Asia/Shanghai' },
      },
      result: {
        generation: 'LS9',
        launch_date: '2026-01-01',
        launch_open_at: '2026-01-01T00:00:00+08:00',
        launch_open_source: 'first_qualifying_lock',
        lock_data_cutoff: '2026-12-03T10:00:00+08:00',
        lock_cutoff: '2026-12-03T10:00:00+08:00',
        requested_as_of: '2026-12-03',
        cumulative_lock_count: total,
        user_car_lock_count: userCars,
        user_car_share: share,
        retained_lock_count: retained,
        retention_basis: 'snapshot_refund_status',
        order_type_filled_count: filled,
        order_type_filled_ratio: total ? filled / total : null,
        test_orders_excluded: 0,
        checks: { deduplication: { status: 'passed' }, denominators: { status: 'passed' } },
      },
      warnings: [{ code: 'ORDER_TYPE_INCOMPLETE', message: 'One synthetic row has no order type.' }],
      errors: [],
      artifacts: {},
      followup_context: {},
    }

    mkdirSync(snapshotDir, { recursive: true })
    mkdirSync(join(root, '.venv/bin'), { recursive: true })
    mkdirSync(join(root, 'workspace/business_scripts'), { recursive: true })
    writeFileSync(modulePath, '# synthetic fixed entry\n')
    writeFileSync(join(snapshotDir, 'snapshot.json'), JSON.stringify({
      mode: 'copy', manifest_version: 1, version: 'snapshot-v1',
      definitions: { business_definition: { sha256: definitionHash, size_bytes: definition.length } },
      datasets: { order_data: { sha256: orderHash, size_bytes: orders.length } },
    }))
    writeFileSync(python, `#!/bin/sh\ncat <<'RECEIPT'\n${JSON.stringify(receipt)}\nRECEIPT\n`, { mode: 0o755 })
    chmodSync(python, 0o755)

    const result = await executeServiceQuery(root, join(snapshotDir, 'snapshot.json'),
      { job: 'launch-lock-summary', params: { generation: 'LS9' } }, new AbortController().signal)
    expect(result.version).toBe('snapshot-v1')
    expect(result.receipt).toMatchObject({ status: 'partial_success', result: { cumulative_lock_count: total } })
    expect(result.message).toContain('LS9 上市累计锁单')
    expect(result.message).toContain('部分订单的订单类型未填')
    expect(result.table).toMatchObject({
      columns: ['指标', '数值'],
      rows: [
        ['累计锁单', [{ text: String(total), bold: true }, { text: ' 笔' }]],
        ['用户车', [{ text: userCars + ' 笔 · 占比 ' }, { text: label, bold: share !== null }]],
        ['留存锁单', [{ text: String(retained), bold: true }, { text: ' 笔（按快照退款状态）' }]],
      ],
      notes: expect.arrayContaining([expect.stringContaining('部分订单的订单类型未填')]),
      footer: expect.stringContaining('快照 snapshot-v1'),
    })
  } finally { rmSync(root, { recursive: true, force: true }) }
})
