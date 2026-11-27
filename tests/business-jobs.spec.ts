/** Direct production-job authorization and execution; no production job is started. */
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { BUSINESS_JOBS, BusinessJobs, type BusinessJobId, type BusinessJobRun } from '../src/app/business-jobs.ts'
import { SettingsSchema } from '../src/policy.ts'
import type { Ticket, Trigger } from '../src/core/index.ts'

const NOW = Date.parse('2026-11-05T06:00:00Z')
const TRIGGER = 'trigger-1'
const FOLLOWUP = 'trigger-followup'

function serviceReceipt(job: BusinessJobId, runId: string, status = 'success'): BusinessJobRun {
  const spec = BUSINESS_JOBS[job]
  const base = { version: 1, job: spec.target, run_id: runId, status }
  if (spec.contractVersion === 1) return base
  const oldHash = 'a'.repeat(64)
  const newHash = 'b'.repeat(64)
  const before = Object.fromEntries(spec.datasets.map(id => [id, { sha256: oldHash, validated_cutoff: '2026-11-04T12:00:00' }]))
  const after = Object.fromEntries(spec.datasets.map(id => [id, {
    sha256: newHash, validated_cutoff: '2026-11-05T12:00:00', validated_cutoff_column: id === 'order_data' ? 'lock_time' : 'date',
  }]))
  const dataset_results = Object.fromEntries(spec.datasets.map(id => [id, { execution_status: 'succeeded',
    publish_status: 'published', returncode: 0, before_sha256: oldHash, after_sha256: newHash, verified: true, verification_errors: [] }]))
  return { ...base, contract_version: 2, outcome: status === 'success' ? 'all_succeeded' : status,
    new_data: status === 'success', before, after, changed_datasets: status === 'success' ? spec.datasets : [], dataset_results }
}

let directory = ''
const directories: string[] = []
afterEach(() => { for (const item of directories.splice(0)) rmSync(item, { recursive: true, force: true }); directory = '' })

function fixture(options: { allowed?: boolean; human?: boolean; now?: () => Date } = {}) {
  directory = mkdtempSync(join(tmpdir(), 'business-jobs-'))
  directories.push(directory)
  const settings = SettingsSchema.parse({
    sources: { feishu: { enabled: true, config: {} } },
    policy: { sources: { feishu: { allowed: options.allowed === false ? [] : [{ id: 'ou_alice', name: 'Alice' }] } } },
  })
  const triggers = new Map<string, Trigger>()
  const origin: Trigger = { id: TRIGGER, source: 'feishu', threads: [{ source: 'feishu', id: 'oc_team' }], actor: { source: 'feishu', id: 'ou_alice' },
    human: options.human !== false, at: new Date(NOW).toISOString(), text: '更新订单与下发线索', meta: {} }
  triggers.set(origin.id, origin)
  const ticket = {
    id: 'ticket-1',
    title: '更新订单数据',
    mandate: { strength: 'explicit', policyVersion: 'v', basis: { via: 'addressed', addressed: 'mention' }, actor: origin.actor, scope: '更新订单数据' },
    origin: { triggerId: origin.id, triggerIds: [origin.id] },
    inputs: [{ id: 'input-origin', kind: 'trigger', triggerId: origin.id, at: origin.at, human: true }],
    undelivered: [], assignments: [], channels: [], createdAt: origin.at, updatedAt: origin.at, decisionId: 'decision-1',
  } as unknown as Ticket
  const runs: { job: string; input: { root: string; runId: string; requestedBy: string } }[] = []
  const runner = vi.fn(async (job: BusinessJobId, input: { root: string; runId: string; requestedBy: string }) => {
    runs.push({ job, input })
    return { ...serviceReceipt(job, input.runId), summary: '数据更新完成', record_path: join(input.root, 'record.json') }
  })
  const jobs = new BusinessJobs({
    stateDir: directory,
    root: () => directory,
    readTrigger: id => triggers.get(id),
    settings: () => settings,
    now: options.now ?? (() => new Date(NOW)),
    run: runner,
  })
  return { directory, settings, triggers, origin, ticket, runs, runner, jobs }
}

