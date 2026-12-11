import { automotiveCommand, isAutomotive } from './automotive-query-params.ts'
import { automotiveGrant, isAutomotiveLocalVersion, executeAutomotiveQuery, type AutomotiveScope } from './automotive-queries.ts'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, open, readFile, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import type { ReplyTable, ResultTable } from '../core/index.ts'
import { createDataPreparation } from '../../plugins/dsh-data-prep/index.js'
import { readJson, writeJson } from './business-jobs.ts'
import { managedProjects, projectEnvironment, verifyCapability, verifyProject } from './managed-projects.ts'
import { queryCommand, queryRequirements, type OrderQueryCommand, type QueryCommand } from './service-query-params.ts'

const exec = promisify(execFile)
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const count = z.number().int().nonnegative()
const ratio = z.number().min(0).max(1)
const time = z.string().min(1)
const row = z.object({ value: z.string(), count, share_of_known: ratio, share_of_total: ratio })
const breakdown = z.object({
  total_orders: count, known_orders: count, missing_orders: count, conflict_orders: count,
  coverage: ratio.nullable(), groups: z.array(row),
}).refine(r => r.known_orders + r.missing_orders + r.conflict_orders === r.total_orders &&
  r.groups.reduce((sum, group) => sum + group.count, 0) === r.known_orders &&
  (r.total_orders ? r.coverage === r.known_orders / r.total_orders : r.coverage === null) &&
  r.groups.every(group => group.share_of_known === group.count / r.known_orders && group.share_of_total === group.count / r.total_orders))
const mixResult = breakdown.safeExtend({
  dimension: z.string(), attribute_code: z.string().nullable(),
  by_power_type: z.array(breakdown.safeExtend({ power_type: z.string() })).optional(),
  latest_matched_config_event_time: time.nullable(), config_file_mtime: time.nullable(),
  duplicate_order_rows_removed: count,
})
const launchResult = z.object({
  generation: z.string(), launch_date: z.iso.date(), launch_open_at: time,
  launch_open_source: z.enum(['first_qualifying_lock', 'launch_day_start_fallback']),
  lock_data_cutoff: time, lock_cutoff: time, requested_as_of: z.iso.date(),
  cumulative_lock_count: count, user_car_lock_count: count, user_car_share: ratio.nullable(),
  retained_lock_count: count, retention_basis: z.enum(['snapshot_refund_status', 'refund_approval_as_of']),
  order_type_filled_count: count, order_type_filled_ratio: ratio.nullable(), test_orders_excluded: count,
  checks: z.record(z.string(), z.object({ status: z.literal('passed') })),
}).refine(r => r.user_car_lock_count <= r.order_type_filled_count && r.order_type_filled_count <= r.cumulative_lock_count &&
  r.retained_lock_count <= r.cumulative_lock_count &&
  (r.cumulative_lock_count ? r.order_type_filled_ratio === r.order_type_filled_count / r.cumulative_lock_count : r.order_type_filled_ratio === null) &&
  (r.cumulative_lock_count && (r.order_type_filled_ratio ?? 0) >= 0.5
    ? r.user_car_share === r.user_car_lock_count / r.cumulative_lock_count : r.user_car_share === null))
const detail = z.object({ code: z.string(), message: z.string() })
const object = z.record(z.string(), z.unknown())
const file = z.object({ sha256: digest, size_bytes: count })
const manifestSchema = z.object({
  mode: z.literal('copy'), manifest_version: z.literal(1), version: z.string().min(1),
  definitions: z.record(z.string(), file), datasets: z.record(z.string(), file),
})
const contract = z.object({
  contract_version: z.literal(1), status: z.enum(['success', 'partial_success', 'error']),
  script: z.string(), command: z.string(), generated_at: time, scope: object, result: object,
  warnings: z.array(detail), errors: z.array(detail), artifacts: object, followup_context: object,
})
const verifiedScope = z.object({
  data_source: z.literal('verified_snapshot'), snapshot_version: z.string(),
  definition_version: digest, definition_hashes: z.record(z.string(), digest),
  inputs: z.record(z.string(), file), filters: object,
})
const mixScope = verifiedScope.extend({
  time_window: z.object({ type: z.string(), field: z.string(), start: time, end_inclusive: time, event_data_cutoff: time,
    timezone: z.literal('Asia/Shanghai'), generation_starts: z.record(z.string(), time) }),
  metric_definition: z.object({ id: z.string(), event_field: z.string(), retention_basis: z.string().nullable() }),
})
const launchScope = verifiedScope.extend({
  time_window: z.object({ start: time, end: time, timezone: z.literal('Asia/Shanghai') }),
})

