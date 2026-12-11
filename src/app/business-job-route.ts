import { isAutomotive } from './automotive-query-params.ts'
import { key, threadKey, type Engine, type OutboundMessage, type ReplyTable, type Trigger } from '../core/index.ts'
import { FeishuReplyTooLarge } from '../sources/feishu-reply.ts'
import { KV } from '../kv.ts'
import { allowedSender, principalForTrigger, resolvePrincipal } from '../policy.ts'
import { BUSINESS_JOBS, businessRoot, refreshIntent, type BusinessJobs, type BusinessJobId } from './business-jobs.ts'
import type { CpcaBriefing } from './cpca-briefing.ts'
import { cpcaIntent, cpcaNaturalParams, requestText, standaloneText } from './cpca-intent.ts'
import { parseExplicitJob, type ExplicitJobRequest } from './explicit-job.ts'
import { Later, type EffectPayloads, type Effects } from './effects.ts'
import { CPCA_INGEST, CPCA_JOB, CPCA_JOB_SPEC, CPCA_REFRESH } from './managed-projects.ts'
import { ServiceQueries } from './service-queries.ts'
import { naturalQuery, querySchemas, SERVICE_QUERY_IDS, type QueryCommand, type ServiceQueryId } from './service-query-params.ts'
import { queryCapabilities } from './runtime-capabilities.ts'
import type { Store } from './store.ts'
import { routeFooter } from './task-planning.ts'
import type { RegisteredJob, TaskDecisionRecord } from './task-plans.ts'

const isQuery = (job: string): job is ServiceQueryId => SERVICE_QUERY_IDS.some(id => id === job)
const explicitAttempt = (text: string): boolean =>
  /^(?:\/job|run)(?:\s|$)/i.test(text.normalize('NFKC')) || /乘联(?:会|分会)|乘用车市场零售|乘用车零售|\bCPCA\b/i.test(text)
function standaloneRequest(trigger: Trigger): string | undefined {
  if (trigger.human) return standaloneText(trigger)
  if (!trigger.addressed || trigger.meta.forwarded || trigger.meta.attachment) return
  const text = requestText(trigger).trim()
  return text && !/^[>＞]/.test(text) ? text : undefined
}

export type ExplicitJobOutcome =
  | { status: 'execute'; request: ExplicitJobRequest }
  | { status: 'clarify'; reason: string }
  | { status: 'reject'; reason: string }

const outcomeStatus = (status: string): 'success' | 'partial_success' | 'failed' =>
  status === 'partial_success' ? status
    : ['success', 'preflight_passed', 'no_new_data', 'no_new_edition', 'updated', 'pending_review'].includes(status) ? 'success' : 'failed'
const supportedLaunchInstruction = (value: string): boolean => {
  const compact = value.normalize('NFKC').replace(/[\s，。；;：:、.!！?？]/g, '')
  return /^(?:按)?上市以来(?:累计)?(?:普通)?锁单(?:口径)?(?:数|数量)?$/.test(compact)
}
function missingQueryParameters(job: ServiceQueryId, params: Record<string, unknown>): string[] {
  if (isAutomotive(job)) {
    const issues = querySchemas[job].safeParse(params).error?.issues ?? []
    return issues.flatMap(issue => typeof issue.path[0] === 'string' && !Object.hasOwn(params, issue.path[0]) ? [issue.path[0]] : [])
  }
  if (job === 'launch-lock-summary') return Object.hasOwn(params, 'generation') ? [] : ['generation']
  const missing = [
    ...(Object.hasOwn(params, 'dimension') ? [] : ['dimension']),
    ...(Object.hasOwn(params, 'generation') !== Object.hasOwn(params, 'family') ? [] : ['generation or family']),
  ]
  if (params.time_window === 'range') {
    if (!Object.hasOwn(params, 'start_date')) missing.push('start_date')
    if (!Object.hasOwn(params, 'end_date')) missing.push('end_date')
  }
  return missing
}

const statuses: Record<string, string> = {
  preflight_passed: '预检通过', no_new_data: '数据已是最新', no_new_edition: '数据已更新，最新周度期次未变化',
  updated: '数据已更新', success: '执行成功', busy: '有任务正在执行', interrupted: '运行结果待核实',
  url_resolution_failed: '微信原文解析失败', data_conflict: '数据冲突，已停止处理', timeout: '执行超时或已取消',
  pending_review: '待人工验收', validation_failed: '校验失败',
}

