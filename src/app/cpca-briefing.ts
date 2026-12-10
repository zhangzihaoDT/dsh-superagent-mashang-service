import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { lock } from 'proper-lockfile'
import { key } from '../core/ids.ts'
import type { StructuredResultTable } from '../core/index.ts'
import { readJson, writeJson } from './business-jobs.ts'
import { assertDataReceipt, dataReceipt, digest, readArticle, readManagedFile as fileWithin, resolveReceipt,
  verifyArticle, type Article, type DataReceipt, type ResolveReceipt } from './cpca-capabilities.ts'
import { CpcaParamsSchema, type CpcaParams } from './cpca-intent.ts'
import { CPCA_EXPORT, CPCA_INGEST, CPCA_JOB, CPCA_POSTER, CPCA_REFRESH, CPCA_STANDARD, KNBASE_RESOLVE, managedProjects,
  projectEnvironment, verifyCapability, verifyProject, type ManagedProjects } from './managed-projects.ts'

const contract = 'mashang-data.cpca.briefing'
const sha256 = /^[a-f0-9]{64}$/
const runKey = /^[a-f0-9]{32}$/
const model = 'opencode/gemini-nano-banana-2.1'
const formalDirectory = (root: string, edition: string) => join(root, 'workspace/outputs/charts/cpca_market_retail_poster', edition)
const reviewDirectory = (root: string, edition: string) => join(root, 'logs/production-jobs', CPCA_POSTER, edition)

interface ExportVersion {
  contract: string
  schema_version: string
  generated_at: string
  source: { data_through: string; standard_dataset_sha256: string }
}
interface ExportDocument extends ExportVersion {
  latest_edition: string
  editions: { edition: string }[]
}
interface ExportReceipt extends ExportVersion {
  edition: string
  latest_edition: string
  path: string
  snapshot_path: string
  sha256: string
  edition_sha256: string
}
interface Step {
  run_id?: string
  parent_run_id?: string
  project: keyof ManagedProjects
  capability: string
  status: string
  started_at: string
  duration_ms?: number
  exit_code?: number | null
  path?: string
  timeout_ms?: number
  error?: string
  receipt?: ResolveReceipt | DataReceipt | ServiceResult | ServiceSummary | DeliveryReceipt
  input_run_id?: string
  service_run_id?: string
}
interface FeishuOrigin {
  trigger_id: string
  chat_id: string
  message_id: string
  direct?: boolean
  threaded?: boolean
}
interface DeliveryReceipt { message_id: string; chat_id: string; poster_sha256: string }
interface GenerationReceipt { model_requests?: number | null; cost_usd?: number | null; usage?: unknown; response_id?: string }
interface ServiceSummary {
  scope?: { data_source?: string }
  artifacts?: { json?: string; png?: string }
  result?: Partial<Review> & { edition?: string; outcome?: string; existing_approved?: boolean; summary?: string;
    service_run_id?: string; dsh_child_run_id?: string; generation?: GenerationReceipt }
}
interface Review {
  attempt: string
  candidate_path: string
  candidate_sha256: string
  review_briefing_path: string
}
interface CpcaRun extends Record<string, unknown> {
  job: typeof CPCA_JOB
  run_id: string
  requested_by: string
  params: CpcaParams
  status: string
  started_at: string
  finished_at?: string
  steps: Step[]
  isolation_root?: string
  feishu_origin?: FeishuOrigin
  render_authorization?: { reference: string; export_sha256: string; edition: string; model: string; max_requests: 1;
    redraw_id: string; recorded_at: string }
  approval?: { decision: 'approve' | 'reject'; reference: string; note: string; candidate_sha256: string; recorded_at: string }
  delivery?: DeliveryReceipt
  candidate_delivery?: DeliveryReceipt
  preflight_table?: Omit<StructuredResultTable, 'introduction'>
  prepared_briefing?: { path: string; sha256: string }
  rendering_layout?: { path: string; sha256: string }
  article?: Article
  export?: ExportReceipt
  service_root?: string
  service_outcome?: string
  review?: Review
  artifacts?: { 'briefing.json': string; 'poster.png': string }
  error?: string
}
interface ServiceResult {
  job_id?: string
  status?: string
  returncode?: number
  error?: string
  summary_json?: ServiceSummary
}
interface Briefing {
  business?: { edition?: string }
  layout?: {
    sections?: { label: string; period_text: string; metrics: Partial<Record<
      'passenger_retail' | 'nev_retail', { value_text?: string | null; yoy_text?: string | null }
    >> }[]
    footer?: string[]
  }
  export?: ExportVersion & { path: string }
  execution?: { acceptance_status?: string; review_method?: string; review_note?: string; image_sha256?: string;
    review_service_run_id?: string; review_dsh_child_run_id?: string;
    requested_model?: string; prompt_version?: string; reference_version?: string }
}

