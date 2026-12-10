import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { key } from '../src/core/index.ts'
import { CpcaBriefing } from '../src/app/cpca-briefing.ts'
import { assertDataReceipt } from '../src/app/cpca-capabilities.ts'
import { cpcaIntent, standaloneText } from '../src/app/cpca-intent.ts'
import { CPCA_EXPORT, CPCA_INGEST, CPCA_JOB, CPCA_POSTER, CPCA_REFRESH, CPCA_STANDARD, KNBASE_RESOLVE, managedProjects } from '../src/app/managed-projects.ts'
import { feishu, startRuntime } from './fixtures/host.ts'
import { feishuTrigger } from '../src/sources/feishu-trigger.ts'

const directories: string[] = []
const date = '2026-11-22'
const articleUrl = 'https://mp.weixin.qq.com/s/PublicCPCAArticle'
const refresh = { mode: 'refresh', date: 'latest' } as const
const wechat = { ...refresh, url: articleUrl }
const params = { mode: 'dry-run', date } as const
const signal = new AbortController().signal
const sha = (value: string) => createHash('sha256').update(value).digest('hex')
const write = (path: string, value: unknown) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(value))
}
afterEach(() => { for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true }); vi.restoreAllMocks() })

const posterLayout = {
  sections: [{
    label: '当年累计', period_text: '1月1日-11月22日', metrics: {
      passenger_retail: { value_text: '1,596.2', yoy_text: '-20%' },
      nev_retail: { value_text: '957.0', yoy_text: null },
    },
  }],
  footer: ['数据来源：乘联会（CPCA）｜单位：万辆。'],
}
const preflightTable = {
  columns: ['统计区间', '乘用车零售（万辆 / 同比）', '新能源零售（万辆 / 同比）'],
  rows: [['当年累计 · 1月1日-11月22日', '1,596.2 / -20%', '957.0 / —']],
  notes: posterLayout.footer,
}

function fixture() {
  const stateDir = realpathSync(mkdtempSync(join(tmpdir(), 'cpca-job-test-')))
  directories.push(stateDir)
  const data = join(stateDir, 'mashang-data')
  const service = join(stateDir, 'mashang-service')
  const projects = () => managedProjects({ DSH_SUPERAGENT_DATA_ROOT: data, DSH_SUPERAGENT_DATA_PYTHON: '/usr/bin/python3',
    DSH_SUPERAGENT_DATA_REPOSITORY: 'example/mashang-data' }, service)
  for (const project of Object.values(projects())) {
    mkdirSync(project.root)
    execFileSync('git', ['init', '-q'], { cwd: project.root })
    execFileSync('git', ['remote', 'add', 'origin', `https://github.com/${project.repository}.git`], { cwd: project.root })
  }
  const knbase = projects()['mashang-knbase'].root
  for (const path of [join(knbase, 'server/fetch-engine/cli.js'), join(service, 'jobs/cli.py'),
    join(service, 'workspace/business_scripts/cpca_market_retail_poster.py'),
    ...Object.values(projects()['mashang-data'].capabilities).map(entry => join(data, entry))]) write(path, '')
  const standard = 'standard source data'
  const standardPath = join(data, CPCA_STANDARD)
  mkdirSync(dirname(standardPath), { recursive: true })
  writeFileSync(standardPath, standard)
  const canonicalPath = join(data, CPCA_EXPORT)
  const business = { edition: date, an_opaque_business_value: 0.7 }
  const version = { contract: 'mashang-data.cpca.briefing', schema_version: '1.0', generated_at: '2026-11-26T05:30:05Z',
    source: { data_through: date, standard_dataset_sha256: sha(standard) } }
  write(canonicalPath, { ...version, latest_edition: date, editions: [business] })
  const formal = join(service, 'workspace/outputs/charts/cpca_market_retail_poster', date)
  const json = join(formal, 'briefing.json')
  const png = join(formal, 'poster.png')
  const review = join(service, 'logs/production-jobs', CPCA_POSTER, date, 'initial')
  const candidate = join(review, 'candidate.png')
  const reviewJson = join(review, 'briefing.json')
  const execution = { requested_model: 'opencode/gemini-nano-banana-2.1', prompt_version: 'V1.1', reference_version: '2026-10-31' }
  const writeBriefing = (path: string, snapshot: string, details = {}) =>
    write(path, { business, export: { ...version, path: snapshot }, layout: posterLayout, execution: { ...execution, ...details } })
  const validation = { stdout: '  cross-check: standard_dataset.csv + period JSON\n', exitCode: 0 }
  const serviceResult = (snapshot: string, outcome = 'preflight_passed', details = {}, status = 'ok', exitCode = 0) => ({
    stdout: JSON.stringify({ job_id: CPCA_POSTER, status, returncode: exitCode,
      summary_json: { scope: { data_source: snapshot }, artifacts: { json, png },
        result: { edition: date, outcome, ...details } } }), exitCode,
  })
  const command = vi.fn<NonNullable<ConstructorParameters<typeof CpcaBriefing>[0]['command']>>()
    .mockImplementation(async (_program, _args, options) => {
      if (options.cwd === data) return validation
      const snapshot = options.env.MASHANG_DATA_CPCA_BRIEFING!
      writeBriefing(json, snapshot)
      const prepared = options.env.DSH_CPCA_PREPARED_BRIEFING
      if (prepared) writeBriefing(prepared, snapshot, { acceptance_status: 'preflight_passed' })
      return serviceResult(snapshot)
    })
  const job = new CpcaBriefing({ stateDir, projects, command })
  return { job, command, projects, stateDir, canonicalPath, standardPath, data, service, json, png, candidate, reviewJson,
    serviceResult, writeBriefing, validation, knbase }
}

