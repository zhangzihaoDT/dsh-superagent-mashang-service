import { automotiveLabels } from './automotive-query-params.ts'
/** Parses task-local model directives and bounds the inputs that may reach OpenCode. */
import type { Trigger } from '../core/index.ts'
import { BUSINESS_JOBS, type BusinessJobId } from './business-jobs.ts'
import { CPCA_JOB, CPCA_JOB_SPEC } from './managed-projects.ts'
import type { ActorRef, TrustedIdentityBinding } from '../core/index.ts'
import type { ServiceQueryId } from './service-query-params.ts'
import { requestUrls } from './cpca-intent.ts'

export type PlanSelection = { requested: 'A' | 'B' | 'conflict'; task: string; reason: 'default' | 'explicit' | 'conflict' }
export interface LegacyTaskPlanRecord {
  requested: 'A' | 'B' | 'conflict'
  actual: 'A' | 'B' | 'unavailable'
  selection: 'default' | 'explicit' | 'conflict'
  startedAt: string
  decisionId: string
  decisionCalls: number | 'unavailable'
  provider?: 'opencode-go'
  model?: string
  decisionType?: 'explicit-route'
  result?: 'accept'
  latencyMs?: number
  quota?: Record<string, { status: string; percent: number; resetsAt: string }>
  usage?: { input: number; output: number; cache?: number; allowance?: number }
  fallback?: string
  native?: { provider: string; model: string; effort?: string }
  localRefusal?: true
  pending?: boolean
}

export type RegisteredJob = BusinessJobId | ServiceQueryId | typeof CPCA_JOB
export type RouteChoice = RegisteredJob | 'native'
export type DecisionUsage = { input: number; output: number; cache?: number; cacheWrite?: number; allowance?: number }
export interface DecisionAttempt {
  provider: string
  model: string
  effort?: string
  calls: 0 | 1 | 'unknown'
  latencyMs?: number
  usage?: DecisionUsage
  error?: string
}
export interface TaskDecisionRecord {
  startedAt: string
  decisionId: string
  attempts: DecisionAttempt[]
  identityAuthorization?: {
    actor: ActorRef
    principal?: ActorRef
    resolution: 'human' | 'bound' | 'unbound' | 'incomplete' | 'conflict'
    binding?: TrustedIdentityBinding
  }
  path?: 'fast' | 'native'
  job?: RegisteredJob
  outcome?: 'queued' | 'clarification' | 'refused' | 'unavailable'
  fallback?: string
  pending?: 'luna' | 'deepseek'
  decidedAt?: string
  completedAt?: string
  deliveredAt?: string
  resultDeliveryError?: { reason: string; text: string }
  jobResult?: { runId: string; status: string; timingMs?: { prepare: number; query: number } }
  explicitJob?: {
    request_type: 'explicit_job'
    job_id: string
    normalization_status: 'success' | 'message_body_missing'
    parser_status: 'success' | 'failed'
    schema_status: 'passed' | 'missing' | 'failed' | 'not_applicable'
    authorization_status: 'passed' | 'denied' | 'not_checked'
    route: 'business_job' | 'clarify' | 'reject'
    handler: 'ServiceQueries.run' | 'BusinessJobRoute.run' | null
    worker_created: false
    execution_status: 'queued' | 'success' | 'partial_success' | 'failed' | 'not_started'
    reason?: string
    instruction?: string
  }
  native?: { provider: string; model: string; effort?: string }
}
export type TaskPlanRecord = TaskDecisionRecord | LegacyTaskPlanRecord