function preflightTable(layout: Briefing['layout']): CpcaRun['preflight_table'] {
  if (!layout?.sections?.length) return
  return {
    columns: ['统计区间', '乘用车零售（万辆 / 同比）', '新能源零售（万辆 / 同比）'],
    rows: layout.sections.map(row => [
      `${row.label} · ${row.period_text}`,
      ...(['passenger_retail', 'nev_retail'] as const).map(key => {
        const metric = row.metrics[key]
        return metric ? `${metric.value_text ?? '—'} / ${metric.yoy_text ?? '—'}` : '—'
      }),
    ]),
    notes: layout.footer ?? [],
  }
}

type Release = { action: 'render'; reference: string; sha256: string }
  | { action: 'review'; decision: 'approve' | 'reject'; reference: string; note: string; sha256: string }
  | { action: 'deliver'; candidate?: boolean; send: (origin: FeishuOrigin, path: string, id: string) => Promise<{ messageId: string; chatId: string }> }

type Command = (command: string, args: string[], options: {
  cwd: string; env: NodeJS.ProcessEnv; signal: AbortSignal; timeout: number
}) => Promise<{ stdout: string; exitCode: number }>

/** Carries a classified failure into the parent and its step audit record. */
class StepFailure extends Error {
  constructor(readonly status: string, message: string, readonly exitCode?: number | null) { super(message) }
}

const runCommand: Command = (command, args, { cwd, env, signal, timeout }) => new Promise((resolve, reject) => {
  const child = spawn(command, args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'ignore'] })
  let failure: Error | undefined
  let size = 0
  const chunks: Buffer[] = []
  const stop = (error: Error) => {
    failure ??= error
    if (child.pid) {
      try { process.kill(-child.pid, 'SIGKILL') } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') failure = error as Error
      }
    }
  }
  const abort = () => stop(new StepFailure('timeout', '子进程超时或已取消', null))
  const timer = setTimeout(abort, timeout)
  signal.addEventListener('abort', abort, { once: true })
  if (signal.aborted) abort()
  child.stdout.on('data', (chunk: Buffer) => {
    size += chunk.length
    if (size <= 1024 * 1024) chunks.push(chunk)
    else stop(new Error('子进程回执超过 1 MiB'))
  })
  child.on('error', error => { failure ??= error })
  child.on('close', exitCode => {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
    if (failure || exitCode === null) reject(failure ?? new Error('子进程被信号终止'))
    else try { resolve({ stdout: new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)), exitCode }) }
    catch (error) { reject(error) }
  })
})

function editionHash(edition: object): string {
  // JSON key order is immaterial when verifying the downstream copy of the edition.
  const normalize = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(normalize)
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, item]) => [key, normalize(item)]))
    return value
  }
  return digest(Buffer.from(JSON.stringify(normalize(edition))))
}

function assertBriefing(briefing: Briefing | undefined, receipt: ExportReceipt, path?: string) {
  if (!briefing?.business || !briefing.export || briefing.business.edition !== receipt.edition ||
    editionHash(briefing.business) !== receipt.edition_sha256 ||
    briefing.export.contract !== receipt.contract || briefing.export.schema_version !== receipt.schema_version ||
    briefing.export.generated_at !== receipt.generated_at || !isDeepStrictEqual(briefing.export.source, receipt.source) ||
    (path && briefing.export.path !== path)) {
    throw new StepFailure('data_validation_failed', 'Service 简报与校验过的出口版本或期次不一致')
  }
  if (briefing.execution?.requested_model !== model || briefing.execution.prompt_version !== 'V1.1' ||
    briefing.execution.reference_version !== '2026-10-31') {
    throw new StepFailure('validation_failed', 'Service 简报缺少已登记的绘图基线')
  }
  return briefing.execution
}

/** Runs the single cross-project job. The only shipped Service submission is explicitly dry-run. */
export class CpcaBriefing {
  private readonly projects: () => ManagedProjects
  private readonly command: Command
  constructor(private readonly options: {
    stateDir: string
    projects?: () => ManagedProjects
    command?: Command
    isolationRoot?: string
  }) {
    this.projects = options.projects ?? managedProjects
    this.command = options.command ?? runCommand
  }

  private path(runId: string) { return join(this.options.stateDir, 'business-jobs', CPCA_JOB, `${runId}.json`) }

  async status(requestId: string): Promise<CpcaRun | undefined> {
    return await readJson<CpcaRun>(this.path(key(CPCA_JOB, requestId)))
  }

  async statusRun(runId: string): Promise<CpcaRun | undefined> {
    if (!runKey.test(runId)) throw new Error('父任务编号无效')
    return await readJson<CpcaRun>(this.path(runId))
  }