const arg = (args: string[], name: string) => args[args.indexOf(name) + 1]!
const timestamp = '2026-11-26T05:30:05Z'
const articleTitle = '【周度分析】车市扫描(2026年11月16日-11月22日)'
const jsonReceipt = (value: object, exitCode = 0) => ({ stdout: JSON.stringify(value) + '\n', exitCode })
const childReceipt = (args: string[], capability_id: string, status: string, error: unknown = null) => ({
  capability_id, schema_version: '1.0', request_id: arg(args, '--request-id'), status, error,
  started_at: timestamp, finished_at: timestamp, elapsed_ms: 0,
})

function resolveArticle(args: string[], variant = 'ok') {
  const path = 'article-11111111-1111-1111-1111-111111111111.md'
  const file = join(arg(args, '--output-dir'), path)
  const bytes = Buffer.from(`---\ntitle: ${JSON.stringify(articleTitle)}\nsource: "${articleUrl}"\noriginal_source: "${articleUrl}"\n` +
    `canonical_url: "${articleUrl}"\nauthor: "乘联分会"\npublisher: "乘联分会"\npublished_at: "${timestamp}"\n` +
    `fetched_at: "${timestamp}"\nformat: markdown\n---\n\n# ${articleTitle}\n\n样本\n`)
  if (variant === 'symlink') {
    writeFileSync(file + '.target', bytes)
    symlinkSync(file + '.target', file)
  } else writeFileSync(file, bytes)
  return jsonReceipt({ ...childReceipt(args, KNBASE_RESOLVE, 'resolved'),
    ...(variant === 'unrelated' && { request_id: 'other' }),
    source: { original_url: articleUrl, final_url: articleUrl, type: 'wechat',
      title: variant === 'metadata' ? '不一致的标题' : articleTitle, author: '乘联分会', publisher: '乘联分会', published_at: timestamp,
      verification: { http_status: 200, redirects: 0, transport: 'https', declared_canonical_url: articleUrl } },
    artifact: { path, format: 'markdown', size_bytes: bytes.length, sha256: variant === 'digest' ? '0'.repeat(64) : sha(bytes.toString()) },
  }, variant === 'exit' ? 1 : 0)
}

function dataChild(h: ReturnType<typeof fixture>, args: string[], status: 'updated' | 'no_new_data' | 'failed' | 'timeout',
  variant?: 'wrong_export' | 'wrong_input' | 'historical' | 'month_audit') {
  const ingest = basename(args[0]!) === 'cpca_ingest.py'
  const conflicts = status === 'failed' && ingest ? [{ article_type: 'weekly_market_scan', period_end: date, source_url: articleUrl,
    differences: [{ metric: 'passenger_retail', field: 'value', incoming: 98.4, canonical: 99.4 }] }] : []
  const error = status === 'timeout' ? { code: 'deadline_exceeded', stage: 'lock', message: '超时' } : status === 'failed'
    ? { code: ingest ? 'period_conflict' : 'refresh_failed', stage: 'ingest', message: '失败' } : null
  const start = '2026-11-01'
  const officialUrl = 'https://www.cpcaauto.com/newslist.php?types=csjd&id=4396'
  const file = ingest ? arg(args, '--input-md') : undefined
  const bytes = file ? readFileSync(file) : undefined
  return jsonReceipt({ ...childReceipt(args, ingest ? CPCA_INGEST : CPCA_REFRESH, status, error),
    edition_before: status === 'updated' && variant !== 'historical' ? '2026-11-15' : date,
    edition_after: date, latest_edition: date, data_through: date, edition_count: 1, canonical_export_path: CPCA_EXPORT,
    sha256: variant === 'wrong_export' ? '0'.repeat(64) : sha(readFileSync(h.canonicalPath, 'utf8')),
    source: { publisher: 'CPCA', origin: 'official', article_id: '4396', title: articleTitle,
      url: officialUrl, published_at: timestamp, published_date: '2026-11-25' },
    ...(file && bytes ? { conflicts,
      input_source: { source_type: 'wechat', url: arg(args, '--source-url'), title: articleTitle, published_at: timestamp },
      input_file: { name: basename(file), size_bytes: bytes.length, sha256: variant === 'wrong_input' ? '0'.repeat(64) : sha(bytes.toString()) },
      input_edition: { article_type: 'weekly_market_scan', period_start: start, period_end: variant === 'historical' ? '2026-11-15' : date,
        period_kind: 'month_to_date', article_start: '2026-11-16', article_end: date },
    } : { official_check: { list_url: officialUrl, pages: [{ url: officialUrl, sha256: sha('page'), article_count: 20 }],
      checked_at: timestamp, anchor_article_id: '4396', latest_listed_period_end: date }, deferred_month_ends: [],
      ...(variant === 'month_audit' && { archived_month_ends: ['2026-11-30'], latest_dataset_period: '2026-11-30' }) }),
  }, status === 'timeout' ? 124 : status === 'failed' ? 1 : 0)
}