/** Validate an addressed request and dispatch through the existing, durable Job runners. */
export class BusinessJobRoute {
  private readonly effectHandler = async (command: EffectPayloads['businessJob'], id: string) => {
    try { await this.run(command, id) }
    catch (error) {
      if (error instanceof Later || this.host.signal.aborted) throw error
      const { store } = this.host
      const trigger = store.triggers.get(id)
      const entry = KV.taskPlans.route(id)
      const record = store.get(entry)
      const explicitJob = record && 'attempts' in record ? record.explicitJob : undefined
      if (!trigger || !record || !('attempts' in record) || !explicitJob) throw error
      const failedAt = new Date().toISOString()
      store.atomic(() => {
        store.set(entry, { ...record, outcome: 'refused', completedAt: failedAt,
          explicitJob: { ...explicitJob, route: 'reject', execution_status: 'failed', reason: 'execution_failed' } })
        this.reply(trigger, command.job, '宿主 Job 执行失败，未转交 Worker。请检查宿主执行记录后再决定是否重试。')
      })
    }
  }

  constructor(private readonly host: {
    store: Pick<Store, 'atomic' | 'settings' | 'triggers' | 'get' | 'set'>
    engine: Pick<Engine, 'decide'>
    effects: Pick<Effects, 'handle' | 'enqueue' | 'hasHandler'>
    cpca: Pick<CpcaBriefing, 'run' | 'statusRun' | 'release'>
    sendCandidate?: Extract<Parameters<CpcaBriefing['release']>[1], { action: 'deliver' }>['send']
    service: Pick<BusinessJobs, 'executeTrigger'>
    queries: Pick<ServiceQueries, 'run'>
    send(message: OutboundMessage): void
    listened(trigger: Trigger): boolean
    paused(): boolean
    signal: AbortSignal
  }) {
    const options = { limit: () => host.paused() ? 0 : 1 }
    host.effects.handle('businessJob', this.effectHandler, options)
    host.effects.handle('cpca', async (_payload, id) => {
      const trigger = host.store.triggers.get(id)
      const params = trigger && (cpcaIntent(trigger) ?? cpcaNaturalParams(standaloneText(trigger) ?? '')).params
      if (params) await this.run({ job: CPCA_JOB, params }, id)
    }, options)
  }

  capabilities() {
    return queryCapabilities(SERVICE_QUERY_IDS, querySchemas,
      this.host.effects.hasHandler('businessJob', this.effectHandler) && this.host.queries instanceof ServiceQueries &&
      this.host.queries.run === ServiceQueries.prototype.run)
  }