it.each([
  ['data-refresh-daily', '更新订单与下发线索'],
  ['data-refresh-order-data', '更新订单数据'],
  ['update-tp-and-mix-ways-dataset', '更新 TP&MIX-ways 上险数据'],
] as const)('routes %s for an allowlisted explicit requester', async (job, request) => {
  const { jobs, ticket, runner, runs, origin } = fixture()
  origin.text = request
  ticket.mandate.scope = request
  const result = await jobs.execute(ticket, job, TRIGGER, new AbortController().signal)
  expect(result).toMatchObject({ job, status: 'success' })
  expect(runner).toHaveBeenCalledOnce()
  expect(runs[0]!.job).toBe(job)
  expect(runs[0]!.input.requestedBy).toContain(TRIGGER)
  const status = await jobs.status(ticket.id) as { last: { status: string; requestedBy: string }; job: string }
  expect(status.last.status).toBe('success')
  expect(status.last.requestedBy).toContain(TRIGGER)
  expect(status.job).toBe(job)
})

it('stores no pending state or confirmation code', async () => {
  const { jobs, ticket, directory } = fixture()
  await jobs.execute(ticket, 'data-refresh-daily', TRIGGER, new AbortController().signal)
  const name = readdirSync(join(directory, 'business-jobs')).find(item => item.endsWith('.json'))!
  const record = JSON.parse(readFileSync(join(directory, 'business-jobs', name), 'utf8')) as Record<string, unknown>
  expect(record).not.toHaveProperty('pending')
  expect(JSON.stringify(record)).not.toMatch(/confirmation|codeHash|expiresAt/)
})

it('uses the newest human request when no trigger id is supplied', async () => {
  const { jobs, ticket, triggers, runs } = fixture()
  ticket.inputs.push({ id: 'input-followup', kind: 'trigger', triggerId: FOLLOWUP, at: new Date(NOW + 1000).toISOString(), human: true })
  triggers.set(FOLLOWUP, { id: FOLLOWUP, source: 'feishu', threads: [{ source: 'feishu', id: 'oc_team' }], actor: { source: 'feishu', id: 'ou_alice' },
    human: true, at: new Date(NOW + 1000).toISOString(), text: '更新订单与下发线索', meta: {} })
  await jobs.execute(ticket, 'data-refresh-daily', undefined, new AbortController().signal)
  expect(runs[0]!.input.requestedBy).toContain(FOLLOWUP)
})

it('rejects an inferred ticket and an unallowlisted requester before running', async () => {
  const inferred = fixture()
  ;(inferred.ticket as unknown as { mandate: { strength: string } }).mandate.strength = 'inferred'
  await expect(inferred.jobs.execute(inferred.ticket, 'data-refresh-daily', TRIGGER, new AbortController().signal)).rejects.toThrow('明确授权')
  expect(inferred.runner).not.toHaveBeenCalled()
  const unauthorized = fixture({ allowed: false })
  await expect(unauthorized.jobs.execute(unauthorized.ticket, 'data-refresh-daily', TRIGGER, new AbortController().signal))
    .rejects.toThrow('白名单')
  expect(unauthorized.runner).not.toHaveBeenCalled()
})

it('rejects an unknown job, a job requiring approval, and a trigger that is not on the ticket', async () => {
  const { jobs, ticket, runner } = fixture()
  await expect(jobs.execute(ticket, 'rm-rf' as never, TRIGGER, new AbortController().signal)).rejects.toThrow('未登记')
  const original = BUSINESS_JOBS['data-refresh-daily'].approval
  BUSINESS_JOBS['data-refresh-daily'].approval = 'required'
  try {
    await expect(jobs.execute(ticket, 'data-refresh-daily', TRIGGER, new AbortController().signal)).rejects.toThrow('高风险')
  } finally { BUSINESS_JOBS['data-refresh-daily'].approval = original }
  await expect(jobs.execute(ticket, 'data-refresh-daily', 'not-on-ticket', new AbortController().signal)).rejects.toThrow('不属于该工单')
  expect(runner).not.toHaveBeenCalled()
})

it('rejects a non-human origin and does not treat quoted text as a requester', async () => {
  const { jobs, ticket } = fixture({ human: false })
  await expect(jobs.execute(ticket, 'data-refresh-daily', TRIGGER, new AbortController().signal)).rejects.toThrow('人类消息')
})

it('recovers a settled service record after a host restart', async () => {
  const { ticket, directory, triggers, settings } = fixture()
  const running = new BusinessJobs({
    stateDir: directory, root: () => directory, readTrigger: id => triggers.get(id), settings: () => settings,
    run: async (_job, input) => ({ status: 'running', run_id: input.runId }),
  })
  const result = await running.execute(ticket, 'data-refresh-daily', TRIGGER, new AbortController().signal)
  expect(result.status).toBe('running')
  const serviceRecord = join(directory, 'logs/production-jobs/records', `${result.run_id}.json`)
  mkdirSync(join(directory, 'logs/production-jobs/records'), { recursive: true })
  writeFileSync(serviceRecord, JSON.stringify({ ...serviceReceipt('data-refresh-daily', String(result.run_id)), summary: '完成', finished_at: new Date(NOW + 2000).toISOString() }))
  const recovered = await running.status(ticket.id) as { last: { status: string; summary: string } }
  expect(recovered.last.status).toBe('success')
  expect(recovered.last.summary).toBe('完成')
})