it('resolves one article, reuses the current Canonical, and preflights in the same auditable parent', async () => {
  const h = fixture()
  h.command.mockImplementationOnce(async (_program, args) => resolveArticle(args))
    .mockImplementationOnce(async (_program, args) => dataChild(h, args, 'no_new_data'))
  const input = { ...wechat, preflight_if_current: true } as const
  const run = await h.job.run(input, 'one-parent', 'operator', signal)
  expect(run).toMatchObject({ status: 'preflight_passed', service_outcome: 'preflight_passed', export: { edition: date } })
  const steps = run.steps.filter(step => step.capability !== 'verify_root')
  expect(steps.map(step => [step.capability, step.status, step.parent_run_id])).toEqual([
    [KNBASE_RESOLVE, 'success', run.run_id], [CPCA_INGEST, 'no_new_data', run.run_id],
    ['validate', 'success', run.run_id], [CPCA_POSTER, 'preflight_passed', run.run_id],
  ])
  expect(h.command.mock.calls.at(-1)?.[1]).toContain('mode=dry-run')
  expect(run.render_authorization).toBeUndefined()
  expect(run.delivery).toBeUndefined()
  expect(await h.job.run(input, 'one-parent', 'operator', signal)).toEqual(run)
  expect(h.command).toHaveBeenCalledTimes(4)
})

it('pins the exact validated bytes, resolves an explicit edition, strips inherited settings and replays a request once', async () => {
  const h = fixture()
  const run = await h.job.run({ ...params, date: 'latest' }, 'same', 'operator', signal)
  expect(run).toMatchObject({ status: 'preflight_passed', export: { edition: date, path: h.canonicalPath }, service_outcome: 'preflight_passed' })
  expect(run.artifacts).toBeUndefined()
  const [validator, dataArgs, dataOptions] = h.command.mock.calls[0]!
  const [adapter, serviceArgs, serviceOptions] = h.command.mock.calls[1]!
  expect(validator).toBe('/usr/bin/python3')
  expect(adapter).toBe(join(h.service, '.venv/bin/python'))
  expect(dataOptions.cwd).toBe(h.data)
  expect(serviceOptions.cwd).toBe(h.service)
  expect(dataOptions.env.MASHANG_DATA_CPCA_BRIEFING).toBeUndefined()
  expect(serviceOptions.env.MASHANG_DATA_CPCA_BRIEFING).toBe(dataArgs[2])
  expect(serviceOptions.env).not.toHaveProperty('OPENCODE_API_KEY')
  expect(serviceArgs).toContain(`date=${date}`)
  expect(serviceArgs).toContain('mode=dry-run')
  expect(serviceArgs).not.toContain('mode=render')
  expect(await h.job.run({ ...params, date: 'latest' }, 'same', 'operator', signal)).toEqual(run)
  expect(h.command).toHaveBeenCalledTimes(2)
  await expect(h.job.run(params, 'same', 'operator', signal)).rejects.toThrow('不能更改参数')
})

it.each(['exit', 'skipped', 'changed_export', 'stale_standard'])('blocks Service when data verification finds %s', async failure => {
  const h = fixture()
  h.command.mockImplementationOnce(async () => {
    if (failure === 'exit') return { stdout: '', exitCode: 1 }
    if (failure === 'skipped') return { stdout: 'shape only', exitCode: 0 }
    if (failure === 'changed_export') writeFileSync(h.canonicalPath, '{}')
    if (failure === 'stale_standard') writeFileSync(h.standardPath, 'new CSV')
    return h.validation
  })
  const result = await h.job.run(params, 'invalid', 'operator', signal)
  expect(result.status).toBe('data_validation_failed')
  expect(result.artifacts).toBeUndefined()
  expect(h.command).toHaveBeenCalledOnce()
})

it('checks for export changes during the Service call and rejects a Service response for another edition', async () => {
  const h = fixture()
  h.command.mockImplementationOnce(async () => h.validation)
    .mockImplementationOnce(async () => {
      writeFileSync(h.canonicalPath, readFileSync(h.canonicalPath, 'utf8') + '\n')
      return h.serviceResult('ignored')
    })
  expect((await h.job.run(params, 'race', 'operator', signal)).status).toBe('data_validation_failed')
  h.command.mockImplementationOnce(async () => h.validation)
    .mockImplementationOnce(async (_p, _a, { env }) => h.serviceResult(env.MASHANG_DATA_CPCA_BRIEFING!, 'preflight_passed', { edition: '2026-11-15' }))
  expect((await h.job.run(params, 'wrong-edition', 'operator', signal)).status).toBe('data_validation_failed')
})