  explicit(trigger: Trigger): ExplicitJobOutcome | undefined {
    const text = standaloneRequest(trigger)
    if (!text) return
    const resolution = resolvePrincipal(this.host.store.settings(), trigger)
    if (!trigger.human && resolution.kind !== 'bound' && !explicitAttempt(text)) return
    const record: TaskDecisionRecord = { startedAt: new Date().toISOString(), decisionId: '', attempts: [],
      identityAuthorization: { actor: trigger.actor,
        ...resolution.kind === 'human' || resolution.kind === 'bound' ? { principal: resolution.principal } : {},
        resolution: resolution.kind, ...resolution.kind === 'bound' ? { binding: resolution.binding } : {} } }
    const confirmation = trigger.human && trigger.source === 'feishu' && !trigger.meta.attachment &&
      /^确认生成\s+([a-f0-9]{32})$/.exec(text)?.[1]
    if (confirmation) {
      const params = { mode: 'dry-run', date: 'latest', redraw: 'preview' } as const
      return this.dispatch(trigger, { jobId: CPCA_JOB, params }, { job: CPCA_JOB, params, confirmation }, record, 'passed')
    }
    const cpca = cpcaIntent(trigger, !trigger.human && resolution.kind === 'bound')
    if (cpca) {
      const request: ExplicitJobRequest = { jobId: CPCA_JOB, params: cpca.params ?? {} }
      return this.dispatch(trigger, request, cpca.params && { job: CPCA_JOB, params: cpca.params }, record,
        cpca.params ? 'passed' : 'missing')
    }
    const parsed = parseExplicitJob(text)
    if (parsed.status === 'not_explicit') return
    if (parsed.status === 'error') {
      const request = { jobId: parsed.jobId ?? 'unknown', params: {} }
      return this.terminal(trigger, request,
        'clarify', parsed.code, parsed.reason, record, 'missing', 'not_checked')
    }
    const request = parsed.request
    const id = request.jobId
    if (isQuery(id)) {
      const checked = querySchemas[id].safeParse(request.params)
      if (!checked.success) {
        const fields = missingQueryParameters(id, request.params)
        const clarify = fields.length > 0
        const reason = clarify
          ? `请补充必填参数：${fields.join('、')}。`
          : `参数不符合「${id}」的 Schema：${checked.error.issues[0]?.message ?? '参数无效'}。`
        return this.terminal(trigger, request, clarify ? 'clarify' : 'reject',
          clarify ? 'required_parameters_missing' : 'schema_validation_failed', reason, record,
          clarify ? 'missing' : 'failed', 'not_checked')
      }
      if (request.instruction && (id !== 'launch-lock-summary' || !supportedLaunchInstruction(request.instruction))) {
        return this.terminal(trigger, request, 'clarify', 'unsupported_instruction',
          `附加说明超出现有「${id}」Job 的固定口径，请移除或改为该 Job Schema 支持的参数。`,
          record, 'passed', 'not_checked')
      }
      return this.dispatch(trigger, { ...request, params: checked.data }, { job: id, params: checked.data } as QueryCommand, record, 'passed')
    }
    if (id === CPCA_JOB) {
      return this.terminal(trigger, request, 'clarify', 'parameters_need_confirmation',
        '请使用该 Job 支持的 mode/date/url 等参数格式，并确认要预检还是更新。', record, 'missing', 'not_checked')
    }
    if (!Object.hasOwn(BUSINESS_JOBS, id)) {
      return this.terminal(trigger, request, 'reject', 'job_not_registered',
        `未注册 Job「${id}」，未执行。`, record, 'not_applicable', 'not_checked')
    }
    if (Object.keys(request.params).length) {
      return this.terminal(trigger, request, 'clarify', 'unexpected_parameters',
        `「${id}」不接收 JSON 参数，请确认是否仅执行该 Job。`, record, 'failed', 'not_checked')
    }
    const job = id as BusinessJobId
    if (request.instruction) {
      return this.terminal(trigger, request, 'clarify', 'unsupported_instruction',
        `「${id}」不接受额外业务说明，请只提交该 Job 命令。`, record, 'not_applicable', 'not_checked')
    }
    if (BUSINESS_JOBS[job].approval !== 'none') {
      return this.terminal(trigger, request, 'reject', 'approval_required',
        `「${id}」当前需要审批，未执行。`, record, 'not_applicable', 'passed')
    }
    return this.dispatch(trigger, request, { job }, record, 'not_applicable')
  }

  selected(trigger: Trigger, text: string, job: RegisteredJob, record: TaskDecisionRecord): boolean {
    if (job === CPCA_JOB) {
      const { params } = cpcaNaturalParams(text)
      this.dispatch(trigger, { jobId: job, params: params ?? {} }, params && { job, params }, record, params ? 'passed' : 'missing')
      return true
    }
    if (isQuery(job)) {
      const command = naturalQuery(job, text, businessRoot())
      if (!command) return false
      this.dispatch(trigger, { jobId: job, params: command.params }, command, record, 'passed')
      return true
    }
    if (!refreshIntent(job, text)) return false
    this.dispatch(trigger, { jobId: job, params: {} }, { job }, record, 'not_applicable')
    return true
  }

