import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { executeServiceQuery } from '../src/app/service-queries.ts'

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')

it('validates a synthetic Service Receipt and preserves partial_success without running production queries', async () => {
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
        cumulative_lock_count: 2,
        user_car_lock_count: 1,
        user_car_share: 0.5,
        retained_lock_count: 1,
        retention_basis: 'snapshot_refund_status',
        order_type_filled_count: 1,
        order_type_filled_ratio: 0.5,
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
    expect(result.receipt).toMatchObject({ status: 'partial_success', result: { cumulative_lock_count: 2 } })
    expect(result.message).toContain('LS9 上市累计锁单')
    expect(result.message).toContain('部分订单的订单类型未填')
  } finally { rmSync(root, { recursive: true, force: true }) }
})