it('calls the official capability directly and pins its canonical export only after a successful advance', async () => {
  const h = fixture()
  for (const [upstream, parent] of [['no_new_data', 'no_new_data'], ['failed', 'data_update_failed'], ['timeout', 'timeout']] as const) {
    h.command.mockImplementationOnce(async (_program, args) => dataChild(h, args, upstream))
    const result = await h.job.run(refresh, upstream, 'operator', signal)
    expect(result).toMatchObject({ status: parent, steps: [expect.anything(), expect.anything(),
      { capability: CPCA_REFRESH, receipt: { status: upstream } }] })
  }
  expect(h.command).toHaveBeenCalledTimes(3)
  h.command.mockClear().mockImplementationOnce(async (_program, args) => dataChild(h, args, 'updated'))
  const result = await h.job.run(refresh, 'updated', 'operator', signal)
  expect(result.status).toBe('preflight_passed')
  expect(result.steps.map(step => step.capability)).toEqual(['verify_root', 'verify_root', CPCA_REFRESH, 'validate', CPCA_POSTER])
  expect(h.command.mock.calls[0]![1][0]).toBe(join(h.data, 'scripts/cpca_refresh.py'))
  expect(h.command.mock.calls[2]![1]).toContain('mode=dry-run')
})

it('passes raw Knbase bytes to Data, links all child runs and replays the completed request', async () => {
  const h = fixture()
  h.command.mockImplementationOnce(async (_program, args) => resolveArticle(args))
    .mockImplementationOnce(async (_program, args) => dataChild(h, args, 'updated'))
  const run = await h.job.run(wechat, 'wechat', 'operator', signal)
  expect(run.status).toBe('preflight_passed')
  const [knbase, data, validation, poster] = run.steps.slice(3)
  expect(knbase).toMatchObject({ capability: KNBASE_RESOLVE, parent_run_id: run.run_id, receipt: { status: 'resolved', request_id: knbase?.run_id } })
  expect(data).toMatchObject({ capability: CPCA_INGEST, input_run_id: knbase?.run_id, receipt: { request_id: data?.run_id,
    input_file: { sha256: run.article?.sha256 } } })
  expect(validation?.input_run_id).toBe(data?.run_id)
  expect(poster?.input_run_id).toBe(validation?.run_id)
  expect(readFileSync(run.export!.snapshot_path)).toEqual(readFileSync(h.canonicalPath))
  expect(await h.job.run(wechat, 'wechat', 'operator', signal)).toEqual(run)
  expect(h.command).toHaveBeenCalledTimes(4)
})

it.each(['symlink', 'metadata', 'digest', 'unrelated', 'exit', 'failed', 'timeout'])(
  'blocks ingest and poster when Knbase returns %s', async variant => {
    const h = fixture()
    h.command.mockImplementationOnce(async (_program, args) => {
      if (variant !== 'failed' && variant !== 'timeout') return resolveArticle(args, variant)
      return jsonReceipt({ ...childReceipt(args, KNBASE_RESOLVE, variant, { code: variant === 'timeout' ? 'deadline_exceeded' : 'network_error',
        stage: 'fetch', message: '网络故障' }), source: null, artifact: null }, variant === 'timeout' ? 124 : 1)
    })
    const result = await h.job.run(wechat, variant, 'operator', signal)
    expect(result.status).toBe(variant === 'timeout' ? 'timeout' : 'url_resolution_failed')
    expect(h.command).toHaveBeenCalledOnce()
    expect(result.article).toBeUndefined()
  })

it.each([
  ['duplicate', 'no_new_data', undefined, undefined, 'no_new_data', 2],
  ['redraw', 'no_new_data', undefined, 'preview', 'preflight_passed', 4],
  ['conflict', 'failed', undefined, 'preview', 'data_conflict', 2],
  ['wrong canonical digest', 'updated', 'wrong_export', undefined, 'data_validation_failed', 2],
  ['wrong input digest', 'updated', 'wrong_input', undefined, 'data_update_failed', 2],
  ['historical update', 'updated', 'historical', 'preview', 'no_new_edition', 2],
] as const)('handles %s from real-contract Data receipts', async (id, status, variant, redraw, expected, calls) => {
  const h = fixture()
  h.command.mockImplementationOnce(async (_program, args) => resolveArticle(args))
    .mockImplementationOnce(async (_program, args) => dataChild(h, args, status, variant))
  const result = await h.job.run({ ...wechat, redraw }, id, 'operator', signal)
  expect(result.status).toBe(expected)
  if (calls === 4) expect(h.command.mock.calls.at(-1)?.[1]).toContain('mode=dry-run')
  if (status === 'failed') expect(result.steps.at(-1)?.receipt).toHaveProperty('conflicts.0.differences.0.incoming', 98.4)
  expect(h.command).toHaveBeenCalledTimes(calls)
})