  private dispatch(trigger: Trigger, request: ExplicitJobRequest, command: EffectPayloads['businessJob'] | undefined,
    record: TaskDecisionRecord, schemaStatus: 'passed' | 'missing' | 'failed' | 'not_applicable'): ExplicitJobOutcome {
    const job = request.jobId as RegisteredJob
    const { store, engine, effects } = this.host
    if (this.host.signal.aborted) return this.terminal(trigger, request, 'reject', 'handler_unavailable',
      '宿主正在关闭，未执行该 Job。', record, schemaStatus, 'not_checked')
    const authorized = this.authorized(trigger) && (job === CPCA_JOB || isQuery(job) || BUSINESS_JOBS[job as BusinessJobId]?.approval === 'none')
    const handlerAvailable = effects.hasHandler('businessJob', this.effectHandler) &&
      (!isQuery(job) || (this.host.queries instanceof ServiceQueries && typeof this.host.queries.run === 'function'))
    if (!authorized) return this.terminal(trigger, request, 'reject', 'authorization_denied',
      '当前发送者或接收范围无权执行该 Job。', record, schemaStatus, 'denied')
    if (!handlerAvailable) return this.terminal(trigger, request, 'reject', 'handler_unavailable',
      '宿主 Job Handler 不可用，未创建 Worker，也未执行该请求。', record, schemaStatus, 'passed')
    if (!command) return this.terminal(trigger, request, 'clarify', 'required_parameters_missing',
      job === CPCA_JOB
        ? '请确认要更新 CPCA 数据、预检现有简报，还是生成最新一期图片。生成/重绘图片请使用 /job cpca-weekly-briefing redraw=preview；付费生成仍需操作员单次授权。按文章更新时，请附上一个 HTTPS 公众号原文链接。'
        : isQuery(job) ? `请使用 /job ${job} 后接有效的 Service V1 JSON 对象。`
          : `请确认只刷新「${BUSINESS_JOBS[job as BusinessJobId]?.label ?? job}」，或发送 /job ${job}。`,
      record, 'missing', 'passed')
    let queued = false
    try {
      store.atomic(() => {
        const decision = engine.decide(trigger.id, { kind: 'ignore', evalId: record.decisionId || undefined,
          reason: '已转交已注册 Business Job', audit: { businessJob: job, path: 'fast', outcome: 'queued' } })
        // A re-evaluation after a concurrent policy change is authoritative.
        if (decision.kind !== 'ignore' || decision.strength !== 'explicit' || decision.audit?.businessJob !== job) return
        const entry = KV.taskPlans.route(trigger.id)
        const previous = store.get(entry)
        if (previous && 'attempts' in previous && previous.outcome && previous.path === 'fast') return
        const at = new Date().toISOString()
        store.set(entry, { ...record, decisionId: decision.id, decidedAt: at, outcome: 'queued', job, path: 'fast',
          explicitJob: { request_type: 'explicit_job', job_id: job, normalization_status: 'success', parser_status: 'success',
            schema_status: schemaStatus, authorization_status: 'passed', route: 'business_job',
            handler: isQuery(job) ? 'ServiceQueries.run' : 'BusinessJobRoute.run', worker_created: false, execution_status: 'queued' } })
        effects.enqueue('businessJob', trigger.id, command)
        queued = true
      })
    } catch {
      return this.terminal(trigger, request, 'reject', 'authorization_denied',
        '请求未能通过当前策略复核，未执行。', record, schemaStatus, 'denied')
    }
    if (!queued) return this.terminal(trigger, request, 'reject', 'authorization_denied',
      '请求未能通过当前策略复核，未执行。', record, schemaStatus, 'denied')
    return { status: 'execute', request }
  }

  private terminal(trigger: Trigger, request: ExplicitJobRequest, status: 'clarify' | 'reject', code: string,
    reason: string, record: TaskDecisionRecord, schemaStatus: 'passed' | 'missing' | 'failed' | 'not_applicable',
    authorizationStatus: 'passed' | 'denied' | 'not_checked'): ExplicitJobOutcome {
    const job = request.jobId
    const authorized = this.authorized(trigger)
    const handler = isQuery(job) ? 'ServiceQueries.run' : Object.hasOwn(BUSINESS_JOBS, job) || job === CPCA_JOB ? 'BusinessJobRoute.run' : null
    const route = status === 'clarify' ? 'clarify' : 'reject'
    const outcome = status === 'clarify' ? 'clarification' : 'refused'
    const entry = KV.taskPlans.route(trigger.id)
    const save = (decisionId = '') => this.host.store.set(entry, { ...record, decisionId, decidedAt: new Date().toISOString(),
      outcome, ...(isQuery(job) || Object.hasOwn(BUSINESS_JOBS, job) || job === CPCA_JOB ? { job: job as RegisteredJob } : {}),
      explicitJob: { request_type: 'explicit_job', job_id: job, normalization_status: 'success',
        parser_status: ['json_parse_failed', 'multiple_commands', 'ambiguous_parameters', 'job_id_missing'].includes(code) ? 'failed' : 'success',
        schema_status: schemaStatus, authorization_status: authorizationStatus === 'not_checked' ? authorized ? 'passed' : 'denied' : authorizationStatus,
        route, handler, worker_created: false, execution_status: 'not_started', reason: code } })
    if (authorized) {
      this.host.store.atomic(() => {
        try {
          const decision = this.host.engine.decide(trigger.id, { kind: 'ignore', evalId: record.decisionId || undefined,
            reason, audit: { businessJob: job, outcome, code } })
          save(decision.id)
        } catch {
          save()
        }
      })
    } else save()
    this.reply(trigger, job as RegisteredJob, reason)
    return { status, reason }
  }

