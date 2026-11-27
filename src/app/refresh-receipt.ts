import { z } from 'zod'
import type { BusinessJobRun } from './business-jobs.ts'

const digest = z.string().regex(/^[a-f0-9]{64}$/).nullable()
const object = z.record(z.string(), z.unknown())
const stage = z.object({
  execution_status: z.enum(['succeeded', 'timeout', 'failed', 'interrupted', 'not_started']),
  publish_status: z.enum(['published', 'unchanged', 'invalid', 'changed_unconfirmed']),
  returncode: z.number().int().nullable(),
  before_sha256: digest,
  after_sha256: digest,
  verified: z.boolean(),
  verification_errors: z.array(z.string()),
})
const receipt = z.object({
  version: z.literal(1),
  contract_version: z.literal(2),
  job: z.string(),
  run_id: z.string(),
  status: z.enum(['success', 'no_new_data', 'failed', 'timeout', 'verification_failed', 'busy']),
  outcome: z.enum(['all_succeeded', 'updated_existing', 'no_new_data', 'partial_write', 'failed',
    'timeout', 'verification_failed', 'verification_unknown', 'busy']),
  new_data: z.boolean(),
  before: z.record(z.string(), object),
  after: z.record(z.string(), object),
  changed_datasets: z.array(z.string()),
  dataset_results: z.record(z.string(), stage),
})
type RefreshV2 = z.infer<typeof receipt>
type RefreshSpec = { label: string; target: string; contractVersion: 1 | 2; datasets: readonly string[] }

const outcomeLabels: Record<string, string> = {
  all_succeeded: '已核验并新增数据', updated_existing: '既有数据已订正，无新增',
  no_new_data: '刷新核验完成，无新增且内容未变', partial_write: '部分写入，整体未通过',
  verification_unknown: '写入情况待核验', verification_failed: '数据核验未通过', failed: '刷新失败',
  timeout: '刷新超时', busy: '已有任务运行', interrupted: '运行状态待核实', contract_invalid: '业务回执校验未通过',
  success: '刷新完成',
}
const executionLabels = { succeeded: '完成', failed: '失败', timeout: '超时', interrupted: '中断', not_started: '未执行' }
const publicationLabels = { published: '已发布', unchanged: '未替换', invalid: '无有效发布', changed_unconfirmed: '已变化，发布未确认' }

function validatedV2(input: BusinessJobRun, spec: RefreshSpec, runId: string): RefreshV2 | undefined {
  const validation = receipt.safeParse(input)
  if (!validation.success) return
  const r = validation.data
  const accepted = r.status === 'success' || r.status === 'no_new_data'
  if (r.run_id !== runId || r.job !== spec.target ||
      [...Object.keys(r.before), ...Object.keys(r.after), ...Object.keys(r.dataset_results), ...r.changed_datasets]
        .some(key => !spec.datasets.includes(key))) return
  if (accepted) {
    if (![r.before, r.after, r.dataset_results].every(items => Object.keys(items).length === spec.datasets.length)) return
    if (r.status === 'success' ? r.outcome !== (r.new_data ? 'all_succeeded' : 'updated_existing') || !r.changed_datasets.length
      : r.outcome !== 'no_new_data' || r.new_data || r.changed_datasets.length) return
    if (spec.datasets.some(id => {
      const table = r.dataset_results[id]!
      const different = table.before_sha256 !== table.after_sha256
      return table.execution_status !== 'succeeded' || table.returncode !== 0 || !table.verified ||
        !table.after_sha256 || typeof r.after[id]?.validated_cutoff !== 'string' || typeof r.after[id]?.validated_cutoff_column !== 'string' ||
        table.before_sha256 !== (r.before[id]?.sha256 ?? null) || table.after_sha256 !== r.after[id]?.sha256 ||
        table.verification_errors.length || different !== r.changed_datasets.includes(id) ||
        table.publish_status !== (different ? 'published' : 'unchanged')
    })) return
  } else if (r.outcome === 'partial_write' ? !r.changed_datasets.length :
      r.status !== r.outcome && !(r.status === 'failed' && r.outcome === 'verification_unknown')) return
  return r
}

/** Validate the production receipt independently of the CLI envelope and child exit status. */
export function acceptRefreshReceipt(input: BusinessJobRun, spec: RefreshSpec, runId: string): BusinessJobRun {
  if (input.status === 'running' || input.status === 'interrupted') return input
  if (spec.contractVersion === 2) {
    return validatedV2(input, spec, runId) ? input
      : { status: 'contract_invalid', run_id: runId, error: '未取得当前 Job 对应的 production Result Contract V2' }
  }
  if (input.version === 1 && (input.contract_version === undefined || input.contract_version === 1) &&
      input.run_id === runId && input.job === spec.target &&
      ['success', 'no_new_data', 'failed', 'timeout', 'verification_failed', 'busy'].includes(input.status ?? '')) return input
  return { status: 'contract_invalid', run_id: runId, error: '未取得当前 Job 对应的 production Result Contract V1' }
}

export function refreshMessage(spec: RefreshSpec, input: BusinessJobRun): string {
  const r = spec.contractVersion === 2 && input.contract_version === 2 ? receipt.parse(input) : undefined
  const state = r?.outcome ?? input.status ?? 'failed'
  const lines = [`${spec.label} · ${outcomeLabels[state] ?? state}`]
  if (r && r.outcome === 'partial_write') lines[0] += `（${outcomeLabels[r.status] ?? r.status}）`
  for (const id of spec.datasets) {
    if (r) {
      const table = r.dataset_results[id]
      if (!table) {
        lines.push(`${id} · 尚无逐表执行和发布回执`)
        continue
      }
      const previous = r.before[id]?.validated_cutoff
      const current = r.after[id]?.validated_cutoff
      const cutoffField = r.after[id]?.validated_cutoff_column
      lines.push(`${id} · 执行 ${executionLabels[table.execution_status]} · 发布 ${publicationLabels[table.publish_status]} · 校验 ${table.verified ? '通过' : '未通过'}` +
        ` · 业务截止 ${typeof previous === 'string' ? previous : '未知'} → ${typeof current === 'string' ? current : '未知'}${typeof cutoffField === 'string' ? `（${cutoffField}）` : ''}`)
      if (table.verification_errors.length) lines.push(`  ${table.verification_errors.map(error => error.slice(0, 180)).join('；')}`)
    } else if (spec.contractVersion === 1) {
      const after = (input.after as Record<string, { data_asof?: string; file_mtime?: string }> | undefined)?.[id]
      if (after) lines.push(`${id} · 业务截止 ${after.data_asof ?? '未提供'}${!after.data_asof && after.file_mtime ? ` · 文件时间 ${after.file_mtime}` : ''}`)
    }
  }
  return lines.join('\n')
}