it('keeps a non-weekly month-end audit from official refresh without advancing or preflighting', async () => {
  const h = fixture()
  h.command.mockImplementationOnce(async (_program, args) => dataChild(h, args, 'no_new_data', 'month_audit'))
  const result = await h.job.run(refresh, 'month-audit', 'operator', signal)
  expect(result.status).toBe('no_new_data')
  const step = result.steps.find(item => item.capability === CPCA_REFRESH)
  expect(step?.receipt).toMatchObject({ status: 'no_new_data', edition_before: date, edition_after: date,
    archived_month_ends: ['2026-11-30'], latest_dataset_period: '2026-11-30' })
  expect(h.command).toHaveBeenCalledOnce()
})

it('accepts a month-end 车市扫描 ingest that advances to the month end', () => {
  const article = { path: '/tmp/article.md', size_bytes: 1, sha256: 'a'.repeat(64), source_url: articleUrl, producer_run_id: 'knbase' }
  const source = { title: '【周度分析】车市扫描(20261123-1130)', published_at: timestamp }
  const receipt = {
    capability_id: CPCA_INGEST, schema_version: '1.0', request_id: 'month-ingest', status: 'updated',
    edition_before: '2026-11-22', edition_after: '2026-11-30', latest_edition: '2026-11-30', data_through: '2026-11-30',
    source: { publisher: 'CPCA', origin: 'wechat', article_id: null, title: source.title, url: articleUrl,
      published_at: timestamp, published_date: '2026-12-03' },
    edition_count: 140, canonical_export_path: CPCA_EXPORT, sha256: 'b'.repeat(64),
    input_source: { source_type: 'wechat', url: articleUrl, title: source.title, published_at: timestamp },
    input_file: { name: 'article.md', size_bytes: 1, sha256: article.sha256 },
    input_edition: { article_type: 'weekly_market_scan', period_start: '2026-11-01', period_end: '2026-11-30',
      period_kind: 'month', article_start: '2026-11-23', article_end: '2026-11-30' },
    conflicts: [],
  }
  expect(() => assertDataReceipt(receipt as never, article as never, source as never)).not.toThrow()
})

it.each([true, false])('resumes an interrupted update only when a verified Data receipt exists (%s)', async known => {
  const h = fixture()
  h.command.mockImplementationOnce(async (_program, args) => dataChild(h, args, 'updated'))
  const run = await h.job.run(refresh, 'resume', 'operator', signal)
  const parent = join(h.stateDir, 'business-jobs/cpca-weekly-briefing', `${run.run_id}.json`)
  const steps = run.steps.slice(0, 3)
  if (!known) Object.assign(steps[2]!, { status: 'data_updating', receipt: undefined })
  write(parent, { ...run, steps, status: 'data_updating', finished_at: undefined, export: undefined })
  h.command.mockClear()
  const resumed = await h.job.run(refresh, 'resume', 'operator', signal)
  expect(resumed.status).toBe(known ? 'preflight_passed' : 'data_update_failed')
  expect(h.command).toHaveBeenCalledTimes(known ? 2 : 0)
  expect(resumed.steps.filter(step => step.capability === CPCA_REFRESH)).toHaveLength(1)
})

it('enforces preview isolation and preserves the complete WeChat URL in Source commands', async () => {
  const h = fixture()
  const url = `${articleUrl}?from=wechat&scene=1`
  const request = feishu('wx', `/job cpca-weekly-briefing mode=refresh url=${url} redraw=preview`, { chat_type: 'p2p' })
  expect(cpcaIntent(request)).toEqual({ params: { ...refresh, url, redraw: 'preview' } })
  expect(cpcaIntent({ ...request, text: request.text.replace('mode=refresh', 'mode=dry-run') })).toEqual({})
  expect(cpcaIntent({ ...request, text: request.text.replace('mp.weixin.qq.com', 'mp.weixin.qq.com.example.org') })).toEqual({})
  await expect(h.job.run({ ...wechat, mode: 'dry-run' }, 'without-isolation', 'operator', signal)).rejects.toThrow('需要本地隔离')
  expect(h.command).not.toHaveBeenCalled()
})

