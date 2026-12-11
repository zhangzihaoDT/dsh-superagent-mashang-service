import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { key } from '../src/core/index.ts'
import { KV } from '../src/kv.ts'
import { automotiveIds, automotiveIntent } from '../src/app/automotive-query-params.ts'
import { queryCommand } from '../src/app/service-query-params.ts'
import { feishu, startRuntime } from './fixtures/host.ts'

const examples = [
  ['auto-market-overview', '查询2026年10月全国汽车市场概况'],
  ['auto-brand-sales', '查询小鹏汽车2026年10月销量'],
  ['auto-brand-breakdown', '列出小鹏汽车26 年 11 月销量数据组成'],
  ['auto-model-sales', '查询2026年10月车型 P7 销量'],
  ['auto-model-energy-sales', '查询2026年10月车型 P7 BEV 销量'],
  ['auto-model-ranking', '查询2026年10月车型销量排名前5名'],
  ['auto-brand-ranking', '查询2026年10月品牌销量排名'],
  ['auto-geo-sales', '查询2026年10月区域市场销量'],
  ['auto-price-segment', '查询2026年10月价格带销量结构'],
  ['auto-product-segment', '查询2026年10月产品细分市场销量结构'],
  ['auto-sales-trend', '查询全国市场2026年1月至2026年10月销量趋势'],
  ['auto-dataset-status', '查询汽车上险数据覆盖月份'],
] as const
const original = examples[2][1]

describe('automotive Business Jobs', () => {
  it('maps all twelve whole requests to registered, validated commands', () => {
    expect(examples.map(([job]) => job).sort()).toEqual([...automotiveIds].sort())
    for (const [job, text] of examples) {
      const command = automotiveIntent(text)
      expect(command?.job, text).toBe(job)
      expect(queryCommand(job, command?.params)).toEqual(command)
    }
    expect(automotiveIntent(original)?.params).toEqual({ month: '2026-11', brand: '小鹏汽车' })
    expect(automotiveIntent(original + '，并分析原因')).toBeUndefined()
    expect(queryCommand('auto-market-overview', { month: '2026-11', manifest: '/tmp/file' })).toBeUndefined()
    expect(queryCommand('auto-sales-trend', { topic: 'geo', month: '2026-11', brand: '小鹏' })).toBeUndefined()
  })

  it('delivers a terminal access receipt on the original wording without a Worker or model', async () => {
    const host = await startRuntime()
    try {
      const trigger = feishu('auto-original', original)
      host.runtime.receive(trigger)
      await host.runtime.idle()
      expect(host.runtime.store.get(KV.taskPlans.route(trigger.id))).toMatchObject({
        job: 'auto-brand-breakdown', path: 'fast', attempts: [], jobResult: { status: 'ACCESS_DENIED' },
      })
      expect(host.runtime.store.receipts.get(key('auto-brand-breakdown', trigger.id))).toMatchObject({ status: 'sent' })
      expect(host.runtime.store.tickets.list()).toEqual([])
      expect(host.stream).not.toHaveBeenCalled()
    } finally { await host.stop() }
  })

  // Cross-repository acceptance uses the Service test engine's synthetic, immutable October handoff.
  const service = process.env.DSH_TEST_AUTOMOTIVE_SERVICE
  it.skipIf(!service)('delivers all twelve real Service results and replays the original trigger once', async () => {
    const host = await startRuntime()
    try {
      vi.stubEnv('DSH_SUPERAGENT_BUSINESS_ROOT', service!)
      const handoff = join(host.directory, 'october-fixture')
      execFileSync(join(service!, '.venv/bin/python'), ['-B', '-c', [
        'import runpy, shutil, sys',
        'suite = runpy.run_path(".opencode/skills/automotive-sales-query/scripts/tests/test_automotive_query.py")',
        'fixture = suite["AutomotiveQueryTests"]()',
        'fixture.setUp()',
        'try: shutil.copytree(fixture.root, sys.argv[1])',
        'finally: fixture.tearDown()',
      ].join('\n'), handoff], { cwd: service })
      // The synthetic brand table contains "sample", the model table contains XPeng P7.
      const inputs = examples.map(([job, text], index) => {
        const request = text.replace('小鹏汽车2026年10月销量', '品牌 sample 2026年10月销量')
          .replace('2026年1月至2026年10月', '2026年10月')
        const trigger = feishu('auto-query-' + index, request, { chat_type: 'p2p' })
        return { job, trigger }
      })
      const directory = join(host.directory, 'business-jobs', 'automotive-sales')
      mkdirSync(directory, { recursive: true })
      const grants = inputs.map(({ job, trigger }) => ({
        principal: trigger.actor, thread: trigger.channel!.thread,
        jobs: [job], directory: handoff,
        manifestSha256: createHash('sha256').update(readFileSync(join(handoff, 'manifest.json'))).digest('hex')
      }))
      writeFileSync(join(directory, 'grants.json'), JSON.stringify(grants))
      for (const { job, trigger } of inputs) {
        host.runtime.receive(trigger)
        await host.runtime.idle()
        const missingMonth = job === 'auto-brand-breakdown'
        const state = host.runtime.store.get(KV.taskPlans.route(trigger.id))
        const runId = 'dsh-query-' + createHash('sha256').update(trigger.id).digest('hex').slice(0, 32)
        const failure = join(host.directory, 'business-jobs', 'queries', runId, 'failure.json')
        expect(state, existsSync(failure) ? readFileSync(failure, 'utf8') : job).toMatchObject({
          path: 'fast', attempts: [], job,
          jobResult: { status: missingMonth ? 'DATA_NOT_AVAILABLE' : 'success' }
        })
        const receipt = host.runtime.store.receipts.get(key(job, trigger.id))
        expect(receipt, job).toMatchObject({ status: 'sent' })
        if (missingMonth) {
          expect(receipt!.text).toContain('已核验数据截至 2026-10')
          host.runtime.receive(trigger)
          await host.runtime.idle()
          expect(host.runtime.store.get(KV.taskPlans.route(trigger.id))).toEqual(state)
        }
      }
      expect(host.runtime.store.tickets.list()).toEqual([])
      expect(host.stream).not.toHaveBeenCalled()
    } finally { vi.unstubAllEnvs(); await host.stop() }
  }, 60_000)
})
