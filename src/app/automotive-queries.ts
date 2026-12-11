import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import { automotiveCommand, automotiveLabels, type AutomotiveCommand } from './automotive-query-params.ts'
import { projectEnvironment, verifyCapability } from './managed-projects.ts'

const exec = promisify(execFile)
const actor = z.object({ source: z.string(), id: z.string() })
export type AutomotiveScope = { principal: z.infer<typeof actor>; thread: string }
const grant = z.object({
  principal: actor, thread: z.string(), jobs: z.array(z.string()),
  directory: z.string().refine(isAbsolute), manifestSha256: z.string().regex(/^[a-f0-9]{64}$/)
})
type Grant = z.infer<typeof grant>

export async function automotiveGrant(stateDir: string, command: AutomotiveCommand, scope?: AutomotiveScope) {
  if (!scope) return
  try {
    const file = join(stateDir, 'business-jobs', 'automotive-sales', 'grants.json')
    const grants = z.array(grant).parse(JSON.parse(await readFile(file, 'utf8')))
    const matches = grants.filter(g => g.principal.source === scope.principal.source && g.principal.id === scope.principal.id
      && g.thread === scope.thread && g.jobs.includes(command.job))
    if (matches.length === 1) return matches[0]
  } catch { /* An absent or invalid host grant cannot authorize a read. */ }
}

const receipt = z.object({
  job_id: z.string(), params: z.record(z.string(), z.union([z.string(), z.number()])), status: z.enum(['success', 'error']),
  scope: z.object({ time_window: z.object({ data_coverage: z.object({ end_month: z.string() }).optional() }).optional() }),
  result: z.object({
    summary: z.string().optional(), metrics: z.record(z.string(), z.unknown()).optional(),
    tables: z.array(z.object({ name: z.string(), columns: z.array(z.string()), rows: z.array(z.record(z.string(), z.unknown())) })).optional()
  }),
  warnings: z.array(z.string()), errors: z.array(z.object({ code: z.string(), message: z.string() })),
})
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

export async function executeAutomotiveQuery(root: string, access: Grant, command: AutomotiveCommand, signal: AbortSignal) {
  if (!automotiveCommand(command.job, command.params)) throw new Error('汽车销量查询参数无效')
  const manifestHash = async () => sha(await readFile(join(access.directory, 'manifest.json')))
  const versionError = { status: 'DATA_VERSION_UNVERIFIED', message: '无法核实本次获准使用的文件版本，无法回答该查询。' }
  if (await manifestHash().catch(() => '') !== access.manifestSha256) return versionError
  await verifyCapability(root, 'jobs/automotive_sales.py')
  await verifyCapability(root, '.opencode/skills/automotive-sales-query/scripts/automotive_query.py')
  await verifyCapability(root, '.opencode/skills/automotive-sales-query/scripts/query_catalog.json')
  const result = await exec(join(root, '.venv/bin/python'), ['-B', '-m', 'jobs.automotive_sales', '--job', command.job,
    '--request', JSON.stringify(command.params)], {
      cwd: root, env: { ...projectEnvironment(), MASHANG_AUTOMOTIVE_HANDOFF: access.directory },
    signal, timeout: 120_000, maxBuffer: 16 * 1024 * 1024
  }).then(r => ({ stdout: r.stdout, code: 0 }), (e: { code?: number; stdout?: string }) => {
    if (e.code === 1 && e.stdout) return { stdout: e.stdout, code: 1 }
    throw new Error('未收到汽车销量查询回执')
  })
  if (await manifestHash().catch(() => '') !== access.manifestSha256) return versionError
  const data = receipt.parse(JSON.parse(result.stdout))
  if (data.job_id !== command.job || JSON.stringify(data.params) !== JSON.stringify(command.params) ||
    (data.status === 'success' ? result.code !== 0 || data.errors.length : result.code !== 1 || !data.errors.length)) {
    throw new Error('查询回执与原请求不一致')
  }
  const coverage = data.scope.time_window?.data_coverage?.end_month
  const period = command.params.month ?? [command.params.start_month, command.params.end_month].filter(Boolean).join(' 至 ')
  const title = [automotiveLabels[command.job], command.params.brand, command.params.model, period].filter(Boolean).join(' · ')
  const cutoff = coverage ? '已核验数据截至 ' + coverage : ''
  const snapshotVersion = access.manifestSha256
  if (data.status === 'error') {
    const error = data.errors[0]!
    const detail = error.code === 'DATA_NOT_AVAILABLE' ? '已核验版本缺少请求月份的数据。' : error.message
    return { status: error.code, snapshotVersion, message: [title, detail, cutoff, error.code].filter(Boolean).join('\n') }
  }
  const table = data.result.tables?.[0]
  if (!table || table.name !== command.job.slice(5).replaceAll('-', '_')) throw new Error('缺少查询结果表')
  const columns = command.job === 'auto-dataset-status' ? ['table_name', 'date_min', 'date_max', 'month_count'] : table.columns
  const rows = table.rows.map(row => columns.map(col => String(row[col] ?? '—')).join(' | '))
  const metrics = Object.entries(data.result.metrics ?? {}).filter(([, v]) => typeof v === 'number' || v === null)
    .map(([k, v]) => k + ' = ' + (v ?? '无基数')).join(' · ')
  return {
    status: 'success', snapshotVersion, message: [title, data.result.summary, metrics, columns.join(' | '),
      ...rows, cutoff, ...data.warnings].filter(Boolean).join('\n')
  }
}