it.each(['rejected', 'approved'] as const)('reconciles a pending result only after the Service records %s manually', async decision => {
  const h = fixture()
  const image = 'candidate-bytes'
  const digest = sha(image)
  let pinned = ''
  h.command.mockImplementationOnce(async () => h.validation)
    .mockImplementationOnce(async (_p, _a, { env }) => {
      pinned = env.MASHANG_DATA_CPCA_BRIEFING!
      h.writeBriefing(h.reviewJson, pinned, { acceptance_status: 'pending_review', image_sha256: digest })
      writeFileSync(h.candidate, image)
      return h.serviceResult(pinned, 'pending_review', {
        attempt: 'initial', candidate_path: h.candidate, candidate_sha256: digest, review_briefing_path: h.reviewJson,
      }, 'pending_review')
    })
  const run = await h.job.run(params, 'review', 'operator', signal)
  expect(run.status).toBe('pending_review')
  expect(run.artifacts).toBeUndefined()
  const review = { acceptance_status: decision, image_sha256: digest, review_method: 'manual', review_note: '区间不符' }
  h.writeBriefing(h.reviewJson, pinned, review)
  if (decision === 'approved') {
    expect((await h.job.run(params, 'review', 'operator', signal)).status).toBe('pending_review')
    h.writeBriefing(h.json, pinned, review)
    writeFileSync(h.png, image)
  }
  const reconciled = await h.job.run(params, 'review', 'operator', signal)
  if (decision === 'approved') {
    expect(reconciled).toMatchObject({ status: 'success', artifacts: { 'briefing.json': h.json, 'poster.png': h.png } })
  } else {
    expect(reconciled).toMatchObject({ status: 'validation_failed', error: '区间不符' })
    expect(reconciled.artifacts).toBeUndefined()
  }
  expect(h.command).toHaveBeenCalledTimes(2)
})

it('reuses existing approved files and refuses failed Service results even if their response lists a PNG', async () => {
  const h = fixture()
  const artifacts = { 'briefing.json': h.json, 'poster.png': h.png }
  h.writeBriefing(h.json, h.canonicalPath, { acceptance_status: 'approved', review_method: 'manual', image_sha256: sha('approved') })
  writeFileSync(h.png, 'approved')
  h.command.mockImplementationOnce(async () => h.validation)
    .mockImplementationOnce(async (_p, _a, { env }) => h.serviceResult(env.MASHANG_DATA_CPCA_BRIEFING!, 'preflight_passed', { existing_approved: true }))
  expect(await h.job.run(params, 'reused', 'operator', signal)).toMatchObject({ status: 'success', artifacts })
  expect(readFileSync(h.png, 'utf8')).toBe('approved')
  h.command.mockImplementationOnce(async () => h.validation)
    .mockImplementationOnce(async (_p, _a, { env }) =>
      h.serviceResult(env.MASHANG_DATA_CPCA_BRIEFING!, 'validation_failed', { summary: '区间不符' }, 'failed', 1))
  const failed = await h.job.run(params, 'rejected', 'operator', signal)
  expect(failed).toMatchObject({ status: 'validation_failed', error: '区间不符' })
  expect(failed.artifacts).toBeUndefined()
})

it.each(['timeout', 'submission_uncertain'] as const)('records %s without repeating the Service call on replay', async status => {
  const h = fixture()
  h.command.mockImplementationOnce(async () => h.validation)
    .mockImplementationOnce(async (_p, _a, { env }) => status === 'timeout'
      ? { stdout: JSON.stringify({ job_id: CPCA_POSTER, status: 'failed', error: 'timeout (240s)' }), exitCode: 1 }
      : h.serviceResult(env.MASHANG_DATA_CPCA_BRIEFING!, status, {}, 'failed', 1))
  const result = await h.job.run(params, status, 'operator', signal)
  expect(result.status).toBe(status)
  expect(result.artifacts).toBeUndefined()
  expect(await h.job.run(params, status, 'operator', signal)).toEqual(result)
  expect(h.command).toHaveBeenCalledTimes(2)
})

