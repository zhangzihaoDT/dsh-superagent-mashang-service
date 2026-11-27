/** Controlled production business jobs for the Mashang service repository.
 *
 * A person on the Source allowlist is the authorization. Their explicit request starts a
 * registered job immediately; there is no second confirmation code. The worker never runs
 * `make` or a dataset updater itself, and a job marked `approval: 'required'` is refused
 * until a high-risk approval path exists.
 */
import { createHash, randomUUID } from 'node:crypto'
import { execFile, spawn } from 'node:child_process'
import { link, mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { Settings } from '../policy.ts'
import { allowedSender } from '../policy.ts'
import { liveTicket, type Ticket, type TicketInput, type Trigger } from '../core/index.ts'
import { requestText } from './cpca-intent.ts'
import { acceptRefreshReceipt, refreshMessage } from './refresh-receipt.ts'
import { businessRoot } from './managed-projects.ts'

export { businessRoot }

/** How a registered job may start: allowlisted users run `none` directly; `required` waits for a future approval path. */
export type BusinessJobApproval = 'none' | 'required'

interface BusinessJobSpec {
  serviceJob: string
  label: string
  target: string
  description: string
  refreshScope: RegExp
  approval: BusinessJobApproval
  datasets: readonly BusinessDatasetId[]
  contractVersion: 1 | 2
}

/** The only production jobs the agent may start. The service repository declares the matching `jobs` entry. */
const TP_MIX_MOBILE_TABLEAU_URL = 'https://mobile-tableau-hs.immotors.com'
const TP_MIX_DATASET_IDS = ['tp_mix_brand_monthly', 'tp_mix_geo_monthly', 'tp_mix_market_energy_monthly',
  'tp_mix_model_monthly', 'tp_mix_price_segment_monthly', 'tp_mix_product_segment_monthly'] as const
export const BUSINESS_DATASET_IDS = ['order_data', 'assign_data', 'config_attribute', 'lock_attribution', ...TP_MIX_DATASET_IDS] as const
export type BusinessDatasetId = typeof BUSINESS_DATASET_IDS[number]
export const BUSINESS_JOB_IDS = ['data-refresh-daily', 'data-refresh-config-attribute', 'data-refresh-lock-attribution',
  'update-tp-and-mix-ways-dataset', 'data-refresh-order-data'] as const
export type BusinessJobId = typeof BUSINESS_JOB_IDS[number]
export const BUSINESS_JOBS: Record<BusinessJobId, BusinessJobSpec> = {
  'data-refresh-order-data': {
    serviceJob: 'data_refresh_order_data',
    label: '刷新订单数据',
    target: 'data-refresh-order-data',
    description: 'Refreshes order_data only, including a standalone request to refresh order data without other datasets.',
    refreshScope: /^(?:订单(?:数据(?:集)?|表)|order_data)$/i,
    approval: 'none',
    datasets: ['order_data'],
    contractVersion: 2,
  },
  'update-tp-and-mix-ways-dataset': {
    serviceJob: 'update_tp_and_mix_ways_dataset',
    label: '刷新 TP&MIX-ways 乘用车上险数据',
    target: 'update-tp-and-mix-ways-dataset',
    description: 'Refreshes and verifies the six TP&MIX-ways monthly tables from Tableau.',
    refreshScope: /^TP\s*&\s*MIX[- ]ways\s*(?:乘用车)?上险数据$/i,
    approval: 'none',
    datasets: [...TP_MIX_DATASET_IDS],
    contractVersion: 1,
  },
  'data-refresh-daily': {
    serviceJob: 'data_refresh_daily',
    label: '刷新订单与下发线索（daily scope）',
    target: 'data-refresh-daily',
    description: 'Runs make data-refresh-daily, then make data-status in the production checkout.',
    refreshScope: /^(?:(?:每日)?订单(?:数据|表)?\s*[与和及、]\s*(?:下发)?线索(?:数据|表)?|daily scope)$/i,
    approval: 'none',
    datasets: ['order_data', 'assign_data'],
    contractVersion: 2,
  },
  'data-refresh-config-attribute': {
    serviceJob: 'data_refresh_config_attribute',
    label: '刷新并核验配置数据',
    target: 'data-refresh-config-attribute',
    description: 'Refreshes and verifies config_attribute only.',
    refreshScope: /^(?:配置数据|config_attribute)$/i,
    approval: 'none',
    datasets: ['config_attribute'],
    contractVersion: 1,
  },
  'data-refresh-lock-attribution': {
    serviceJob: 'data_refresh_lock_attribution',
    label: '刷新并核验锁单归因',
    target: 'data-refresh-lock-attribution',
    description: 'Refreshes and verifies lock_attribution only.',
    refreshScope: /^(?:锁单归因(?:数据)?|lock_attribution)$/i,
    approval: 'none',
    datasets: ['lock_attribution'],
    contractVersion: 2,
  },
}

const refreshVerb = /^(?:请\s*)?(?:先\s*)?(?:仅\s*|只\s*)?(?:更新|刷新|同步|update\s+|refresh\s+)(?:一下)?\s*/i

function directRefreshCommand(job: BusinessJobId, text: string): boolean {
  return new RegExp(`^(?:/job|run)\\s+${job}$`, 'i').test(text.trim())
}

/** A standalone write request must name the exact registered scope before it can reach the queue. */
export function refreshIntent(job: BusinessJobId, text: string): boolean {
  text = text.normalize('NFKC').trim().replace(/[。.!！]$/, '')
  if (directRefreshCommand(job, text) || text === BUSINESS_JOBS[job].label) return true
  if (!refreshVerb.test(text)) return false
  const scope = text.replace(refreshVerb, '')
    .replace(/[,，;；]?(?:完成后)?(?:请)?(?:告诉我|告知|返回|报告|给出)(?:最新)?(?:订单)?数据(?:截止|更新至)(?:到)?(?:什么时间|什么时候|时间)?[？?]?$/, '')
  const orderOnly = /[,，;；]?(?:只(?:更新|刷新)(?:订单(?:表|数据(?:集)?)|order_data)|(?:无需|不要|不)(?:更新|刷新)(?:其他(?:数据|表)|(?:下发)?线索(?:数据)?(?:[、及和与]配置(?:数据)?(?:[、及和与]归因(?:数据)?)?)?))$/i
  return BUSINESS_JOBS[job].refreshScope.test((job === 'data-refresh-order-data' ? scope.replace(orderOnly, '') : scope).trim())
}

function nativeWriteIntent(job: BusinessJobId, text: string): boolean {
  if (refreshIntent(job, text)) return true
  // Conflicting limitations need a complete, recognized standalone scope.
  if (/(?:不要|不必|无需|不用|不得|禁止|不|只|仅)\s*(?:再\s*)?(?:更新|刷新|同步)/.test(text)) return false
  const clauses = text.normalize('NFKC').split(/[,，;；。\n]|(?:然后|再|并)(?=(?:查|查询|看|统计|重算|计算|分析|更新|刷新))/)
  const refreshes = clauses.map(clause => clause.trim())
  if (!refreshVerb.test(refreshes[0] ?? '')) return false
  for (const clause of refreshes) {
    if (!refreshVerb.test(clause)) break
    if (refreshIntent(job, clause) || (job === 'data-refresh-config-attribute' &&
        /^(?:LS[689]|[CD]M[0-9]|L[67])(?:\s*NEO)?\s*配置(?:表|数据(?:集)?)?$/i.test(clause.replace(refreshVerb, '')))) return true
  }
  return false
}

/** Terminal service states; anything else means the service job has not settled. */
const TERMINAL = new Set(['success', 'no_new_data', 'failed', 'timeout', 'verification_failed', 'busy'])
const RUN_LIMIT_MS = 35 * 60_000
const POLL_MS = 1_000

export interface BusinessJobLast {
  id: string
  job: BusinessJobId
  status: string
  runId: string
  startedAt: string
  finishedAt?: string
  requestedBy: string
  serviceRecordPath?: string
  summary?: string
  error?: string
  serviceRoot?: string
  receipt?: BusinessJobRun
}
export interface RefreshSnapshotPlan {
  jobs: BusinessJobId[]
  datasets: BusinessDatasetId[]
  continue_snapshot?: string
}
interface AnalysisSnapshot {
  version: string
  triggerId: string
  directory: string
  runs: { job: BusinessJobId; runId: string }[]
  datasets: SnapshotDatasets
}
type SnapshotDatasets = Partial<Record<BusinessDatasetId, Record<string, unknown>>>
interface BusinessJobRecord {
  version: 1
  ticketId: string
  last?: BusinessJobLast
  analysisSnapshot?: AnalysisSnapshot
}
export type BusinessJobRun = Record<string, unknown> & { status?: string; summary?: string; error?: string; run_id?: string; record_path?: string }

export interface BusinessJobsOptions {
  stateDir: string
  root?: () => string
  readTrigger?: (id: string) => Trigger | undefined
  settings?: () => Settings
  now?: () => Date
  snapshot?: typeof snapshotDatasets
  observe?: typeof observeServiceJob
  /** Test seam: replaces the detached service-job launcher. */
  run?: (job: BusinessJobId, input: { root: string; runId: string; requestedBy: string; signal: AbortSignal }) => Promise<BusinessJobRun>
}

const exec = promisify(execFile)
const verified = (result: BusinessJobRun) => result.status === 'success' || result.status === 'no_new_data'

async function snapshotDatasets(root: string, destination: string, datasets: BusinessDatasetId[], runIds: string[], signal: AbortSignal): Promise<SnapshotDatasets> {
  const { stdout } = await exec(join(root, '.venv/bin/python'), [
    '-B', '-m', 'jobs.snapshot', '--destination', destination,
    ...datasets.flatMap(dataset => ['--dataset', dataset]),
    ...runIds.flatMap(runId => ['--run-id', runId]),
  ], { cwd: root, signal, timeout: 120_000, maxBuffer: 1024 * 1024 })
  return JSON.parse(stdout) as SnapshotDatasets
}

const hash = (value: string): string => createHash('sha256').update(value).digest('hex')
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const terminal = (status: string | undefined): boolean => !!status && TERMINAL.has(status)
const pathSafe = (id: string): string => hash(id).slice(0, 24)

/** Reads a JSON file, treating a missing file as `undefined`. */
export async function readJson<T>(path: string): Promise<T | undefined> {
  try { return JSON.parse(await readFile(path, 'utf8')) as T } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

/** Writes a JSON file atomically so a worker or a restarted host never reads half a record. */
export async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(join(path, '..'), { recursive: true, mode: 0o700 })
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`
  const handle = await open(temporary, 'wx', 0o600)
  try {
    await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`, 'utf8')
    await handle.sync()
  } finally { await handle.close() }
  await rename(temporary, path)
}