  /** Advance a Feishu-origin production run under the host operator's explicit approval. */
  async release(runId: string, release: Release, signal: AbortSignal): Promise<CpcaRun> {
    const path = this.path(runId)
    if (!runKey.test(runId)) throw new Error('父任务编号无效')
    const unlock = await lock(dirname(path))
    try {
      const record = await this.statusRun(runId)
      if (!record?.finished_at || record.isolation_root || !record.feishu_origin || !record.export || !record.service_root) {
        throw new Error('需要已预检、来自飞书的正式父任务')
      }
      const candidate = release.action === 'deliver' && release.candidate
      const capability = candidate ? 'feishu_candidate' : { render: 'poster_render', review: 'manual_review', deliver: 'feishu_delivery' }[release.action]
      const prior = record.steps.findLast(step => step.capability === capability)
      if (release.action === 'render' && prior) {
        if (prior.status === 'running') {
          prior.status = record.status = 'submission_uncertain'
          await writeJson(path, record)
        }
        return record
      }
      if (release.action === 'review' && record.approval && record.status !== 'pending_review') return record
      if (release.action === 'deliver' && (candidate ? record.candidate_delivery : record.delivery)) return record
      if (release.action === 'deliver' && prior) throw new Error('已有飞书提交记录，须核对原消息线程及回执')

      const projects = this.projects()
      const service = projects['mashang-service']
      const root = await verifyProject(service, signal)
      if (root !== record.service_root) throw new Error('Service 生产目录与预检不一致')
      const receipt = record.export
      const snapshot = receipt.snapshot_path
      const artifactRoot = join(await realpath(dirname(path)), 'artifacts')
      if (digest(await fileWithin(snapshot, artifactRoot)) !== receipt.sha256) throw new Error('已校验的 Canonical 快照发生变化')
      const started = new Date().toISOString()
      if (release.action === 'render') {
        if (!['preflight_passed', 'success'].includes(record.status) || record.params.redraw !== 'preview' ||
          release.sha256 !== receipt.sha256 || !release.reference.trim()) throw new Error('付费重绘须绑定已预检的出口和单次授权')
        const data = projects['mashang-data']
        if (!data.repository) throw new Error('付费重绘前须固定 Data 的可信 Git origin')
        const dataRoot = await verifyProject(data, signal)
        if (receipt.path !== join(dataRoot, CPCA_EXPORT) || digest(await fileWithin(receipt.path, dataRoot)) !== receipt.sha256 ||
          digest(await fileWithin(join(dataRoot, CPCA_STANDARD), dataRoot)) !== receipt.source.standard_dataset_sha256 ||
          receipt.edition !== receipt.latest_edition) throw new Error('当前正式 Canonical 基线已变化，须重新预检和授权')
        const prepared = record.prepared_briefing
        if (!prepared || prepared.path !== join(dirname(snapshot), 'prepared-briefing.json') ||
          digest(await fileWithin(prepared.path, artifactRoot)) !== prepared.sha256) {
          throw new Error('绘图前须重新预检并锁定简报数据')
        }
        record.render_authorization = { reference: release.reference, export_sha256: receipt.sha256, edition: receipt.edition,
          model, max_requests: 1, redraw_id: key(runId, 'explicit-paid-redraw'), recorded_at: started }
      } else if (release.action === 'review') {
        if (record.status !== 'pending_review' || !record.render_authorization || record.review?.candidate_sha256 !== release.sha256 ||
          !release.note.trim() || !release.reference.trim()) throw new Error('审批须绑定待验收图片的 SHA-256 和人工决定')
        record.approval = { decision: release.decision, reference: release.reference, note: release.note,
          candidate_sha256: release.sha256, recorded_at: started }
      } else if (candidate ? record.status !== 'pending_review' || !record.review ||
        !record.render_authorization?.reference.startsWith('feishu:') : record.status !== 'success' || record.approval?.decision !== 'approve' ||
        !record.steps.some(step => step.capability === 'manual_review' && step.status === 'success')) {
        throw new Error('飞书交付须有本任务的人工批准回执')
      }

      const upstream = candidate ? 'poster_render' : { render: CPCA_POSTER, review: 'poster_render', deliver: 'manual_review' }[release.action]
      const entry: Step = { run_id: key(runId, capability), parent_run_id: runId, capability, project: service.id,
        input_run_id: record.steps.findLast(step => step.capability === upstream)?.run_id, status: 'running', started_at: started }
      if (release.action === 'render') entry.path = join(reviewDirectory(root, receipt.edition), record.render_authorization!.redraw_id)
      record.steps.push(entry)
      await writeJson(path, record)
      const start = performance.now()
      try {
        signal.throwIfAborted()
        const env = { ...projectEnvironment(), MASHANG_DATA_CPCA_BRIEFING: snapshot, DSH_CPCA_CHILD_RUN_ID: entry.run_id }
        const python = join(root, service.runtime)
        if (release.action === 'render') {
          await verifyCapability(root, 'jobs/cli.py')
          const redraw = record.render_authorization!.redraw_id
          const prepared = record.prepared_briefing!
          const briefing = JSON.parse((await fileWithin(prepared.path, artifactRoot)).toString()) as Briefing
          if (!briefing.layout) throw new StepFailure('validation_failed', '锁定的预检简报缺少排版')
          entry.timeout_ms = 260_000
          const child = await this.command(python, ['-B', '-m', 'jobs.cli', '--job', CPCA_POSTER,
            '--job-param', 'mode=render', '--job-param', `date=${receipt.edition}`, '--job-param', `redraw=${redraw}`, '--format', 'json'],
          { cwd: root, env: { ...env, DSH_CPCA_PREPARED_BRIEFING: prepared.path,
            DSH_CPCA_PREPARED_SHA256: prepared.sha256 }, signal, timeout: entry.timeout_ms })
          entry.exit_code = child.exitCode
          const output = entry.receipt = JSON.parse(child.stdout) as ServiceResult
          this.correlateService(entry, output.summary_json, true)
          const result = output.summary_json?.result
          record.service_outcome = result?.outcome
          if (output.status === 'pending_review' && (result?.attempt !== redraw || result.generation?.model_requests !== 1)) {
            throw new StepFailure('validation_failed', 'Service 回执的重绘编号或生成请求计数不一致')
          }
          const status = await this.consume(record, output, snapshot, child.exitCode)
          if (status !== 'pending_review') throw new StepFailure('poster_failed', '显式重绘需要返回本次待审核产物')
          if (record.rendering_layout?.sha256 !== editionHash(briefing.layout)) {
            throw new StepFailure('validation_failed', '绘图排版与锁定的预检简报不一致')
          }
          entry.path = record.review?.candidate_path
          entry.status = record.status = status
        } else if (release.action === 'review') {
          const review = record.review!
          await verifyCapability(root, 'workspace/business_scripts/cpca_market_retail_poster.py')
          const reviewBytes = await fileWithin(review.review_briefing_path, root)
          assertBriefing(JSON.parse(reviewBytes.toString()) as Briefing, receipt, snapshot)
          if (digest(await fileWithin(review.candidate_path, root)) !== release.sha256) throw new Error('待审批图片的 SHA-256 发生变化')
          entry.timeout_ms = 90_000
          const child = await this.command(python, ['-B', '-m', 'workspace.business_scripts.cpca_market_retail_poster',
            '--date', receipt.edition, '--review', release.decision, '--attempt', review.attempt,
            '--sha256', release.sha256, '--note', release.note], { cwd: root, env, signal, timeout: entry.timeout_ms })
          entry.exit_code = child.exitCode
          const summary = entry.receipt = JSON.parse(child.stdout) as ServiceSummary
          this.correlateService(entry, summary, true)
          const result = summary.result
          if (result?.edition !== receipt.edition || result.attempt !== review.attempt || summary.scope?.data_source !== snapshot) {
            throw new Error('Service 审批回执与本任务不一致')
          }
          const saved = JSON.parse((await fileWithin(review.review_briefing_path, root)).toString()) as Briefing
          const execution = assertBriefing(saved, receipt, snapshot)
          const approvalStatus = release.decision === 'approve' ? 'approved' : 'rejected'
          if (execution.acceptance_status !== approvalStatus || execution.review_method !== 'manual' ||
            execution.image_sha256 !== release.sha256 || !runKey.test(execution.review_service_run_id ?? '') ||
            execution.review_dsh_child_run_id !== entry.run_id || !saved.layout ||
            editionHash(saved.layout) !== record.rendering_layout?.sha256 ||
            (approvalStatus === 'approved' ? child.exitCode !== 0 || result.outcome !== 'approved' : result.outcome !== 'validation_failed')) {
            throw new Error('Service 未确认本次人工审批结果')
          }
          if (approvalStatus === 'approved') record.artifacts = await this.approved(record)
          record.status = approvalStatus === 'approved' ? 'success' : 'validation_failed'
          entry.status = record.status
          entry.path = record.artifacts?.['poster.png'] ?? review.review_briefing_path
        } else {
          const image = candidate ? record.review!.candidate_path : (await this.approved(record))['poster.png']
          const bytes = await fileWithin(image, root)
          const imageHash = digest(bytes)
          if (imageHash !== (candidate ? record.review?.candidate_sha256 : record.approval?.candidate_sha256)) throw new Error('正式海报与本任务审批指纹不一致')
          const destination = record.feishu_origin
          entry.path = join(dirname(snapshot), candidate ? 'candidate-poster.png' : 'approved-poster.png')
          await writeFile(entry.path, bytes, { mode: 0o400, flag: 'wx' })
          const delivered = await release.send(destination, entry.path, entry.run_id!)
          if (delivered.chatId !== destination.chat_id || !/^om_[\w-]+$/.test(delivered.messageId)) {
            throw new Error('飞书回执缺少同一会话的消息编号')
          }
          entry.receipt = record[candidate ? 'candidate_delivery' : 'delivery'] = { message_id: delivered.messageId, chat_id: delivered.chatId, poster_sha256: imageHash }
          entry.status = 'sent'
        }
        delete record.error
      } catch (error) {
        const status = release.action === 'render' ? error instanceof StepFailure && error.status !== 'timeout' ? error.status : 'submission_uncertain'
          : release.action === 'review' ? 'review_failed' : 'delivery_uncertain'
        entry.status = status
        if (error instanceof StepFailure && error.exitCode !== undefined) entry.exit_code = error.exitCode
        entry.error = record.error = error instanceof Error ? error.message.slice(0, 500) : '生产阶段执行失败'
        if (release.action === 'render') record.status = status
      } finally {
        entry.duration_ms = Math.round(performance.now() - start)
        record.finished_at = new Date().toISOString()
        await writeJson(path, record)
      }
      return record
    } finally { await unlock() }
  }

