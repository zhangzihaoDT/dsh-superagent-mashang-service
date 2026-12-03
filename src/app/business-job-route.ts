import { key, type Engine, type OutboundMessage, type Trigger } from '../core/index.ts'
import { KV } from '../kv.ts'
import { allowedSender } from '../policy.ts'
import { BUSINESS_JOBS, businessRoot, refreshIntent, type BusinessJobs, type BusinessJobId } from './business-jobs.ts'
import type { CpcaBriefing } from './cpca-briefing.ts'
import { cpcaIntent, cpcaNaturalParams, standaloneText } from './cpca-intent.ts'
import { Later, type EffectPayloads, type Effects } from './effects.ts'
import { CPCA_INGEST, CPCA_JOB, CPCA_JOB_SPEC, CPCA_REFRESH } from './managed-projects.ts'
import { ServiceQueries } from './service-queries.ts'
import { explicitQuery, naturalQuery, querySchemas, SERVICE_QUERY_IDS, type ServiceQueryId } from './service-query-params.ts'
import { queryCapabilities } from './runtime-capabilities.ts'
import type { Store } from './store.ts'
import { routeFooter } from './task-planning.ts'
import type { RegisteredJob, TaskDecisionRecord } from './task-plans.ts'

const isQuery = (job: string): job is ServiceQueryId => SERVICE_QUERY_IDS.some(id => id === job)

const statuses: Record<string, string> = {
  preflight_passed: '预检通过', no_new_data: '数据已是最新', no_new_edition: '数据已更新，最新周度期次未变化',
  updated: '数据已更新', success: '执行成功', busy: '有任务正在执行', interrupted: '运行结果待核实',
  url_resolution_failed: '微信原文解析失败', data_conflict: '数据冲突，已停止处理', timeout: '执行超时或已取消',
  pending_review: '待人工验收', validation_failed: '校验失败',
}

/** Validate an addressed request and dispatch through the existing, durable Job runners. */
export class BusinessJobRoute {
  private readonly effectHandler = (command: EffectPayloads['businessJob'], id: string) => this.run(command, id)

