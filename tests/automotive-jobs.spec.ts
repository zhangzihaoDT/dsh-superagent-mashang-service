import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { key, threadKey } from '../src/core/index.ts'
import { KV } from '../src/kv.ts'
import { automotiveIds, automotiveIntent } from '../src/app/automotive-query-params.ts'
import { automotiveGrant } from '../src/app/automotive-queries.ts'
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

  it('requires a unique grant matched to the principal, thread and job for local queries', async () => {
    const host = await startRuntime()
    try {
      const directory = join(host.directory, 'business-jobs', 'automotive-sales')
      mkdirSync(directory, { recursive: true })
      const grantFile = join(directory, 'grants.json')
      const principal = { source: 'feishu', id: 'alice' }
      const command = automotiveIntent(original)!
      const scope = { principal, thread: 'team' }
      const grant = { ...scope, jobs: [command.job], source: 'service-local', authorizationTicket: 'example-ticket' }
      writeFileSync(grantFile, JSON.stringify([grant]))
      expect(await automotiveGrant(host.directory, command, scope)).toEqual(grant)
      expect(await automotiveGrant(host.directory, command, { ...scope, thread: 'other' })).toBeUndefined()
      expect(await automotiveGrant(host.directory, command, { ...scope, principal: { ...principal, id: 'bob' } })).toBeUndefined()
      expect(await automotiveGrant(host.directory, automotiveIntent(examples[0][1])!, scope)).toBeUndefined()
      writeFileSync(grantFile, JSON.stringify([grant, grant]))
      expect(await automotiveGrant(host.directory, command, scope)).toBeUndefined()
      writeFileSync(grantFile, JSON.stringify([{
        ...scope, jobs: [command.job], directory: host.directory, manifestSha256: '0'.repeat(64),
      }]))
      expect(await automotiveGrant(host.directory, command, scope)).toBeUndefined()
    } finally { await host.stop() }
  })

  // Exercise the real Service engine against isolated synthetic Parquet.
  const service = process.env.DSH_TEST_AUTOMOTIVE_SERVICE
  it.skipIf(!service)('delivers all twelve local results and replays the original trigger once', async () => {
    const host = await startRuntime()
    try {
      const serviceRoot = join(host.directory, 'service-checkout')
      mkdirSync(serviceRoot)
      const git = (...args: string[]) => execFileSync('git', args, { cwd: serviceRoot })
      git('init', '-q')
      git('remote', 'add', 'origin', 'https://github.com/zhangzihaoDT/mashang-service.git')
      git('-c', 'user.name=Synthetic test', '-c', 'user.email=fixture@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'Fixture')
      for (const file of ['jobs/__init__.py', 'jobs/adapter.py', 'jobs/automotive_sales.py', 'jobs/config/jobs_config.json',
        '.opencode/skills/automotive-sales-query/scripts/automotive_query.py',
        '.opencode/skills/automotive-sales-query/scripts/query_catalog.json']) {
        const destination = join(serviceRoot, file)
        mkdirSync(dirname(destination), { recursive: true })
        copyFileSync(join(service!, file), destination)
      }
      symlinkSync(join(service!, '.venv'), join(serviceRoot, '.venv'), 'dir')
      vi.stubEnv('DSH_SUPERAGENT_BUSINESS_ROOT', serviceRoot)

      execFileSync(join(service!, '.venv/bin/python'), ['-B', '-c', [
        'import runpy, sys',
        'from pathlib import Path',
        'suite = runpy.run_path(".opencode/skills/automotive-sales-query/scripts/tests/test_automotive_query.py")',
        'suite["AutomotiveQueryTests"]().write_local_fixture(Path(sys.argv[1]))',
      ].join('\n'), serviceRoot], { cwd: service })
      // The synthetic brand table contains "sample", the model table contains XPeng P7.
      const inputs = examples.map(([job, text], index) => {
        const request = text.replace('小鹏汽车2026年10月销量', '品牌 sample 2026年10月销量')
          .replace('2026年1月至2026年10月', '2026年10月')
        const trigger = feishu('auto-query-' + index, request, { chat_type: 'p2p', root_id: 'om_authorized_topic' })
        return { job, trigger }
      })
      const directory = join(host.directory, 'business-jobs', 'automotive-sales')
      mkdirSync(directory, { recursive: true })
      const grants = inputs.map(({ job, trigger }) => ({
        principal: trigger.actor, thread: threadKey(trigger.threads[0]!), jobs: [job], source: 'service-local',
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
        expect(receipt!.text).toContain('来源 TP&MIX-ways 乘用车上险')
        if (missingMonth) {
          expect(receipt!.text).toContain('已核验数据截至 2026-10')
          host.runtime.receive(trigger)
          await host.runtime.idle()
          expect(host.runtime.store.get(KV.taskPlans.route(trigger.id))).toEqual(state)
        }
      }
      const unrelated = feishu('auto-other-topic', examples[11][1], { chat_type: 'p2p', root_id: 'om_other_topic' })
      host.runtime.receive(unrelated)
      await host.runtime.idle()
      expect(host.runtime.store.get(KV.taskPlans.route(unrelated.id))).toMatchObject({
        job: 'auto-dataset-status', path: 'fast', jobResult: { status: 'ACCESS_DENIED' },
      })
      expect(host.runtime.store.tickets.list()).toEqual([])
      expect(host.stream).not.toHaveBeenCalled()
    } finally { vi.unstubAllEnvs(); await host.stop() }
  }, 60_000)
})