it.each([
  ['data-refresh-daily', 'https://office.example'],
  ['update-tp-and-mix-ways-dataset', 'https://mobile.example'],
] as const)('launches %s detached with its Tableau address and reads its run_id record', async (job, address) => {
  const { launchServiceJob } = await import('../src/app/business-jobs.ts')
  const root = mkdtempSync(join(tmpdir(), 'business-launch-'))
  vi.stubEnv('TABLEAU_SERVER_URL', 'https://office.example')
  vi.stubEnv('TABLEAU_SERVER_URL_MOBILE', 'https://mobile.example')
  try {
    mkdirSync(join(root, '.venv/bin'), { recursive: true })
    const python = join(root, '.venv/bin/python')
    writeFileSync(python, `#!/bin/sh
mkdir -p "$PWD/logs/production-jobs/records"
printf '%s' "$TABLEAU_SERVER_URL" > "$PWD/tableau-url"
printf '%s\n' '{"status":"success","summary":"fixture","run_id":"'"$MASHANG_JOB_RUN_ID"'"}' > "$PWD/logs/production-jobs/records/$MASHANG_JOB_RUN_ID.json"
exit 0
`, { mode: 0o755 })
    const result = await launchServiceJob(job, {
      root, runId: 'run-fixture', requestedBy: 'test', signal: new AbortController().signal,
    }, join(root, 'state'))
    expect(result.status).toBe('success')
    expect(result.run_id).toBe('run-fixture')
    expect(result.record_path).toBe(join(root, 'logs/production-jobs/records/run-fixture.json'))
    expect(readFileSync(join(root, 'tableau-url'), 'utf8')).toBe(address)
  } finally {
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
  }
})

it('registers business_job for a worker, not for the main Session, and refuses a foreign trigger without running', async () => {
  const { feishu, startRuntime } = await import('./fixtures/host.ts')
  const h = await startRuntime()
  try {
    const { sessionId } = await h.acceptedTicket(feishu('1', '@bot 更新订单数据'))
    expect(h.tools.get(sessionId)!.has('business_job')).toBe(true)
    expect(h.tools.get(h.runtime.masterId)!.has('business_job')).toBe(false)
    await expect(h.runTool(sessionId, 'business_job', { operation: 'run', job_id: 'data-refresh-daily', trigger_id: 'not-on-ticket' }))
      .rejects.toThrow('不属于该工单')
    expect(await h.runTool(sessionId, 'business_job', { operation: 'status' })).toMatchObject({ last: null })
  } finally { await h.stop() }
})

it('routes LS8 Mix inputs through the generic Worker snapshot operation', async () => {
  const { feishu, startRuntime } = await import('./fixtures/host.ts')
  const h = await startRuntime()
  try {
    const { sessionId } = await h.acceptedTicket(feishu('1', '@bot 刷新 LS8 配置并查询内饰 Mix'))
    const plan = { jobs: ['data-refresh-config-attribute'], datasets: ['config_attribute', 'order_data'] }
    const refresh = vi.spyOn(h.runtime.businessJobs, 'refreshSnapshot').mockResolvedValue({ status: 'success' })
    expect(await h.runTool(sessionId, 'business_job', { operation: 'refresh_snapshot', plan })).toMatchObject({ status: 'success' })
    expect(refresh).toHaveBeenCalledWith(expect.objectContaining({ mandate: expect.anything() }), plan, undefined, expect.any(AbortSignal))
  } finally { await h.stop() }
})