  private correlateService(entry: Step, summary: ServiceSummary | undefined, required: boolean) {
    const result = summary?.result
    if (!required && result?.service_run_id === undefined && result?.dsh_child_run_id === undefined) return
    if (!result || !runKey.test(result.service_run_id ?? '') || result.dsh_child_run_id !== entry.run_id) {
      throw new StepFailure('validation_failed', 'Service 事件 UUID 或 DSH 子任务编号不一致')
    }
    entry.service_run_id = result.service_run_id
  }

  async run(input: CpcaParams, requestId: string, requestedBy: string, requestSignal: AbortSignal, origin?: FeishuOrigin): Promise<CpcaRun> {
    const params = CpcaParamsSchema.parse(input)
    const isolationRoot = this.options.isolationRoot
    if (params.mode === 'dry-run' && params.url && !isolationRoot) throw new Error('微信 dry-run 需要本地隔离工作区')
    const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(16 * 60_000)])
    const runId = key(CPCA_JOB, requestId)
    const path = this.path(runId)
    const record: CpcaRun = { job: CPCA_JOB, run_id: runId, requested_by: requestedBy, params, status: 'running',
      started_at: new Date().toISOString(), steps: [], ...(isolationRoot && { isolation_root: isolationRoot }),
      ...(origin && { feishu_origin: origin }) }
    const projects = this.projects()
    const directory = join(this.options.stateDir, 'business-jobs', CPCA_JOB)
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const release = await lock(directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ELOCKED') throw error
      return undefined
    })
    if (!release) return { ...record, status: 'busy' }
    try {
      const previous = await readJson<CpcaRun>(path)
      if (previous && (!isDeepStrictEqual(CpcaParamsSchema.parse(previous.params), params) || previous.isolation_root !== isolationRoot)) {
        throw new Error('同一请求编号不能更改参数或隔离工作区')
      }
      // Replays return the original result. A validated attempt can only advance through its human review record.
      if (previous?.finished_at) return await this.reconcile(previous)
      if (previous) Object.assign(record, previous)
      const dataStep = record.steps.find(step => [CPCA_REFRESH, CPCA_INGEST, 'update'].includes(step.capability))
      const acceptedData = dataStep?.receipt && ['success', 'no_new_data'].includes(dataStep.status)
        ? dataStep.receipt as DataReceipt : undefined
      // A Data process can commit before the parent sees its receipt. Replaying this request must not resubmit it.
      if (dataStep && !acceptedData) {
        if (!dataStep.receipt && dataStep.status === 'data_updating') dataStep.status = 'interrupted'
        record.status = ['timeout', 'data_conflict'].includes(dataStep.status) ? dataStep.status : 'data_update_failed'
        record.error = dataStep.error ?? '上次更新中断，须核实 Data 事务和运行记录'
        record.finished_at = new Date().toISOString()
        await writeJson(path, record)
        return record
      }
      await writeJson(path, record)
      const step = async <T>(project: Step['project'], capability: string, running: string, failure: string,
        run: (step: Step) => Promise<T>): Promise<T> => {
        const entry: Step = { run_id: key(runId, project, capability, String(record.steps.length)), parent_run_id: runId,
          project, capability, status: running, started_at: new Date().toISOString() }
        record.steps.push(entry)
        record.status = running
        await writeJson(path, record)
        const start = performance.now()
        try {
          signal.throwIfAborted()
          const result = await run(entry)
          if (entry.status === running) entry.status = 'success'
          return result
        } catch (error) {
          entry.status = signal.aborted ? 'timeout' : error instanceof StepFailure ? error.status : failure
          if (error instanceof StepFailure && error.exitCode !== undefined) entry.exit_code = error.exitCode
          entry.error = error instanceof Error ? error.message.slice(0, 500) : `${project} 的 ${capability} 执行失败`
          throw new StepFailure(entry.status, entry.error)
        } finally {
          entry.duration_ms = Math.round(performance.now() - start)
          await writeJson(path, record)
        }
      }

      try {
        const data = projects['mashang-data']
        const knbase = projects['mashang-knbase']
        const service = projects['mashang-service']
        const roots = new Set<string>()
        const checkedRoot = (project: ManagedProjects[keyof ManagedProjects]) => step(project.id, 'verify_root',
          'checking_projects', 'project_unavailable', async entry => {
            const root = await verifyProject(project, signal)
            if (roots.has(root)) throw new Error('业务项目必须使用独立的 Git checkout')
            if (isolationRoot && !root.startsWith(isolationRoot + '/')) throw new Error('项目目录不在本次隔离工作区内')
            const original = previous?.steps.find(item => item !== entry && item.project === project.id &&
              item.capability === 'verify_root' && item.status === 'success')
            if (original && original.path !== root) throw new Error('恢复时的项目目录与原配置不一致')
            roots.add(root)
            entry.path = root
            return root
          })
        const dataRoot = await checkedRoot(data)
        const serviceRoot = await checkedRoot(service)
        const knbaseRoot = params.url ? await checkedRoot(knbase) : undefined
        record.service_root = serviceRoot
        const env = projectEnvironment()
        const exportPath = join(dataRoot, CPCA_EXPORT)
        const artifactRoot = join(await realpath(directory), 'artifacts')
        const artifactDirectory = async () => {
          await mkdir(artifactRoot, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== 'EEXIST') throw error
          })
          if (await realpath(artifactRoot) !== artifactRoot) throw new Error('受管产物根目录含符号链接')
          return await mkdtemp(join(artifactRoot, runId + '-'))
        }

        let resolver = record.steps.find(item => item.capability === KNBASE_RESOLVE && item.status === 'success')
        if (params.url && knbaseRoot && !resolver) {
          const url = params.url
          await step(knbase.id, KNBASE_RESOLVE, 'resolving_url', 'url_resolution_failed', async entry => {
            const outputDir = await artifactDirectory()
            const script = await verifyCapability(knbaseRoot, knbase.capabilities[KNBASE_RESOLVE])
            entry.path = outputDir
            entry.timeout_ms = 130_000
            const result = await this.command(knbase.runtime, [script, '--managed', '--url', url, '--output-dir', outputDir,
              '--request-id', entry.run_id!, '--timeout-seconds', '120'],
            { cwd: knbaseRoot, env: { ...env, KNBASE_ARTIFACT_ROOT: artifactRoot }, signal, timeout: entry.timeout_ms })
            entry.exit_code = result.exitCode
            const receipt = entry.receipt = resolveReceipt(result.stdout, result.exitCode, entry.run_id!)
            if (receipt.error) throw new StepFailure(receipt.status === 'timeout' ? 'timeout' : 'url_resolution_failed',
              receipt.error.message)
            record.article = await verifyArticle(receipt, url, outputDir)
            resolver = entry
          })
        }
        const article = record.article
        let update = acceptedData
        if ((params.mode === 'refresh' || params.url) && !update) {
          const capability = params.url ? CPCA_INGEST : CPCA_REFRESH
          update = await step(data.id, capability, 'data_updating', 'data_update_failed', async entry => {
            const script = await verifyCapability(dataRoot, data.capabilities[capability])
            const args = [script, '--request-id', entry.run_id!, '--timeout-seconds', '300']
            if (capability === CPCA_INGEST) {
              if (!article || !resolver?.path) throw new Error('缺少已验证的 Knbase Markdown')
              await readArticle(article, resolver.path)
              entry.input_run_id = resolver.run_id
              entry.path = article.path
              args.push('--input-md', article.path, '--source-type', 'wechat', '--source-url', article.source_url)
            } else {
              entry.path = exportPath
            }
            entry.timeout_ms = 330_000
            const result = await this.command(data.runtime, args, { cwd: dataRoot, env, signal, timeout: entry.timeout_ms })
            entry.exit_code = result.exitCode
            const receipt = entry.receipt = dataReceipt(result.stdout, result.exitCode, capability, entry.run_id!)
            if (receipt.error) {
              const status = receipt.status === 'timeout' ? 'timeout' : receipt.conflicts?.length ? 'data_conflict' : 'data_update_failed'
              throw new StepFailure(status, receipt.error.message)
            }
            assertDataReceipt(receipt, article, (resolver?.receipt as ResolveReceipt | undefined)?.source)
            if (receipt.status === 'no_new_data') entry.status = receipt.status
            return receipt
          })
        }
        const advances = update?.status === 'updated' && update.edition_before !== update.edition_after
        // A historical backfill or a month-end audit can be updated without advancing the weekly export.
        const redraw = params.redraw === 'preview' && (update?.capability_id !== CPCA_INGEST ||
          (update.input_edition?.period_kind === 'month_to_date' && update.input_edition.period_end === update.latest_edition))
        if (update && !advances && !redraw && !params.preflight_if_current) {
          record.status = update.status === 'updated' ? 'no_new_edition' : 'no_new_data'
        } else {
          const pinned = await step(data.id, 'validate', 'data_validating', 'data_validation_failed', async entry => {
            entry.path = exportPath
            const bytes = await fileWithin(exportPath, dataRoot)
            const snapshotRoot = await artifactDirectory()
            const pinned = join(snapshotRoot, 'briefing.v1.json')
            entry.input_run_id = record.steps.find(item => item.capability === update?.capability_id)?.run_id
            const exported = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as ExportDocument
            const fingerprint = digest(bytes)
            if (update && (update.sha256 !== fingerprint || update.latest_edition !== exported.latest_edition ||
              update.data_through !== exported.source.data_through || update.edition_count !== exported.editions.length)) {
              throw new StepFailure('data_validation_failed', 'Canonical Export 与 Data 回执的摘要、期数或期次不一致')
            }
            await writeFile(pinned, bytes, { mode: 0o400, flag: 'wx' })
            entry.timeout_ms = 120_000
            const script = await verifyCapability(dataRoot, data.capabilities.validate)
            const validation = await this.command(data.runtime, [script, '--export', pinned],
              { cwd: dataRoot, env, signal, timeout: entry.timeout_ms })
            entry.exit_code = validation.exitCode
            if (validation.exitCode || !validation.stdout.split(/\r?\n/).includes('  cross-check: standard_dataset.csv + period JSON')) {
              throw new StepFailure('data_validation_failed', '出口未通过契约与当前标准数据交叉校验')
            }
            const edition = params.date === 'latest' ? exported.latest_edition : params.date
            const business = exported.editions.find(item => item.edition === edition)
            if (exported.contract !== contract || exported.schema_version !== '1.0' || exported.source.data_through !== exported.latest_edition ||
              !sha256.test(exported.source.standard_dataset_sha256) || !business) {
              throw new StepFailure('data_validation_failed', 'CPCA 契约版本、统计期次或更新结果不一致')
            }
            record.export = { path: exportPath, snapshot_path: pinned, sha256: fingerprint, edition, edition_sha256: editionHash(business),
              latest_edition: exported.latest_edition, schema_version: exported.schema_version, contract,
              generated_at: exported.generated_at, source: exported.source }
            if (digest(await fileWithin(pinned, artifactRoot)) !== record.export.sha256) {
              throw new StepFailure('data_validation_failed', '校验期间 CPCA 快照发生变化')
            }
            return pinned
          })
          const receipt = record.export!
          const assertCurrent = async () => {
            const matches = await Promise.all([
              fileWithin(exportPath, dataRoot), fileWithin(join(dataRoot, CPCA_STANDARD), dataRoot), fileWithin(pinned, artifactRoot),
            ]).then(([canonical, standard, snapshot]) => digest(canonical) === receipt.sha256 &&
              digest(standard) === receipt.source.standard_dataset_sha256 && digest(snapshot) === receipt.sha256, () => false)
            if (!matches) {
              throw new StepFailure('data_validation_failed', '校验后出口或标准数据已发生变化')
            }
          }
          const posterJob = service.capabilities.poster
          record.status = await step(service.id, posterJob, 'poster_running', 'poster_failed', async entry => {
            await assertCurrent()
            await verifyCapability(serviceRoot, 'jobs/cli.py')
            entry.input_run_id = record.steps.at(-2)?.run_id
            entry.timeout_ms = 260_000
            const preparedPath = join(dirname(pinned), 'prepared-briefing.json')
            const result = await this.command(join(serviceRoot, service.runtime), ['-B', '-m', 'jobs.cli', '--job', posterJob,
              '--job-param', `date=${receipt.edition}`, '--job-param', 'mode=dry-run', '--format', 'json'],
            { cwd: serviceRoot, env: { ...env, MASHANG_DATA_CPCA_BRIEFING: pinned, DSH_CPCA_CHILD_RUN_ID: entry.run_id,
              DSH_CPCA_PREPARED_BRIEFING: params.redraw === 'preview' ? preparedPath : undefined }, signal, timeout: entry.timeout_ms })
            entry.exit_code = result.exitCode
            const output = entry.receipt = JSON.parse(result.stdout) as ServiceResult
            this.correlateService(entry, output.summary_json, false)
            await assertCurrent()
            const outcome = output.summary_json?.result
            record.service_outcome = outcome?.outcome
            const status = await this.consume(record, output, pinned, result.exitCode)
            if (params.redraw === 'preview') {
              const bytes = await fileWithin(preparedPath, artifactRoot)
              const briefing = JSON.parse(bytes.toString()) as Briefing
              const execution = assertBriefing(briefing, receipt, pinned)
              if (!briefing.layout || execution.acceptance_status !== 'preflight_passed') {
                throw new StepFailure('validation_failed', '预检简报缺少可绘制的排版')
              }
              record.preflight_table = preflightTable(briefing.layout)
              record.prepared_briefing = { path: preparedPath, sha256: digest(bytes) }
            }
            entry.status = status
            entry.path = record.artifacts?.['poster.png'] ?? record.review?.candidate_path ?? output.summary_json?.artifacts?.json
            return status
          })
        }
      } catch (error) {
        if (!(error instanceof StepFailure)) throw error
        record.status = error.status
        record.error = error.message
      }
      record.finished_at = new Date().toISOString()
      await writeJson(path, record)
      return record
    } finally {
      await release()
    }
  }

  private async consume(record: CpcaRun, output: ServiceResult, pinned: string, exitCode: number): Promise<string> {
    const summary = output.summary_json
    const result = summary?.result
    if (output.job_id !== CPCA_POSTER) throw new StepFailure('poster_failed', 'Service Job ID 不匹配')
    if (output.error?.startsWith('timeout (')) throw new StepFailure('timeout', 'Service Job 执行超时')
    if (exitCode !== 0 || output.returncode !== 0 || output.status === 'failed' || output.status === 'error') {
      const code = result?.outcome ?? 'poster_failed'
      throw new StepFailure(['validation_failed', 'busy', 'submission_uncertain'].includes(code) ? code : 'poster_failed',
        result?.summary?.slice(0, 500) ?? 'Service Job 执行失败')
    }
    const receipt = record.export!
    if (result?.edition !== receipt.edition || summary?.scope?.data_source !== pinned) {
      throw new StepFailure('data_validation_failed', 'Service 返回的期次或数据路径不匹配')
    }
    const root = record.service_root!
    if (output.status === 'pending_review' && result?.outcome === 'pending_review') {
      const { attempt, candidate_path, candidate_sha256, review_briefing_path } = result
      if (!attempt || !/^(?:initial|[a-f0-9]{32})$/.test(attempt) || !candidate_sha256 || !sha256.test(candidate_sha256)) {
        throw new StepFailure('validation_failed', 'Service 返回的候选尝试或指纹无效')
      }
      const reviewRoot = join(reviewDirectory(root, receipt.edition), attempt)
      if (candidate_path !== join(reviewRoot, 'candidate.png') || review_briefing_path !== join(reviewRoot, 'briefing.json') ||
        digest(await fileWithin(candidate_path, root)) !== candidate_sha256) {
        throw new StepFailure('validation_failed', '待验收图片的路径或摘要不一致')
      }
      const review = JSON.parse((await fileWithin(review_briefing_path, root)).toString()) as Briefing
      const execution = assertBriefing(review, receipt, pinned)
      if (execution.acceptance_status !== 'pending_review' || execution.image_sha256 !== candidate_sha256) {
        throw new StepFailure('validation_failed', 'Service 候选记录未处于待验收状态')
      }
      record.review = { attempt, candidate_path, candidate_sha256, review_briefing_path }
      if (record.render_authorization) {
        if (!review.layout) throw new StepFailure('validation_failed', '候选简报缺少排版快照')
        record.rendering_layout = { path: review_briefing_path, sha256: editionHash(review.layout) }
      }
      return 'pending_review'
    }
    if (output.status !== 'ok' || !['preflight_passed', 'reused'].includes(result?.outcome ?? '')) {
      throw new StepFailure('poster_failed', '无法确认 Service Job 的业务状态')
    }
    const formal = formalDirectory(root, receipt.edition)
    if (summary?.artifacts?.json !== join(formal, 'briefing.json')) {
      throw new StepFailure('validation_failed', 'Service 简报路径不符合契约')
    }
    if (result?.existing_approved || result?.outcome === 'reused') {
      record.artifacts = await this.approved(record)
      return 'success'
    }
    const briefing = JSON.parse((await fileWithin(summary.artifacts.json, root)).toString()) as Briefing
    assertBriefing(briefing, receipt, pinned)
    record.preflight_table = preflightTable(briefing.layout)
    return 'preflight_passed'
  }

  private async approved(record: CpcaRun): Promise<NonNullable<CpcaRun['artifacts']>> {
    const root = record.service_root!
    const formal = formalDirectory(root, record.export!.edition)
    const json = join(formal, 'briefing.json')
    const png = join(formal, 'poster.png')
    const briefing = JSON.parse((await fileWithin(json, root)).toString()) as Briefing
    const execution = assertBriefing(briefing, record.export!)
    if (execution.acceptance_status !== 'approved' || execution.review_method !== 'manual' ||
      digest(await fileWithin(png, root)) !== execution.image_sha256 ||
      (record.review && record.review.candidate_sha256 !== execution.image_sha256)) {
      throw new StepFailure('validation_failed', '正式图与人工验收记录不一致')
    }
    record.preflight_table = preflightTable(briefing.layout)
    return { 'briefing.json': json, 'poster.png': png }
  }

  private async reconcile(record: CpcaRun): Promise<CpcaRun> {
    if (record.status !== 'success' && record.status !== 'pending_review') return record
    try {
      if (record.status === 'success') {
        await this.approved(record)
        return record
      }
      const review = record.review!
      const bytes = await fileWithin(review.review_briefing_path, record.service_root!)
      const execution = assertBriefing(JSON.parse(bytes.toString()) as Briefing, record.export!)
      if (execution.image_sha256 !== review.candidate_sha256) {
        throw new StepFailure('validation_failed', '人工验收记录对应的候选图发生变化')
      }
      if (execution.acceptance_status === 'approved' && execution.review_method === 'manual') {
        // The reviewer journals the decision before promoting files. Keep waiting during that window.
        const artifacts = await this.approved(record).catch(() => undefined)
        if (!artifacts) return record
        record.artifacts = artifacts
        record.status = 'success'
      } else if (execution.acceptance_status === 'rejected' && execution.review_method === 'manual') {
        throw new StepFailure('validation_failed', execution.review_note ?? '候选图片未通过人工验收')
      } else if (execution.acceptance_status === 'pending_review') return record
      else throw new StepFailure('validation_failed', '人工验收记录状态无效')
    } catch (error) {
      delete record.artifacts
      record.status = error instanceof StepFailure ? error.status : 'validation_failed'
      record.error = error instanceof StepFailure ? error.message : '无法读取 Service 验收产物'
    }
    record.finished_at = new Date().toISOString()
    record.steps.push({ run_id: key(record.run_id, 'manual_review'), parent_run_id: record.run_id,
      project: 'mashang-service', capability: 'manual_review', status: record.status,
      started_at: record.finished_at, path: record.artifacts?.['poster.png'] ?? record.review?.review_briefing_path })
    await writeJson(this.path(record.run_id), record)
    return record
  }
}