  private async run(command: EffectPayloads['businessJob'], id: string): Promise<void> {
    const { store, signal } = this.host
    const trigger = store.triggers.get(id)
    if (!trigger) return
    const { job } = command
    const entry = KV.taskPlans.route(id)
    if (!this.authorized(trigger)) {
      const record = store.get(entry)
      if (record && 'attempts' in record && !record.completedAt) {
        store.set(entry, { ...record, outcome: 'refused', completedAt: new Date().toISOString(),
          ...(record.explicitJob ? { explicitJob: { ...record.explicitJob, route: 'reject', authorization_status: 'denied',
            execution_status: 'not_started', reason: 'authorization_denied' } } : {}) })
      }
      return
    }
    let runId: string
    let status: string
    let message: string
    let table: ReplyTable | undefined
    let timingMs: NonNullable<TaskDecisionRecord['jobResult']>['timingMs']
    let completedAt: string | undefined
    if (job === CPCA_JOB) {
      const address = trigger.channel?.address
      const origin = trigger.source === 'feishu' && address?.messageId && address.chatId
        ? { trigger_id: id, message_id: address.messageId, chat_id: address.chatId,
          ...(address.direct === 'true' ? { direct: true, threaded: address.threaded === 'true' } : {}) } : undefined
      if (command.confirmation) {
        const parent = await this.host.cpca.statusRun(command.confirmation)
        const original = parent?.feishu_origin && store.triggers.get(parent.feishu_origin.trigger_id)
        if (!parent?.export || !parent.preflight_table || !origin || !original || original.channel?.thread !== trigger.channel?.thread ||
          parent.feishu_origin?.chat_id !== origin.chat_id || parent.requested_by !== `${trigger.actor.source}:${trigger.actor.id}` ||
          !this.host.sendCandidate) {
          this.reply(trigger, job, '请在发起预检的飞书话题中，由原请求人确认该运行编号。', true)
          return
        }
        const result = await this.host.cpca.release(parent.run_id, {
          action: 'render', sha256: parent.export.sha256, reference: `feishu:${origin.message_id}`,
        }, signal)
        if (result.status === 'pending_review') {
          const delivered = await this.host.cpca.release(parent.run_id, {
            action: 'deliver', candidate: true, send: this.host.sendCandidate,
          }, signal)
          if (delivered.candidate_delivery) return
          this.reply(trigger, job, delivered.error ?? '候选图投递状态待核实。', true)
        } else {
          this.reply(trigger, job, result.error ?? '绘图状态需要核实。', true)
        }
        return
      }
      const record = await this.host.cpca.run(command.params, id, `${trigger.actor.source}:${trigger.actor.id}`, signal, origin)
      if (record.status === 'busy' && !record.finished_at) throw new Later('CPCA Job is busy')
      runId = record.run_id
      status = record.status === 'success' && record.service_outcome === 'preflight_passed' ? record.service_outcome : record.status
      const data = record.steps.find(step => step.capability === CPCA_INGEST || step.capability === CPCA_REFRESH)?.receipt
      const count = data && 'edition_count' in data ? data.edition_count : undefined
      const edition = record.export?.edition ?? (data && 'latest_edition' in data ? data.latest_edition : undefined)
      const archived = data && 'archived_month_ends' in data && Array.isArray(data.archived_month_ends)
        ? data.archived_month_ends.filter((value): value is string => typeof value === 'string') : []
      const latestDataset = data && 'latest_dataset_period' in data && typeof data.latest_dataset_period === 'string'
        ? data.latest_dataset_period : undefined
      const monthAhead = !!latestDataset && !!edition && latestDataset > edition
      const monthNote = archived.length ? `已归档月末数据 ${archived.join('、')} · `
        : monthAhead ? `数据集最新至 ${latestDataset} · ` : ''
      const updated = data && 'status' in data && (data.status === 'no_new_data' || data.status === 'updated') && status === 'preflight_passed'
        ? `${statuses[data.status]} · ` : ''
      const statusLabel = (archived.length || monthAhead) && status === 'no_new_data' ? '周度数据未变化' : statuses[status] ?? status
      const editionLabel = (archived.length || monthAhead) && edition ? `周度 ${edition}` : edition
      message = `${CPCA_JOB_SPEC.label}${edition ? `（${editionLabel}${count ? `，${count} 期` : ''}）` : ''} · ${monthNote}${updated}${statusLabel}`
      if (status === 'preflight_passed') {
        message += command.params.redraw === 'preview'
          ? `。${record.preflight_table ? '请核对下方数据，' : ''}确认后请在原话题 @机器人 并回复「确认生成 ${runId}」。`
          : '。本次仅预检，未生成图片或正式发布。'
        if (record.preflight_table) table = { ...record.preflight_table, introduction: message }
      }
    } else if ('params' in command) {
      const principal = principalForTrigger(store.settings(), trigger)
      const thread = trigger.threads[0]
      const result = isAutomotive(command.job) && principal && thread && trigger.channel
        ? await this.host.queries.run(command, id, signal, { principal, thread: threadKey(thread) })
        : await this.host.queries.run(command, id, signal)
      ;({ runId, status, message, timingMs, completedAt, table } = result)
    } else {
      const result = await this.host.service.executeTrigger(trigger, command.job, signal)
      if (result.status === 'running') throw new Later('Business Job is still running')
      runId = result.runId
      status = result.status
      message = result.message ?? `${BUSINESS_JOBS[command.job].label} · ${statuses[status] ?? status}`
    }
    signal.throwIfAborted()
    store.atomic(() => {
      const record = store.get(entry)
      const result = record && 'attempts' in record ? {
        ...record, completedAt: record.completedAt ?? completedAt ?? new Date().toISOString(),
        jobResult: { runId, status, ...(timingMs && { timingMs }) },
        ...(record.explicitJob ? { explicitJob: { ...record.explicitJob, execution_status: outcomeStatus(status) } } : {}),
      } : undefined
      const runLabel = `运行编号 ${runId}`
      const route = result ? routeFooter(result) : ''
      const footer = [runLabel, route].filter(Boolean).join('\n\n')
      const text = `${message}\n${footer}`
      try {
        const withFooter = table && ('columns' in table
          ? { ...table, footer: [table.footer, footer].filter(Boolean).join('\n\n') }
          : { ...table, notes: `${table.notes}\n\n${footer}` })
        this.reply(trigger, job, text, true, withFooter)
      } catch (error) {
        if (!(error instanceof FeishuReplyTooLarge) || !result) throw error
        store.set(entry, { ...result, resultDeliveryError: { reason: error.message, text } })
        return
      }
      if (result) store.set(entry, result)
    })
  }

  private authorized(trigger: Trigger): boolean {
    const settings = this.host.store.settings()
    const principal = principalForTrigger(settings, trigger)
    const text = standaloneRequest(trigger)
    return !!text && !!principal && principal.source === trigger.source && this.host.listened(trigger)
      && !!allowedSender(settings, principal)
  }

  private reply(trigger: Trigger, job: RegisteredJob, text: string, businessJobResult?: true, table?: ReplyTable): void {
    if (trigger.channel) this.host.send({ id: key(job, trigger.id), channel: trigger.channel,
      text, kind: 'reply', triggerId: trigger.id, ...(businessJobResult && { purpose: 'business-result' as const }), ...(table && trigger.channel.source === 'feishu' && { table }) })
  }
}