async function tail(path: string, limit = 6000): Promise<string> {
  try {
    const info = await stat(path)
    const handle = await open(path, 'r')
    try {
      const length = Math.min(limit, info.size)
      const buffer = Buffer.alloc(length)
      await handle.read(buffer, 0, length, Math.max(0, info.size - length))
      return buffer.toString('utf8')
    } finally { await handle.close() }
  } catch { return '' }
}

async function cliReceipt(path: string): Promise<BusinessJobRun | undefined> {
  const text = await tail(path, 8 * 1024 * 1024)
  const start = text.search(/^\{/m)
  try { return start < 0 ? undefined : (JSON.parse(text.slice(start)) as { summary_json?: BusinessJobRun }).summary_json }
  catch { return undefined }
}

async function serviceRecordCommand(action: 'status' | 'recover', spec: BusinessJobSpec, root: string, runId: string, signal: AbortSignal): Promise<BusinessJobRun | undefined> {
  const { stdout } = await exec(join(root, '.venv/bin/python'), [
    '-B', '-m', 'jobs.production', action, spec.target, '--repo-root', root, '--run-id', runId,
  ], { cwd: root, signal, timeout: 10_000, maxBuffer: 2 * 1024 * 1024 }).catch(error => ({ stdout: String(error.stdout ?? '') }))
  try {
    const record = JSON.parse(stdout) as BusinessJobRun
    return record.run_id === runId && record.job === spec.target ? record : undefined
  } catch { return undefined }
}

async function observeServiceJob(job: BusinessJobId, root: string, runId: string, signal: AbortSignal): Promise<BusinessJobRun | undefined> {
  const spec = BUSINESS_JOBS[job]
  const record = await serviceRecordCommand('status', spec, root, runId, signal)
  if (record?.status !== 'running') return record
  return await serviceRecordCommand('recover', spec, root, runId, signal) ?? record
}

/**
 * Starts the service job detached, then polls the service-side record it names by `run_id`.
 * A host restart or an aborted tool call does not kill the business job; `status` can recover it.
 */
export async function launchServiceJob(job: BusinessJobId, input: { root: string; runId: string; requestedBy: string; signal: AbortSignal }, stateDir: string): Promise<BusinessJobRun> {
  input.signal.throwIfAborted()
  const spec = BUSINESS_JOBS[job]
  const python = join(input.root, '.venv/bin/python')
  const logDirectory = join(stateDir, 'business-jobs')
  await mkdir(logDirectory, { recursive: true, mode: 0o700 })
  const logPath = join(logDirectory, `${input.runId}.log`)
  const handle = await open(logPath, 'a', 0o600)
  try {
    input.signal.throwIfAborted()
    const child = spawn(python, ['-m', 'jobs.cli', '--job', spec.serviceJob, '--format', 'json'], {
      cwd: input.root,
      detached: true,
      stdio: ['ignore', handle.fd, handle.fd],
      env: {
        ...process.env,
        MASHANG_JOB_RUN_ID: input.runId,
        MASHANG_JOB_REQUESTED_BY: input.requestedBy,
        // The fixed Service target reads TABLEAU_SERVER_URL. Use the mobile address for this job only.
        ...(job === 'update-tp-and-mix-ways-dataset' && {
          TABLEAU_SERVER_URL: process.env.TABLEAU_SERVER_URL_MOBILE?.trim() || TP_MIX_MOBILE_TABLEAU_URL,
        }),
      },
    })
    let spawnError: Error | undefined
    child.on('error', error => { spawnError = error })
    child.unref()
    const recordPath = join(input.root, 'logs/production-jobs/records', `${input.runId}.json`)
    const deadline = Date.now() + RUN_LIMIT_MS
    for (;;) {
      const record = await readJson<BusinessJobRun>(recordPath)
      if (record && terminal(record.status)) return { ...record, record_path: recordPath }
      if (spawnError) return { status: 'failed', run_id: input.runId, error: `无法启动服务 Job：${spawnError.message}`, log: await tail(logPath) }
      if (input.signal.aborted) return { status: 'running', run_id: input.runId, record_path: recordPath, error: '工具调用已取消；生产任务继续运行，可用 status 恢复' }
      if (Date.now() >= deadline) return { status: 'running', run_id: input.runId, record_path: recordPath, error: `等待生产任务超过 ${RUN_LIMIT_MS / 60_000} 分钟` }
      if (child.exitCode !== null || child.signalCode !== null) {
        if (record) return { ...record, record_path: recordPath }
        const inner = await cliReceipt(logPath)
        if (inner?.run_id === input.runId && inner.job === spec.target && terminal(inner.status)) return inner
        return { status: 'running', run_id: input.runId, record_path: recordPath,
          error: `Service CLI 已退出，尚无可核验的同编号业务回执` }
      }
      await sleep(POLL_MS)
    }
  } finally { await handle.close() }
}

/**
 * Authorization and execution state for registered production jobs.
 * An explicit Ticket from a human on the Source allowlist runs a registered `approval: 'none'`
 * job immediately; no pending state or confirmation code is stored.
 */
export class BusinessJobs {
  private readonly now: () => Date
  private readonly root: () => string
  private readonly readTrigger: (id: string) => Trigger | undefined
  private readonly settings: () => Settings
  private readonly run: NonNullable<BusinessJobsOptions['run']>
  private readonly queues = new Map<string, Promise<unknown>>()

  constructor(private readonly options: BusinessJobsOptions) {
    this.now = options.now ?? (() => new Date())
    this.root = options.root ?? (() => businessRoot())
    this.readTrigger = options.readTrigger ?? (() => undefined)
    this.settings = options.settings ?? (() => { throw new Error('Business job settings are unavailable') })
    this.run = options.run ?? ((job, input) => launchServiceJob(job, input, options.stateDir))
  }

  private path(ticketId: string): string { return join(this.options.stateDir, 'business-jobs', `${pathSafe(ticketId)}.json`) }

  /** Serializes mutations for one ticket so two tool calls cannot start the same ticket's job twice. */
  private async exclusive<T>(ticketId: string, run: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(ticketId) ?? Promise.resolve()
    const current = previous.then(run, run)
    const tail = current.then(() => undefined, () => undefined)
    this.queues.set(ticketId, tail)
    try { return await current } finally { if (this.queues.get(ticketId) === tail) this.queues.delete(ticketId) }
  }

  private async record(ticketId: string): Promise<BusinessJobRecord> {
    return await readJson<BusinessJobRecord>(this.path(ticketId)) ?? { version: 1, ticketId }
  }

  /** Resolves the human request this run answers: the named trigger, else the newest human trigger on the ticket. */
  private requester(ticket: Ticket, triggerId?: string): Trigger {
    const human = ticket.inputs.filter((item): item is Extract<TicketInput, { kind: 'trigger' }> =>
      item.kind === 'trigger' && !!item.human && !item.context)
    if (triggerId) {
      const inputs = ticket.inputs.filter(item => item.kind === 'trigger' && item.triggerId === triggerId)
      const isOriginOnly = triggerId === ticket.origin.triggerId && inputs.length === 0
      const trigger = isOriginOnly || human.some(item => item.triggerId === triggerId) ? this.readTrigger(triggerId) : undefined
      if (!trigger?.human) throw new Error('这条请求不属于该工单，或不是人类消息，拒绝生产写入。')
      return trigger
    }
    const input = [...human].sort((left, right) => right.at.localeCompare(left.at))[0]
    return this.requester(ticket, input?.triggerId ?? ticket.origin.triggerId)
  }

  private authorize(ticket: Ticket, jobs: BusinessJobId[], triggerId?: string): Trigger {
    if (!liveTicket(ticket)) throw new Error('工单已结束，不能执行生产任务。')
    if (ticket.mandate.strength !== 'explicit') throw new Error('只有被明确授权的工单可以执行生产任务；推断任务不允许。')
    const requester = this.requester(ticket, triggerId)
    this.authorizeJobs(requester, jobs)
    if (requester.meta.forwarded || requester.meta.attachment || jobs.some(job => !nativeWriteIntent(job, requestText(requester)))) {
      throw new Error('原请求未明确授权所选刷新范围。')
    }
    return requester
  }

  private authorizeJobs(requester: Trigger, jobs: BusinessJobId[]): void {
    for (const job of jobs) {
      if (!Object.hasOwn(BUSINESS_JOBS, job)) throw new Error(`未登记的生产 Job：${job}`)
      if (BUSINESS_JOBS[job].approval !== 'none') throw new Error(`Job ${job} 属于高风险操作，需要审批；当前未启用审批执行，已拒绝。`)
    }
    if (!requester.human || requester.actor.source !== requester.source || !allowedSender(this.settings(), requester.actor)) {
      throw new Error('请求人不在当前 Source 的用户白名单中，拒绝生产写入。')
    }
  }

  /** Runs an authorized refresh plan and binds a single new version after all steps verify. */
  async refreshSnapshot(ticket: Ticket, plan: RefreshSnapshotPlan, triggerId: string | undefined, signal: AbortSignal): Promise<Record<string, unknown>> {
    return await this.exclusive(ticket.id, async () => {
      const { jobs, datasets, continue_snapshot: previousVersion } = plan
      const requester = this.authorize(ticket, jobs, triggerId)
      if (!jobs.length || new Set(jobs).size !== jobs.length || !datasets.length
        || new Set(datasets).size !== datasets.length || datasets.some(key => !BUSINESS_DATASET_IDS.includes(key))
        || jobs.some(job => !BUSINESS_JOBS[job].datasets.some(key => datasets.includes(key)))) {
        throw new Error('刷新计划须包含不重复的已登记 Job 和查询数据集，每个 Job 须覆盖至少一个查询数据集。')
      }
      const record = await this.record(ticket.id)
      const previous = record.analysisSnapshot
      if (previousVersion && (previous?.version !== previousVersion || previous.triggerId !== requester.id)) {
        throw new Error('只能继续同一请求当前绑定的快照。')
      }
      const runs = previousVersion && previous ? [...previous.runs] : []
      const results = []
      const root = this.root()
      const refreshStart = performance.now()
      for (const job of jobs) {
        signal.throwIfAborted()
        const run = await this.runJob(record, job, root, requester, signal)
        results.push({ job, run_id: run.runId, ...compactRun(run.result) })
        if (!verified(run.result)) return { status: run.result.status, failed_job: job, refreshes: results,
          timing_ms: { refresh_and_verify: Math.round(performance.now() - refreshStart) } }
        runs.push({ job, runId: run.runId })
      }
      signal.throwIfAborted()
      const snapshotStart = performance.now()
      const timing = () => ({
        refresh_and_verify: Math.round(snapshotStart - refreshStart),
        snapshot_and_bind: Math.round(performance.now() - snapshotStart),
      })
      const version = randomUUID()
      const directory = join(this.options.stateDir, 'business-jobs', 'snapshots', pathSafe(ticket.id), version)
      await mkdir(directory, { recursive: true, mode: 0o700 })
      try {
        const inputs = await (this.options.snapshot ?? snapshotDatasets)(root, directory, datasets, runs.map(run => run.runId), signal)
        if (Object.keys(inputs).length !== datasets.length || datasets.some(key => !Object.hasOwn(inputs, key))) {
          throw new Error('快照数据集与查询计划不一致')
        }
        signal.throwIfAborted()
        const snapshot = { version, directory, triggerId: requester.id, runs, datasets: inputs }
        const snapshotPath = join(directory, 'snapshot.json')
        await writeJson(snapshotPath, snapshot)
        signal.throwIfAborted()
        record.analysisSnapshot = snapshot
        await writeJson(this.path(ticket.id), record)
        return { status: 'success', snapshot, snapshot_path: snapshotPath, refreshes: results, timing_ms: timing() }
      } catch (error) {
        await rm(directory, { recursive: true, force: true }).catch(() => {})
        return { status: 'snapshot_failed', error: error instanceof Error ? error.message : String(error), refreshes: results, timing_ms: timing() }
      }
    })
  }

  /** Verifies identity, Source allowlist and the job allowlist, then runs the registered service job immediately. */
  async execute(ticket: Ticket, job: BusinessJobId, triggerId: string | undefined, signal: AbortSignal): Promise<Record<string, unknown>> {
    return await this.exclusive(ticket.id, async () => {
      const requester = this.authorize(ticket, [job], triggerId)
      signal.throwIfAborted()
      const root = this.root()
      const record = await this.record(ticket.id)
      const run = await this.runJob(record, job, root, requester, signal)
      return { job, run_id: run.runId, status: run.result.status, result: compactRun(run.result) }
    })
  }

  /** Launch once on behalf of a Fast Path trigger. An interrupted run can be observed without resubmitting production writes. */
  async executeTrigger(trigger: Trigger, job: BusinessJobId, signal: AbortSignal): Promise<{ runId: string; status: string; message?: string }> {
    const requestId = `fast-path:${trigger.id}`
    return await this.exclusive(requestId, async () => {
      this.authorizeJobs(trigger, [job])
      if (!trigger.addressed || trigger.meta.forwarded || trigger.meta.attachment || !refreshIntent(job, requestText(trigger))) {
        throw new Error('生产 Job 需要明确授权对应写入范围。')
      }
      signal.throwIfAborted()
      const record = await this.record(requestId)
      if (record.last && record.last.job !== job) throw new Error('同一请求不能切换生产 Job。')
      const run = await this.runJob(record, job, this.root(), trigger, signal)
      const status = typeof run.result.outcome === 'string' ? run.result.outcome : run.result.status ?? 'failed'
      return { runId: run.runId, status, message: refreshMessage(BUSINESS_JOBS[job], run.result) }
    })
  }

  private runPath(runId: string): string { return join(this.options.stateDir, 'business-jobs', 'runs', `${runId}.json`) }

  private async runJob(record: BusinessJobRecord, job: BusinessJobId, root: string, requester: Trigger, signal: AbortSignal):
    Promise<{ runId: string; result: BusinessJobRun }> {
    const runId = `dsh-${hash(`${requester.id}:${job}`).slice(0, 40)}`
    return await this.exclusive(runId, async () => {
      const spec = BUSINESS_JOBS[job]
      const path = this.runPath(runId)
      let last = await readJson<BusinessJobLast>(path)
      // Fast Path records from v0.2.0 retain their original run ID after an upgrade.
      if (!last && record.last?.job === job && (record.ticketId.startsWith('fast-path:') ||
          record.last.requestedBy.startsWith(`trigger/${requester.id}@`))) last = record.last
      if (last) {
        record.last = last
        record.last = (await this.recover(record, signal)) ?? last
        await writeJson(this.path(record.ticketId), record)
        return { runId: last.runId, result: record.last.receipt ?? { status: record.last.status, summary: record.last.summary } }
      }
      signal.throwIfAborted()
      const requestedBy = triggerLabel(requester).slice(0, 200)
      const claimed: BusinessJobLast = {
        id: runId, job, status: 'running', runId, startedAt: this.now().toISOString(), requestedBy, serviceRoot: root,
        serviceRecordPath: join(root, 'logs/production-jobs/records', `${runId}.json`),
      }
      const candidate = `${path}.${randomUUID()}.claim`
      await writeJson(candidate, claimed)
      try { await link(candidate, path) } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        return { runId, result: { status: 'running' } }
      } finally { await rm(candidate, { force: true }) }
      record.last = claimed
      await writeJson(this.path(record.ticketId), record)
      const result = await this.run(job, { root, runId, requestedBy, signal }).catch((): BusinessJobRun => ({ status: 'running' }))
      record.last = this.settled(claimed, acceptRefreshReceipt(result, spec, runId))
      await writeJson(path, record.last)
      await writeJson(this.path(record.ticketId), record)
      return { runId, result: record.last.receipt! }
    })
  }

  private settled(last: BusinessJobLast, receipt: BusinessJobRun): BusinessJobLast {
    const status = receipt.status ?? 'failed'
    return {
      ...last, status, receipt: compactRun(receipt), finishedAt: status === 'running' ? undefined
        : typeof receipt.finished_at === 'string' ? receipt.finished_at : this.now().toISOString(),
      summary: receipt.summary, error: receipt.error,
    }
  }

  /** Returns the latest run, recovering a settled service record after a host restart. */
  async status(ticketId: string): Promise<Record<string, unknown>> {
    return await this.exclusive(ticketId, async () => {
      const record = await this.record(ticketId)
      const last = await this.recover(record)
      return { last: last ?? null, job: last?.job ?? null,
        ...(record.analysisSnapshot && { analysis_snapshot: record.analysisSnapshot }) }
    })
  }

  private async recover(record: BusinessJobRecord, signal = AbortSignal.timeout(25_000)): Promise<BusinessJobLast | undefined> {
    const last = record.last
    if (!last || (last.status !== 'running' && last.status !== 'interrupted' && !(last.status === 'timeout' && !last.receipt))) return last
    const spec = BUSINESS_JOBS[last.job]
    let service = last.serviceRecordPath ? await readJson<BusinessJobRun>(last.serviceRecordPath) : undefined
    const recordedRoot = last.serviceRoot ?? last.serviceRecordPath?.split('/logs/production-jobs/records/')[0]
    if (!terminal(service?.status) && recordedRoot) {
      service = await (this.options.observe ?? observeServiceJob)(last.job, recordedRoot, last.runId, signal)
    }
    signal.throwIfAborted()
    const expired = this.now().getTime() - Date.parse(last.startedAt) >= RUN_LIMIT_MS
    if (terminal(service?.status)) record.last = this.settled(last, acceptRefreshReceipt(service!, spec, last.runId))
    else if (expired) record.last = this.settled(last, { status: 'interrupted', error: '等待结束后未取得已完成的同编号业务回执' })
    else return last
    if (last.serviceRoot) await writeJson(this.runPath(last.runId), record.last)
    await writeJson(this.path(record.ticketId), record)
    return record.last
  }
}

const triggerLabel = (trigger: Pick<Trigger, 'id' | 'actor'>): string => `trigger/${trigger.id}@${trigger.actor.source}:${trigger.actor.id}`

/** The part of a service record a worker and its report need; the full record stays in the service log directory. */
function compactRun(result: BusinessJobRun): Record<string, unknown> {
  const keys = ['version', 'contract_version', 'job', 'status', 'outcome', 'summary', 'error', 'run_id',
    'latest_data_time', 'latest_data_time_by_dataset', 'changed_datasets', 'new_data', 'warnings', 'commands',
    'duration_s', 'log_path', 'record_path', 'before', 'after', 'dataset_results', 'finished_at', 'recovered', 'git']
  return Object.fromEntries(keys.filter(key => key in result).map(key => [key, result[key]]))
}