it('binds one production redraw to its approved input, records Service events and delivers only the approved bytes', async () => {
  const h = fixture()
  const origin = { trigger_id: 'source-trigger', message_id: 'om_thread', chat_id: 'oc_chat', direct: true, threaded: false }
  const input = await h.job.run({ mode: 'dry-run', date: 'latest', redraw: 'preview' }, 'source-trigger', 'feishu:ou_user', signal, origin)
  expect(input.feishu_origin).toEqual(origin)
  expect(input.preflight_table).toEqual(preflightTable)
  const identity = '1'.repeat(32)
  const image = 'generated poster bytes'
  const fingerprint = sha(image)
  const auth = { action: 'render', reference: 'feishu:om_confirmation', sha256: input.export!.sha256 } as const
  const send = vi.fn().mockResolvedValue({ messageId: 'om_delivered', chatId: 'oc_chat' })
  await expect(h.job.release(input.run_id, { action: 'deliver', send }, signal)).rejects.toThrow('人工批准')
  await expect(h.job.release(input.run_id, { ...auth, sha256: '0'.repeat(64) }, signal)).rejects.toThrow('单次授权')
  expect(h.command).toHaveBeenCalledTimes(2)
  h.command.mockImplementationOnce(async (_program, args, options) => {
    const { env } = options
    const prepared = readFileSync(input.prepared_briefing!.path, 'utf8')
    expect(env.DSH_CPCA_PREPARED_BRIEFING).toBe(input.prepared_briefing!.path)
    expect(env.DSH_CPCA_PREPARED_SHA256).toBe(sha(prepared))
    const attempt = args.find(value => value.startsWith('redraw='))!.slice('redraw='.length)
    const review = join(h.service, 'logs/production-jobs', CPCA_POSTER, date, attempt)
    const candidate = join(review, 'candidate.png')
    const briefing = join(review, 'briefing.json')
    h.writeBriefing(briefing, env.MASHANG_DATA_CPCA_BRIEFING!, { acceptance_status: 'pending_review', image_sha256: fingerprint })
    writeFileSync(candidate, image)
    return h.serviceResult(env.MASHANG_DATA_CPCA_BRIEFING!, 'pending_review', {
      attempt, candidate_path: candidate, candidate_sha256: fingerprint, review_briefing_path: briefing,
      service_run_id: identity, dsh_child_run_id: env.DSH_CPCA_CHILD_RUN_ID,
      generation: { model_requests: 1, cost_usd: 0.04, usage: { totalTokenCount: 10 } },
    }, 'pending_review')
  })
  const rendered = await h.job.release(input.run_id, auth, signal)
  expect(rendered).toMatchObject({ status: 'pending_review', render_authorization: { max_requests: 1 },
    review: { candidate_sha256: fingerprint } })
  expect(rendered.steps.at(-1)).toMatchObject({ service_run_id: identity, input_run_id: input.steps.at(-1)?.run_id })
  expect(await h.job.release(input.run_id, auth, signal)).toEqual(rendered)
  await expect(h.job.release(input.run_id, { action: 'deliver', send }, signal)).rejects.toThrow('人工批准')
  const previewSend = vi.fn().mockResolvedValue({ messageId: 'om_candidate', chatId: 'oc_chat' })
  const candidateDelivery = { action: 'deliver', candidate: true, send: previewSend } as const
  const preview = await h.job.release(input.run_id, candidateDelivery, signal)
  expect(preview.candidate_delivery?.message_id).toBe('om_candidate')
  expect(preview.status).toBe('pending_review')
  expect(preview.approval).toBeUndefined()
  expect(await h.job.release(input.run_id, candidateDelivery, signal)).toEqual(preview)
  expect(previewSend).toHaveBeenCalledOnce()
  const approval = { action: 'review', decision: 'approve', note: '用户核对图片和 Canonical', reference: 'user approved image', sha256: fingerprint } as const
  h.command.mockImplementationOnce(async (_program, args, { env }) => {
    const execution = { acceptance_status: 'approved', image_sha256: fingerprint, review_method: 'manual',
      review_service_run_id: identity, review_dsh_child_run_id: env.DSH_CPCA_CHILD_RUN_ID }
    h.writeBriefing(rendered.review!.review_briefing_path, env.MASHANG_DATA_CPCA_BRIEFING!, execution)
    h.writeBriefing(h.json, env.MASHANG_DATA_CPCA_BRIEFING!, execution)
    writeFileSync(h.png, image)
    return jsonReceipt({ scope: { data_source: env.MASHANG_DATA_CPCA_BRIEFING }, result: { edition: date,
      attempt: arg(args, '--attempt'), outcome: 'approved', service_run_id: identity, dsh_child_run_id: env.DSH_CPCA_CHILD_RUN_ID } })
  })
  const reviewed = await h.job.release(input.run_id, approval, signal)
  expect(reviewed.status).toBe('success')
  const delivered = await h.job.release(input.run_id, { action: 'deliver', send }, signal)
  expect(delivered.delivery).toEqual({ chat_id: 'oc_chat', message_id: 'om_delivered', poster_sha256: fingerprint })
  const [, copy, id] = send.mock.calls[0]!
  expect(readFileSync(copy, 'utf8')).toBe(image)
  expect(send).toHaveBeenCalledWith(origin, copy, id)
  expect(await h.job.release(input.run_id, { action: 'deliver', send }, signal)).toEqual(delivered)
  expect(send).toHaveBeenCalledOnce()
  expect(h.command).toHaveBeenCalledTimes(4)
})

it('keeps an unconfirmed paid submission from triggering another model call', async () => {
  const h = fixture()
  const origin = { trigger_id: 'source-trigger', message_id: 'om_thread', chat_id: 'oc_chat' }
  const run = await h.job.run({ mode: 'dry-run', date: 'latest', redraw: 'preview' }, 'uncertain-render', 'feishu:ou_user', signal, origin)
  h.command.mockRejectedValueOnce(new Error('lost process response'))
  const auth = { action: 'render', reference: 'one authorized attempt', sha256: run.export!.sha256 } as const
  const failed = await h.job.release(run.run_id, auth, signal)
  expect(failed.status).toBe('submission_uncertain')
  expect(await h.job.release(run.run_id, auth, signal)).toEqual(failed)
  expect(h.command).toHaveBeenCalledTimes(3)
})