it('binds a generic snapshot only after all authorized jobs verify and keeps previous versions', async () => {
  const { directory, triggers, settings, ticket, origin } = fixture()
  origin.text = '刷新配置数据，刷新订单与下发线索'
  const run = vi.fn(async (job: BusinessJobId, input: { runId: string }) => serviceReceipt(job, input.runId))
  const snapshot = vi.fn().mockResolvedValue({ config_attribute: { path: 'config' }, order_data: { path: 'orders' } })
  const jobs = new BusinessJobs({ stateDir: directory, readTrigger: id => triggers.get(id), settings: () => settings, run, snapshot })
  const signal = new AbortController().signal
  const plan = { jobs: ['data-refresh-config-attribute'], datasets: ['config_attribute', 'order_data'] } as const
  const execute = (nextJobs = [...plan.jobs] as ('data-refresh-config-attribute' | 'data-refresh-daily')[], previous?: string) =>
    jobs.refreshSnapshot(ticket, { jobs: nextJobs, datasets: [...plan.datasets], continue_snapshot: previous }, TRIGGER, signal)
  const first = await execute() as { snapshot: { version: string; directory: string; runs: { runId: string }[] } }
  expect(first).toMatchObject({ status: 'success' })
  expect(first).toMatchObject({ snapshot_path: join(first.snapshot.directory, 'snapshot.json'),
    timing_ms: { refresh_and_verify: expect.any(Number), snapshot_and_bind: expect.any(Number) } })
  run.mockImplementationOnce(async (job, input) => serviceReceipt(job, input.runId, 'verification_failed'))
  expect(await execute(['data-refresh-config-attribute', 'data-refresh-daily'])).toMatchObject({
    status: 'verification_failed', failed_job: 'data-refresh-daily',
  })
  expect(snapshot).toHaveBeenCalledTimes(1)
  snapshot.mockRejectedValueOnce(new Error('source changed'))
  expect(await execute()).toMatchObject({ status: 'snapshot_failed' })
  expect(await jobs.status(ticket.id)).toMatchObject({ analysis_snapshot: { version: first.snapshot.version } })
  await expect(execute(['data-refresh-daily'], 'stale-version')).rejects.toThrow('当前绑定')
  // A confirmed failed write is replayed for the same Trigger. A different authorized Job can continue.
  expect(await execute(['data-refresh-daily'], first.snapshot.version)).toMatchObject({ status: 'verification_failed' })
  const next = await execute(['data-refresh-config-attribute'], first.snapshot.version) as typeof first
  expect(next.snapshot.version).not.toBe(first.snapshot.version)
  expect(next.snapshot.runs[0]).toEqual(first.snapshot.runs[0])
  expect(snapshot).toHaveBeenLastCalledWith(expect.any(String), next.snapshot.directory,
    [...plan.datasets], next.snapshot.runs.map(item => item.runId), signal)
  expect(JSON.parse(readFileSync(join(first.snapshot.directory, 'snapshot.json'), 'utf8'))).toMatchObject(first.snapshot)
})

it('resolves a primary origin-only trigger but refuses context, secondary origins, and non-human origins', async () => {
  const { directory, triggers, settings, ticket, origin } = fixture()
  origin.text = '刷新配置数据'
  const run = vi.fn(async (job: BusinessJobId, input: { runId: string }) => serviceReceipt(job, input.runId))
  const snapshot = vi.fn().mockResolvedValue({ config_attribute: { path: 'config' }, order_data: { path: 'orders' } })
  const jobs = new BusinessJobs({ stateDir: directory, readTrigger: id => triggers.get(id), settings: () => settings, run, snapshot })
  const originOnly = { ...ticket, inputs: [], origin: { triggerId: TRIGGER, triggerIds: [TRIGGER, FOLLOWUP] } }
  const plan = { jobs: ['data-refresh-config-attribute'], datasets: ['config_attribute', 'order_data'] } as const
  const execute = (current: Ticket, id?: string) => jobs.refreshSnapshot(current,
    { jobs: [...plan.jobs], datasets: [...plan.datasets] }, id, new AbortController().signal)
  await expect(execute(originOnly, TRIGGER)).resolves.toMatchObject({ snapshot: { triggerId: TRIGGER } })
  await expect(execute(originOnly)).resolves.toMatchObject({ snapshot: { triggerId: TRIGGER } })
  const current = await jobs.status(ticket.id)
  triggers.set(FOLLOWUP, { ...origin, id: FOLLOWUP })
  await expect(execute(originOnly, FOLLOWUP)).rejects.toThrow('拒绝生产写入')
  const context = ticket.inputs[0]!
  await expect(execute({ ...originOnly, inputs: [{ ...context, context: true } as typeof context] })).rejects.toThrow('拒绝生产写入')
  triggers.set(TRIGGER, { ...origin, human: false })
  await expect(execute(originOnly, TRIGGER)).rejects.toThrow('拒绝生产写入')
  expect(run).toHaveBeenCalledOnce()
  expect(await jobs.status(ticket.id)).toEqual(current)
})