  constructor(private readonly host: {
    store: Pick<Store, 'atomic' | 'settings' | 'triggers' | 'get' | 'set'>
    engine: Pick<Engine, 'decide'>
    effects: Pick<Effects, 'handle' | 'enqueue' | 'hasHandler'>
    cpca: Pick<CpcaBriefing, 'run'>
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

  explicit(trigger: Trigger): boolean {
    const text = standaloneText(trigger)
    if (!text || this.host.signal.aborted) return false
    const cpca = cpcaIntent(trigger)
    const record: TaskDecisionRecord = { startedAt: new Date().toISOString(), decisionId: '', attempts: [] }
    if (cpca) {
      return this.dispatch(trigger, CPCA_JOB, cpca.params && { job: CPCA_JOB, params: cpca.params }, record)
    }
    const command = /^(?:\/job|run)\s+([\w-]+)(.*)$/is.exec(text)
    const id = command?.[1]?.toLowerCase()
    if (id && isQuery(id)) return this.dispatch(trigger, id, explicitQuery(id, command?.[2]?.trim() ?? ''), record)
    const job = command?.[1]?.toLowerCase() as BusinessJobId | undefined
    if (!job || !Object.hasOwn(BUSINESS_JOBS, job)) return false
    return this.dispatch(trigger, job, command?.[2]?.trim() ? undefined : { job }, record)
  }

  selected(trigger: Trigger, text: string, job: RegisteredJob, record: TaskDecisionRecord): boolean {
    if (job === CPCA_JOB) {
      const { params } = cpcaNaturalParams(text)
      return this.dispatch(trigger, job, params && { job, params }, record)
    }
    if (isQuery(job)) {
      const command = naturalQuery(job, text, businessRoot())
      return !!command && this.dispatch(trigger, job, command, record)
    }
    return refreshIntent(job, text) && this.dispatch(trigger, job, { job }, record)
  }

  private dispatch(trigger: Trigger, job: RegisteredJob, command: EffectPayloads['businessJob'] | undefined, record: TaskDecisionRecord): boolean {
    const { store, engine, effects } = this.host
    store.atomic(() => {
      const authorized = this.authorized(trigger) && (job === CPCA_JOB || isQuery(job) || BUSINESS_JOBS[job].approval === 'none')
      const outcome = !authorized ? 'refused' : command ? 'queued' : 'clarification'
      const decision = engine.decide(trigger.id, { kind: 'ignore', evalId: record.decisionId || undefined,
        reason: outcome === 'queued' ? '已转交已注册 Business Job' : outcome === 'clarification' ? 'Business Job 参数需要澄清' : 'Business Job 请求被拒绝',
        audit: { businessJob: job, ...(outcome === 'queued' && { path: 'fast' }), outcome } })
      // A re-evaluation after a concurrent policy change is authoritative.
      if (decision.kind !== 'ignore' || decision.strength !== 'explicit' || decision.audit?.businessJob !== job) return
      const entry = KV.taskPlans.route(trigger.id)
      const previous = store.get(entry)
      if (previous && 'attempts' in previous && previous.outcome && previous.path === 'fast') return
      const at = new Date().toISOString()
      store.set(entry, { ...record, decisionId: decision.id, decidedAt: at, outcome, job,
        ...(outcome === 'queued' && { path: 'fast' }) })
      if (authorized && command) effects.enqueue('businessJob', trigger.id, command)
      else if (authorized) this.reply(trigger, job, job === CPCA_JOB
        ? '请确认要更新 CPCA 数据还是预检现有简报。按文章更新时，请附上一个 HTTPS 公众号原文链接。更新仅支持最新期；绘图和发布属于独立流程。'
        : isQuery(job) ? `请使用 /job ${job} 后接有效的 Service V1 JSON 对象。`
          : `请确认只刷新「${BUSINESS_JOBS[job].label}」，或发送 /job ${job}。`)
    })
    return true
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
        store.set(entry, { ...record, outcome: 'refused', completedAt: new Date().toISOString() })
      }
      return
    }
    let runId: string
    let status: string
    let message: string
    let timingMs: NonNullable<TaskDecisionRecord['jobResult']>['timingMs']
    let completedAt: string | undefined
    if (job === CPCA_JOB) {
      const address = trigger.channel?.address
      const origin = trigger.source === 'feishu' && address?.messageId && address.chatId
        ? { trigger_id: id, message_id: address.messageId, chat_id: address.chatId } : undefined
      const record = await this.host.cpca.run(command.params, id, `${trigger.actor.source}:${trigger.actor.id}`, signal, origin)
      if (record.status === 'busy' && !record.finished_at) throw new Later('CPCA Job is busy')
      runId = record.run_id
      status = record.status === 'success' && record.service_outcome === 'preflight_passed' ? record.service_outcome : record.status
      const data = record.steps.find(step => step.capability === CPCA_INGEST || step.capability === CPCA_REFRESH)?.receipt
      const count = data && 'edition_count' in data ? data.edition_count : undefined
      const edition = record.export?.edition ?? (data && 'latest_edition' in data ? data.latest_edition : undefined)
      const updated = data && 'status' in data && (data.status === 'no_new_data' || data.status === 'updated') && status === 'preflight_passed'
        ? `${statuses[data.status]} · ` : ''
      message = `${CPCA_JOB_SPEC.label}${edition ? `（${edition}${count ? `，${count} 期` : ''}）` : ''} · ${updated}${statuses[status] ?? status}`
      if (status === 'preflight_passed') message += '。本次仅预检，未生成图片或正式发布。'
    } else if (command.job === 'order-config-mix' || command.job === 'launch-lock-summary') {
      const result = await this.host.queries.run(command, id, signal)
      ;({ runId, status, message, timingMs, completedAt } = result)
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
        ...record, completedAt: record.completedAt ?? completedAt ?? new Date().toISOString(), jobResult: { runId, status, ...(timingMs && { timingMs }) },
      } : undefined
      if (result) store.set(entry, result)
      this.reply(trigger, job, `${message}\n运行编号 ${runId}${result ? `\n\n${routeFooter(result)}` : ''}`, true)
    })
  }

  private authorized(trigger: Trigger): boolean {
    return !!standaloneText(trigger) && trigger.actor.source === trigger.source && this.host.listened(trigger) &&
      !!allowedSender(this.host.store.settings(), trigger.actor)
  }

  private reply(trigger: Trigger, job: RegisteredJob, text: string, businessJobResult?: true): void {
    if (trigger.channel) this.host.send({ id: key(job, trigger.id), channel: trigger.channel,
      text, kind: 'reply', triggerId: trigger.id, ...(businessJobResult && { businessJobResult }) })
  }
}