type QueryReceipt = z.infer<typeof contract>
type ServiceVersion = { head: string; sourceSha256: string }
export type QueryResult = {
  runId: string
  status: string
  message: string
  timingMs?: { prepare: number; query: number }
  receipt?: QueryReceipt
  table?: ReplyTable
  service?: ServiceVersion
  snapshotVersion?: string
  completedAt?: string
}

/** Include worktree source bytes in the version, including newly delivered, untracked Service modules. */
async function serviceVersion(root: string, signal: AbortSignal, automotive = false): Promise<ServiceVersion> {
  const git = async (...args: string[]) => (await exec('git', args, {
    cwd: root, env: projectEnvironment(), signal, timeout: 10_000, maxBuffer: 1024 * 1024,
  })).stdout
  const head = await git('rev-parse', 'HEAD')
  const automotiveEngine = '.opencode/skills/automotive-sales-query/scripts'
  const paths = automotive ? [
    'jobs/__init__.py', 'jobs/automotive_sales.py', 'jobs/config/jobs_config.json',
    automotiveEngine + '/automotive_query.py', automotiveEngine + '/query_catalog.json',
  ] : [...new Set((await git('ls-files', '-z', '--cached', '--others', '--exclude-standard', '--',
    'jobs', 'workspace', 'shared', 'dataset')).split('\0')
    .filter(path => path.endsWith('.py') && !/(^|\/)(tests|outputs|__pycache__)\//.test(path)))].sort()
  const hash = createHash('sha256')
  for (const path of paths) {
    signal.throwIfAborted()
    const bytes = await readFile(join(root, path)).catch(error => {
      if (error.code !== 'ENOENT') throw error
      return undefined
    })
    hash.update(JSON.stringify([path, bytes ? createHash('sha256').update(bytes).digest('hex') : null]))
  }
  return { head: head.trim(), sourceSha256: hash.digest('hex') }
}

const pct = (value: number | null) => value === null ? '不可计算' : `${(value * 100).toFixed(2)}%`
const cnTime = (value: string) => value.replace('T', ' ')
const metricLabels: Record<string, string> = {
  locked_orders: '普通锁单（含已审批退款）', retained_locked_orders: '留存锁单（快照退款状态）',
  delivered_orders: '交付订单', invoiced_orders: '开票订单',
}
const warningLabels: Record<string, string> = {
  CONFIG_INCOMPLETE: '部分订单的配置缺失或存在冲突',
  ORDER_TYPE_INCOMPLETE: '部分订单的订单类型未填',
  AS_OF_CAPPED: '请求截止日晚于快照可用数据，已按实际数据截止统计',
}
const errorLabels: Record<string, string> = {
  UNKNOWN_GENERATION: '未识别到该代际', UNKNOWN_FAMILY: '未识别到该家族',
  LAUNCH_DATE_UNCONFIRMED: '上市日期未确认', NOT_LAUNCHED: '查询时点尚未上市',
  DATA_NOT_COVERED: '快照数据未覆盖请求范围', LAUNCH_NOT_OPEN: '查询时点未到实际开放时间',
  NO_ORDERS: '该查询范围没有可用于计算占比的订单', UNKNOWN_DIMENSION: '未识别到该配置维度',
  AMBIGUOUS_DIMENSION: '配置名称对应多个编码，请指定 config:<属性编码>',
}

function render(command: OrderQueryCommand, receipt: QueryReceipt, scope: z.infer<typeof verifiedScope>): { message: string; table?: ReplyTable } {
  if (command.job === 'launch-lock-summary') {
    const result = launchResult.parse(receipt.result)
    const window = launchScope.parse(receipt.scope).time_window
    if ((command.params.as_of && result.requested_as_of !== command.params.as_of) || command.params.generation !== result.generation || scope.filters.generation !== result.generation ||
        result.retention_basis !== (command.params.retention_basis ?? 'snapshot_refund_status') ||
        window.start !== result.launch_open_at || window.end !== result.lock_cutoff || scope.filters.internal_test_orders !== 'exclude') {
      throw new Error('上市回执与请求口径不一致')
    }
    const share = result.user_car_share === null
      ? result.cumulative_lock_count === 0 ? '不可计算（累计锁单为 0）' : '暂不展示（订单类型填充率低于 50%）'
      : pct(result.user_car_share)
    const title = `${result.generation} 上市累计锁单`
    const launch = `上市日 ${result.launch_date} · 开放时间 ${cnTime(result.launch_open_at)}${result.launch_open_source === 'launch_day_start_fallback' ? '（按上市日零点）' : '（首笔合格锁单）'}`
    const retention = result.retention_basis === 'refund_approval_as_of' ? '按截至统计时点的退款审批' : '按快照退款状态'
    const coverage = `订单类型填充 ${result.order_type_filled_count}/${result.cumulative_lock_count}`
    const excluded = `剔除内部测试单 ${result.test_orders_excluded} 笔`
    const cutoff = `统计截止 ${cnTime(result.lock_cutoff)} · 锁单数据截止 ${cnTime(result.lock_data_cutoff)}（北京时间）`
    const message = [
      title,
      launch,
      `累计锁单 ${result.cumulative_lock_count} · 用户车 ${result.user_car_lock_count} · 用户车占比 ${share}`,
      `留存锁单 ${result.retained_lock_count}（${retention}）`,
      coverage + ' · ' + excluded,
      cutoff,
    ].join('\n')
    return { message, table: {
      introduction: `**${title} ${result.cumulative_lock_count.toLocaleString('zh-CN')} 笔**`,
      columns: ['指标', '数值'],
      rows: [
        ['累计锁单', [{ text: result.cumulative_lock_count.toLocaleString('zh-CN'), bold: true }, { text: ' 笔' }]],
        ['用户车', [{ text: result.user_car_lock_count.toLocaleString('zh-CN') + ' 笔 · 占比 ' }, { text: share, bold: result.user_car_share !== null }]],
        ['留存锁单', [{ text: result.retained_lock_count.toLocaleString('zh-CN'), bold: true }, { text: ' 笔（' + retention + '）' }]],
      ],
      notes: [launch, cutoff, coverage, excluded],
    } }
  }
  const result = mixResult.parse(receipt.result)
  const mix = mixScope.parse(receipt.scope)
  const window = mix.time_window
  const metric = command.params.metric ?? 'locked_orders'
  if (mix.metric_definition.id !== metric || mix.metric_definition.event_field !== window.field ||
      (mix.metric_definition.retention_basis ?? null) !== (metric === 'retained_locked_orders' ? 'snapshot_refund_status' : null) ||
      window.type !== (command.params.time_window ?? 'since_launch') ||
      Object.entries(command.params).some(([field, value]) => value !== undefined && scope.filters[field] !== value) ||
      (command.params.group_by === 'power_type') !== !!result.by_power_type) {
    throw new Error('配置 Mix 回执与请求口径不一致')
  }
  const section = (r: z.infer<typeof breakdown>, title?: string): ResultTable['sections'][number] => ({
    description: [
      ...(title ? [title] : []),
      `总分母 ${r.total_orders} · 已知分母 ${r.known_orders} · 缺失 ${r.missing_orders} · 冲突 ${r.conflict_orders} · 覆盖率 ${pct(r.coverage)}`,
    ].join('\n'),
    rows: r.groups.map(g => ({ label: g.value, count: g.count, totalShare: pct(g.share_of_total), knownShare: pct(g.share_of_known) })),
  })
  const filters = ['order_type', 'power_type', 'test_drives', 'internal_test_orders'].flatMap((field, index) => {
    const value = scope.filters[field]
    return typeof value === 'string' ? [`${['订单类型', '动力', '试驾车', '内部测试单'][index]} ${value === 'include' ? '包含' : value === 'exclude' ? '排除' : value}`] : []
  })
  const introduction = [
    `${command.params.generation ?? command.params.family} · ${result.dimension}${result.attribute_code ? `（${result.attribute_code}）` : ''} · ${metricLabels[metric]}`,
    ...filters.length ? [filters.join(' · ')] : [],
  ].join('\n')
  const sections = [section(result), ...(result.by_power_type ?? []).map(group => section(group, `按动力 · ${group.power_type}`))]
  const notes = [
    `统计窗口 ${cnTime(window.start)} 至 ${cnTime(window.end_inclusive)} · 订单事件数据截止 ${cnTime(window.event_data_cutoff)}（北京时间）`,
    ...(result.config_file_mtime ? [`配置文件时间 ${cnTime(result.config_file_mtime)} · 匹配配置的订单事件截止 ${result.latest_matched_config_event_time ? cnTime(result.latest_matched_config_event_time) : '无匹配'}`] : []),
  ]
  const message = [introduction, ...sections.flatMap(({ description, rows }) => [
    description, ...rows.map(row => `• ${row.label} ${row.count} 笔 · 全量占比 ${row.totalShare} · 已知项占比 ${row.knownShare}`),
  ]), ...notes].join('\n')
  return { message, table: { introduction, sections, notes: notes.join('\n\n') } }
}

export async function executeServiceQuery(root: string, snapshot: string, command: OrderQueryCommand, signal: AbortSignal):
Promise<{ receipt: QueryReceipt; message: string; version: string; table?: ReplyTable }> {
  const argumentsChecked = queryCommand(command.job, command.params)
  if (!argumentsChecked) throw new Error('查询参数不符合 Service V1')
  const manifest = manifestSchema.parse(JSON.parse(await readFile(snapshot, 'utf8')))
  const requirements = queryRequirements(command)
  if (basename(dirname(snapshot)) !== manifest.version ||
      requirements.datasets.some(id => !Object.hasOwn(manifest.datasets, id)) ||
      requirements.definitions.some(id => !Object.hasOwn(manifest.definitions, id))) {
    throw new Error('快照版本或必需依赖缺失')
  }
  const hashes = Object.keys(manifest.definitions).sort().map(id => [id, manifest.definitions[id]!] as const)
  const rules = sha256(`{${hashes.map(([id, info]) => `${JSON.stringify(id)}: ${JSON.stringify(info.sha256)}`).join(', ')}}`)
  const module = `workspace.business_scripts.${command.job.replaceAll('-', '_')}`
  await verifyCapability(root, module.replaceAll('.', '/') + '.py')
  const processResult = await exec(join(root, '.venv/bin/python'), [
    '-B', '-m', module, '--snapshot', snapshot, '--request', JSON.stringify(argumentsChecked.params), '--definition-version', rules,
  ], { cwd: root, env: projectEnvironment(), signal, timeout: 120_000, maxBuffer: 4 * 1024 * 1024 })
    .then(result => ({ stdout: result.stdout, exitCode: 0 }), (error: { code?: number | string; stdout?: string }) => {
      if (error.code === 1 && error.stdout) return { stdout: error.stdout, exitCode: 1 }
      throw new Error('Service 查询未取得回执')
    })
  const receipt = contract.parse(JSON.parse(processResult.stdout))
  if (receipt.script !== module || receipt.command !== module || Object.keys(receipt.artifacts).length ||
      (receipt.status === 'error' ? processResult.exitCode !== 1 || !receipt.errors.length :
        processResult.exitCode !== 0 || receipt.errors.length || (receipt.status === 'partial_success') !== !!receipt.warnings.length)) {
    throw new Error('Service 查询回执版本、状态或退出码不一致')
  }
  if (receipt.status === 'error') {
    const reason = receipt.errors[0]!
    return { receipt, version: manifest.version, message: `查询未完成 · ${errorLabels[reason.code] ?? 'Service 返回查询错误'}（${reason.code}）` }
  }
  const scope = verifiedScope.parse(receipt.scope)
  if (scope.snapshot_version !== manifest.version || scope.definition_version !== rules ||
      Object.keys(scope.definition_hashes).length !== hashes.length ||
      hashes.some(([id, info]) => scope.definition_hashes[id] !== info.sha256) ||
      Object.keys(scope.inputs).length !== requirements.datasets.length ||
      requirements.datasets.some(id => scope.inputs[id]?.sha256 !== manifest.datasets[id]?.sha256 ||
        scope.inputs[id]?.size_bytes !== manifest.datasets[id]?.size_bytes)) {
    throw new Error('Service 查询回执与固定快照或规则不一致')
  }
  const { message, table } = render(command, receipt, scope)
  const warnings = receipt.warnings.map(w => `提示 · ${warningLabels[w.code] ?? w.code}`)
  const provenance = `快照 ${scope.snapshot_version} · 规则 ${rules.slice(0, 12)}`
  const withNotes = table && ('columns' in table
    ? { ...table, notes: [table.notes, ...warnings].flat().filter(Boolean), footer: provenance }
    : { ...table, notes: [table.notes, warnings.length > 1 ? warnings.map(note => '- ' + note).join('\n') : warnings[0], provenance]
      .filter(Boolean).join('\n\n') })
  return { receipt, message: [message, ...warnings, provenance].join('\n'), version: manifest.version, ...(withNotes && { table: withNotes }) }
}

/** Claim one read-only execution per Trigger and save the verified receipt for Outbox recovery. */
export class ServiceQueries {
  constructor(private readonly stateDir: string, private readonly root: () => string) {}

  async run(command: QueryCommand, triggerId: string, signal: AbortSignal, scope?: AutomotiveScope): Promise<QueryResult> {
    signal.throwIfAborted()
    const runId = `dsh-query-${sha256(triggerId).slice(0, 32)}`
    const automotive = isAutomotive(command.job) ? automotiveCommand(command.job, command.params) : undefined
    const access = automotive && await automotiveGrant(this.stateDir, automotive, scope)
    if (isAutomotive(command.job) && !access) return { runId, status: 'ACCESS_DENIED', message: '当前请求未获准使用汽车上险数据，无法回答该查询。' }
    const directory = join(this.stateDir, 'business-jobs', 'queries', runId)
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const path = join(directory, 'result.json')
    // Persist the claim separately from the atomic result. Interrupted read requests never restart implicitly.
    try { await (await open(join(directory, 'started'), 'wx', 0o600)).close() } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      const saved = await readJson<QueryResult>(path)
      if (saved && access && saved.snapshotVersion && !isAutomotiveLocalVersion(saved.snapshotVersion)) {
        return { runId, status: 'ACCESS_DENIED', message: '原查询版本不在当前授权范围内。' }
      }
      if (saved) return { ...saved, completedAt: saved.completedAt ?? (await stat(path)).mtime.toISOString() }
      return { runId, status: 'interrupted', message: '查询中断，未取得可核验回执' }
    }
    let result: QueryResult
    try {
      const root = await verifyProject(managedProjects(process.env, this.root())['mashang-service'], signal)
      const service = await serviceVersion(root, signal, !!automotive)
      const started = performance.now()
      if (automotive && access) {
        const query = await executeAutomotiveQuery(root, automotive, signal)
        result = { runId, service, ...query }
      } else if (command.job === 'order-config-mix' || command.job === 'launch-lock-summary') {
        const requirements = queryRequirements(command)
        const preparation = createDataPreparation({
          businessRoot: root, stateDir: this.stateDir, python: join(root, '.venv/bin/python'), registry: 'mashang',
          definitions: requirements.definitions.map(id => ({ id, path: `shared/schema/${id}.json` })),
        })
        const prepared = await preparation.ensure(requirements, { signal, copyOnly: true })
        if (!prepared.snapshot?.directory) throw new Error('未取得包含必需数据和口径的只读快照')
        const queryStart = performance.now()
        const queried = await executeServiceQuery(root, join(prepared.snapshot.directory, 'snapshot.json'), command, signal)
        const queryMs = Math.round(performance.now() - queryStart)
        result = { runId, status: queried.receipt.status, receipt: queried.receipt, snapshotVersion: queried.version, service,
          timingMs: { prepare: Math.round(queryStart - started), query: queryMs }, message: queried.message, ...(queried.table && { table: queried.table }) }
      } else throw new Error('未知的查询契约')
      const after = await serviceVersion(root, signal, !!automotive)
      if (after.head !== service.head || after.sourceSha256 !== service.sourceSha256) throw new Error('查询期间 Service 源码版本发生变化')
    } catch (error) {
      const detail = error instanceof z.ZodError ? 'Service 或快照回执不符合 V1' : '快照准备或 Service 执行失败'
      result = { runId, status: signal.aborted ? 'interrupted' : 'failed', message: signal.aborted ? '查询已中断' : `查询未完成 · ${detail}` }
      await writeJson(join(directory, 'failure.json'), { reason: error instanceof Error ? error.message : String(error) })
    }
    result.completedAt = new Date().toISOString()
    await writeJson(path, result)
    return result
  }
}