it('rejects an unrelated job and unauthorized generic refresh before starting a write', async () => {
  const { jobs, ticket, runner } = fixture()
  const signal = new AbortController().signal
  await expect(jobs.refreshSnapshot(ticket, { jobs: ['data-refresh-daily'], datasets: ['config_attribute'] }, TRIGGER, signal))
    .rejects.toThrow('覆盖至少一个')
  expect(runner).not.toHaveBeenCalled()
  const unauthorized = fixture({ allowed: false })
  await expect(unauthorized.jobs.refreshSnapshot(unauthorized.ticket, {
    jobs: ['data-refresh-lock-attribution'], datasets: ['lock_attribution'],
  }, TRIGGER, signal)).rejects.toThrow('白名单')
  expect(unauthorized.runner).not.toHaveBeenCalled()
})

it('refuses a daily or composite refresh on the authorization for order_data alone', async () => {
  const { jobs, ticket, origin, runner } = fixture()
  const signal = new AbortController().signal
  origin.text = '更新订单数据，查询 LS8 锁单'
  await expect(jobs.execute(ticket, 'data-refresh-daily', TRIGGER, signal)).rejects.toThrow('未明确授权')
  await expect(jobs.refreshSnapshot(ticket, { jobs: ['data-refresh-config-attribute', 'data-refresh-order-data'],
    datasets: ['config_attribute', 'order_data'] }, TRIGGER, signal)).rejects.toThrow('未明确授权')
  origin.text = '更新订单与下发线索，只刷新订单表'
  await expect(jobs.execute(ticket, 'data-refresh-daily', TRIGGER, signal)).rejects.toThrow('未明确授权')
  origin.text = '更新订单与下发线索，不更新线索'
  await expect(jobs.execute(ticket, 'data-refresh-daily', TRIGGER, signal)).rejects.toThrow('未明确授权')
  expect(runner).not.toHaveBeenCalled()
  origin.text = '更新订单数据，只刷新订单表，完成后告诉我数据截止到什么时候。'
  await expect(jobs.execute(ticket, 'data-refresh-order-data', TRIGGER, signal)).resolves.toMatchObject({ status: 'success' })
  expect(runner).toHaveBeenCalledOnce()
})

it('recovers the same Trigger and run ID across a host restart without relaunching', async () => {
  const { directory, settings, origin } = fixture()
  const launch = vi.fn(async () => ({ status: 'running' }))
  const observe = vi.fn(async (job: BusinessJobId, _root: string, id: string) => serviceReceipt(job, id))
  const options = { stateDir: directory, root: () => directory, settings: () => settings, run: launch, observe }
  const trigger = { ...origin, addressed: 'mention' as const, text: '更新订单数据' }
  const signal = new AbortController().signal
  const first = await new BusinessJobs(options).executeTrigger(trigger, 'data-refresh-order-data', signal)
  expect(first.status).toBe('running')
  const recovered = await new BusinessJobs(options).executeTrigger(trigger, 'data-refresh-order-data', signal)
  expect(observe).toHaveBeenCalledExactlyOnceWith('data-refresh-order-data', directory, first.runId, signal)
  expect(recovered).toMatchObject({ runId: first.runId, status: 'all_succeeded', message: expect.stringContaining('lock_time') })
  expect(await new BusinessJobs(options).executeTrigger(trigger, 'data-refresh-order-data', signal)).toEqual(recovered)
  expect(launch).toHaveBeenCalledOnce()
})

it('reports partial writes and rejects an unscoped or outer CLI-only success', async () => {
  const { acceptRefreshReceipt, refreshMessage } = await import('../src/app/refresh-receipt.ts')
  const spec = BUSINESS_JOBS['data-refresh-daily']
  const runId = 'test-run'
  const partial = { ...serviceReceipt('data-refresh-daily', runId), status: 'failed',
    outcome: 'partial_write', changed_datasets: ['order_data'] }
  expect(acceptRefreshReceipt(partial, spec, runId)).toEqual(partial)
  expect(refreshMessage(spec, partial)).toContain('部分写入，整体未通过')
  expect(refreshMessage(spec, partial)).toContain('order_data · 执行 完成 · 发布 已发布 · 校验 通过')
  expect(acceptRefreshReceipt({ status: 'ok', summary_json: partial }, spec, runId).status).toBe('contract_invalid')
  const order = serviceReceipt('data-refresh-order-data', runId)
  expect(acceptRefreshReceipt({ ...order, changed_datasets: ['order_data', 'assign_data'] },
    BUSINESS_JOBS['data-refresh-order-data'], runId).status).toBe('contract_invalid')
})