it('blocks wrong repository identity, linked checkouts and a concurrent parent request', async () => {
  const h = fixture()
  const job = new CpcaBriefing({ stateDir: h.stateDir, command: h.command,
    projects: () => managedProjects({ DSH_SUPERAGENT_DATA_ROOT: h.data, DSH_SUPERAGENT_DATA_REPOSITORY: 'wrong/repo' }, h.service) })
  expect((await job.run(params, 'wrong-origin', 'operator', signal)).status).toBe('project_unavailable')
  expect(h.command).not.toHaveBeenCalled()
  let finish!: () => void
  let arrived!: () => void
  const started = new Promise<void>(resolve => { arrived = resolve })
  h.command.mockImplementationOnce(async () => {
    arrived()
    await new Promise<void>(resolve => { finish = resolve })
    return h.validation
  })
  const running = h.job.run(params, 'first', 'operator', signal)
  await started
  expect((await h.job.status('first'))?.status).toBe('data_validating')
  expect((await h.job.run(params, 'second', 'operator', signal)).status).toBe('busy')
  finish()
  expect((await running).status).toBe('preflight_passed')
  rmSync(join(h.data, '.git'), { recursive: true })
  writeFileSync(join(h.data, '.git'), 'gitdir: elsewhere\n')
  expect((await h.job.run(params, 'linked', 'operator', signal)).status).toBe('project_unavailable')
})

it('dispatches explicit job commands without delivering them to an Agent, including in a working thread', async () => {
  const run = vi.spyOn(CpcaBriefing.prototype, 'run')
  run.mockImplementation(async (parsed, id, who) => ({
    job: 'cpca-weekly-briefing', run_id: id, requested_by: who, params: parsed, status: 'preflight_passed', started_at: 'now',
    steps: [], finished_at: 'now', preflight_table: preflightTable,
  }))
  const h = await startRuntime()
  try {
    const existing = await h.acceptedTicket(feishu('1', '分析普通工单'))
    h.deliveries.mockClear()
    const explicit = feishu('2', '@bot /job cpca-weekly-briefing mode=dry-run date=2026-11-22',
      { root_id: 'om_1', mentions: [{ id: 'ou_bot', key: '@bot' }] })
    const natural = feishu('3', '请生成全国乘用车市场零售简报', { chat_type: 'p2p' })
    const denied = feishu('4', '/job cpca-weekly-briefing', { sender_id: 'ou_other' })
    const paid = feishu('5', '/job cpca-weekly-briefing mode=render')
    const liveEvent = { message_id: 'om_6', chat_id: 'oc_team', chat_type: 'group', sender_id: 'ou_alice', sender_type: 'user',
      create_time: '1788912006000', mentions: [{ id: 'ou_bot', key: '@_user_1' }],
      content: `@LLM-chatbot /job cpca-weekly-briefing mode=refresh url=${articleUrl} redraw=preview` }
    const rendered = feishuTrigger(liveEvent, 'ou_bot', 'cli_bot', 'LLM-chatbot')!
    expect(rendered.meta.taskDirectiveText).toBe(liveEvent.content.slice('@LLM-chatbot '.length))
    expect(cpcaIntent(feishuTrigger({ ...liveEvent, mentions: [{ id: 'ou_other', name: 'LLM-chatbot' }] },
      'ou_bot', 'cli_bot', 'LLM-chatbot')!)).toBeUndefined()
    expect(cpcaIntent(feishuTrigger({ ...liveEvent, content: liveEvent.content.replace('@LLM-chatbot ', '@LLM-chatbot-extra ') },
      'ou_bot', 'cli_bot', 'LLM-chatbot')!)).toBeUndefined()
    const naturalInThread = feishu('7', '@bot 生成最新一期的乘用车市场周报',
      { root_id: 'om_1', mentions: [{ id: 'ou_bot', key: '@bot' }] })
    for (const trigger of [explicit, denied, paid, rendered, explicit, naturalInThread]) h.runtime.receive(trigger)
    await h.runtime.idle()
    expect(run.mock.calls.map(([params, id]) => [params, id])).toEqual([[params, explicit.id],
      [{ ...wechat, redraw: 'preview' }, rendered.id],
      [{ mode: 'dry-run', date: 'latest', redraw: 'preview' }, naturalInThread.id]])
    const receipt = h.runtime.store.receipts.get(key(CPCA_JOB, rendered.id))
    expect(receipt).toMatchObject({ status: 'sent', feishuReply: { msg_type: 'interactive' } })
    const elements = JSON.parse(receipt!.feishuReply!.content).body.elements
    expect(elements[1]).toMatchObject({ tag: 'table', rows: [{
      col_0: '当年累计 · 1月1日-11月22日', col_1: '1,596.2 / -20%', col_2: '957.0 / —',
    }] })
    expect(elements[0].content).toContain('请核对下方数据')
    expect(elements.at(-1).content).toContain(`运行编号 ${rendered.id}`)
    expect(h.candidates()).toEqual([])
    expect(h.relays(existing.sessionId)).toEqual([])
    expect(h.runtime.store.tickets.list()).toHaveLength(1)
    expect(standaloneText({ ...natural, meta: { attachment: true } })).toBe('请生成全国乘用车市场零售简报')
    expect(cpcaIntent({ ...natural, text: '> 请生成全国乘用车市场零售简报' })).toBeUndefined()
  } finally { await h.stop() }
})