export const routeChoices: Readonly<Record<RouteChoice, string>> = {
  ...automotiveLabels,
  native: 'Open-ended reasoning, research, explanation, work requiring context, more than one job, or any task not fully covered by one registered job. Includes requests to render paid images or formally publish.',
  [CPCA_JOB]: `${CPCA_JOB_SPEC.label}. Refresh official CPCA weekly passenger vehicle retail data or ingest a WeChat article and optionally preflight the fixed-layout briefing, preflight an existing edition, or prepare the latest weekly report's drawing input with redraw preview, including a combined refresh-and-prepare request. Covers conditional preflight if the data is already current. Includes a clearly requested operation with a missing article link so the application can ask for it. No paid image generation, approval or formal publication.`,
  'order-config-mix': 'Read-only distribution for one generation or family and one dimension (seat count, power type, product version, order type or exact configured attribute). Metrics are ordinary locks (including refunded), retained locks, deliveries or invoices. Supports launch date/opening, explicit dates, all, last 7/30 days, month/year to date, and fixed order type and test order filters. Power grouping or filtering is limited to seat mix. No comparison across metrics or dimensions, investigation, external publication or refresh.',
  'launch-lock-summary': 'Read-only cumulative locks since launch for one canonical generation, with overall locks, user cars, user-car share, retained locks, launch time and data cutoff. An explicit as-of day is optional. Use historical refund status only when expressly requested. No family aggregation, monthly breakdown, forecast or refresh.',
  ...Object.fromEntries(Object.entries(BUSINESS_JOBS).filter(([, spec]) => spec.approval === 'none')
    .map(([id, spec]) => [id, `${spec.label}. ${spec.description} Use only for a standalone refresh of exactly this scope.`])) as Record<BusinessJobId, string>,
}

export function routingInput(text: string): string {
  for (const url of requestUrls(text)) text = text.replaceAll(url, ' [article link] ')
  return text.replace(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/gi, '[email]')
    .replace(/\b(?:ou_|om_|oc_|sk-|gh[pousr]_)[\w-]+\b/g, '[identifier]')
    .replace(/\b(?:Bearer\s+|(?:api[_ -]?key|password|token|secret)\s*[:=]\s*)[^\s，；。]+/gi, '[credential]')
    .slice(0, 1600)
}

const alias = '(?:gpt[\\s-]*6[\\s-]*(?:luna[\\s-]*)?decision|deep[\\s-]*seek(?:[\\s-]*flash)?|方案\\s*[ab])'
const command = '(?:请\\s*)?(?:使用|采用|选用|切换到|用|use\\s+|switch to\\s+)\\s*'
const prefix = new RegExp(`^(?:${command}(${alias})|(方案\\s*[ab]))(?![a-z0-9-])`, 'i')
const subsequent = new RegExp(`^(?:\\s*(?:或者|以及|同时|和|或|与)\\s*|\\s+(?:and|or)\\s+|[\\s,;、]+)(?:${command})?(${alias})(?![a-z0-9-])`, 'i')
const asPlan = (value: string) => /^gpt|^方案\s*a$/i.test(value) ? 'A' : 'B'

export function selectTaskPlan(trigger: Pick<Trigger, 'text' | 'human' | 'addressed' | 'meta'>): PlanSelection {
  const original = { requested: 'B', task: trigger.text, reason: 'default' } as const
  if (!trigger.human || !trigger.addressed || trigger.meta.forwarded || trigger.meta.attachment) return original
  const text = (typeof trigger.meta.taskDirectiveText === 'string' ? trigger.meta.taskDirectiveText : trigger.text).normalize('NFKC').replace(/[‐‑‒–—−]/g, '-').trim()
  const first = prefix.exec(text)
  if (!first) return original
  const selected = asPlan((first[1] ?? first[2])!)
  let rest = text.slice(first[0].length)
  let conflict = false
  for (let next = subsequent.exec(rest); next; next = subsequent.exec(rest)) {
    conflict ||= asPlan(next[1]!) !== selected
    rest = rest.slice(next[0].length)
  }
  // A command needs a separator. This keeps questions such as “使用 DeepSeek 有什么不同？” as ordinary text.
  if (!/^\s*[,;:。\n]/.test(rest)) return original
  const task = rest.replace(/^[\s,;:。]+/, '').trim()
  if (!task) return original
  if (conflict) return { requested: 'conflict', task: trigger.text, reason: 'conflict' }
  if (/^(?:使用|采用|切换到|用)\s*(?:gpt|deepseek|方案)/i.test(task)) {
    const second = prefix.exec(task)
    if (second && asPlan((second[1] ?? second[2])!) !== selected) return { requested: 'conflict', task: trigger.text, reason: 'conflict' }
  }
  return { requested: selected, task, reason: 'explicit' }
}
