import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { chmod, open, realpath } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { z } from 'zod'
import ingestSchema from '../../contracts/cpca-ingest.v1.schema.json' with { type: 'json' }
import refreshSchema from '../../contracts/cpca-refresh.v1.schema.json' with { type: 'json' }
import resolveSchema from '../../contracts/resolve-url.v1.schema.json' with { type: 'json' }
import { wechatArticleUrl } from './cpca-intent.ts'
import { CPCA_EXPORT, CPCA_INGEST, CPCA_REFRESH, KNBASE_RESOLVE } from './managed-projects.ts'

export const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

const validators = new Ajv2020({ strict: false })
const date = z.iso.date()
const dateTime = z.iso.datetime({ offset: true })
validators.addFormat('date', value => date.safeParse(value).success)
validators.addFormat('date-time', value => dateTime.safeParse(value).success)
validators.addFormat('uri', value => /^[\x21-\x7e]+$/.test(value) && !/%(?![0-9a-f]{2})/i.test(value) && URL.canParse(value))
validators.addSchema(refreshSchema, 'cpca-refresh.v1.schema.json')
const schemas = {
  [CPCA_REFRESH]: validators.getSchema('cpca-refresh.v1.schema.json')!,
  [CPCA_INGEST]: validators.compile(ingestSchema),
  [KNBASE_RESOLVE]: validators.compile(resolveSchema),
}

type Capability = keyof typeof schemas
type ReceiptError = { code: string; stage: string; message: string }
interface Receipt {
  capability_id: Capability
  request_id: string
  status: string
  error: ReceiptError | null
}
interface MarkdownArtifact {
  path: string
  format: 'markdown'
  size_bytes: number
  sha256: string
}
interface ResolvedSource {
  original_url: string
  final_url: string
  type: 'wechat' | 'web'
  title: string
  author: string | null
  publisher: string | null
  published_at: string | null
  verification: { transport: string; declared_canonical_url: string | null }
}
export interface ResolveReceipt extends Receipt {
  capability_id: typeof KNBASE_RESOLVE
  status: 'resolved' | 'failed' | 'timeout'
  source: ResolvedSource | null
  artifact: MarkdownArtifact | null
}
export interface DataReceipt extends Receipt {
  capability_id: typeof CPCA_INGEST | typeof CPCA_REFRESH
  status: 'updated' | 'no_new_data' | 'failed' | 'timeout'
  edition_before: string | null
  edition_after: string | null
  latest_edition: string | null
  data_through: string | null
  edition_count: number | null
  canonical_export_path: string | null
  sha256: string | null
  input_source?: { source_type: string; url: string | null; title: string | null; published_at: string | null }
  input_file?: { name: string; size_bytes: number; sha256: string } | null
  input_edition?: { period_end: string; period_kind: 'month_to_date' | 'month' } | null
  deferred_month_ends?: string[]
  archived_month_ends?: string[]
  latest_dataset_period?: string | null
  conflicts?: unknown[]
}
export type Article = MarkdownArtifact & { source_url: string; producer_run_id: string }

function readReceipt(stdout: string, exitCode: number, capability: Capability, requestId: string): Receipt {
  const line = stdout.replace(/\r?\n$/, '')
  if (!line || /[\r\n]/.test(line)) throw new Error('Capability 须返回单行 JSON 回执')
  const receipt = JSON.parse(line)
  if (!schemas[capability](receipt)) throw new Error('Capability 回执未通过 v1 Schema')
  const result = receipt as Receipt
  const exitCodes = { resolved: 0, updated: 0, no_new_data: 0, failed: 1, timeout: 124 }
  if (result.capability_id !== capability || result.request_id !== requestId ||
    exitCodes[result.status as keyof typeof exitCodes] !== exitCode) {
    throw new Error('Capability 回执的能力、关联编号或退出码不一致')
  }
  return result
}

export function resolveReceipt(stdout: string, exitCode: number, requestId: string): ResolveReceipt {
  return readReceipt(stdout, exitCode, KNBASE_RESOLVE, requestId) as ResolveReceipt
}

export function dataReceipt(stdout: string, exitCode: number, capability: DataReceipt['capability_id'], requestId: string): DataReceipt {
  return readReceipt(stdout, exitCode, capability, requestId) as DataReceipt
}

/** Read a regular file through the verified root, without following a final symlink or blocking on a FIFO. */
export async function readManagedFile(path: string, root: string, limit?: number): Promise<Buffer> {
  if (!path.startsWith(root + '/') || await realpath(path) !== path) throw new Error('受管产物路径越界或含符号链接')
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await handle.stat()
    if (!info.isFile() || (limit !== undefined && info.size > limit)) throw new Error('受管产物类型或大小无效')
    return await handle.readFile()
  } finally { await handle.close() }
}

export async function verifyArticle(receipt: ResolveReceipt, url: string, directory: string): Promise<Article> {
  const { source, artifact } = receipt
  if (!source || !artifact || source.original_url !== url || source.type !== 'wechat' ||
    source.verification.transport !== 'https' || wechatArticleUrl(source.final_url) !== source.final_url ||
    (source.verification.declared_canonical_url && new URL(source.verification.declared_canonical_url).origin !== new URL(source.final_url).origin)) {
    throw new Error('Knbase 回执来源与微信文章请求不一致')
  }
  const path = join(directory, artifact.path)
  const article = { ...artifact, path, source_url: source.final_url, producer_run_id: receipt.request_id }
  const bytes = await readArticle(article, directory)
  const lines = new TextDecoder('utf-8', { fatal: true }).decode(bytes).split('\n')
  const end = lines.indexOf('---', 1)
  const metadata = { title: source.title, source: source.final_url, original_source: source.original_url,
    canonical_url: source.verification.declared_canonical_url, author: source.author, publisher: source.publisher,
    published_at: source.published_at }
  const fields = new Map<string, string>()
  for (const line of lines.slice(1, end)) {
    const separator = line.indexOf(': ')
    const name = line.slice(0, separator)
    if (separator < 1 || fields.has(name)) throw new Error('Knbase Markdown 首部无效')
    fields.set(name, line.slice(separator + 2))
  }
  if (lines[0] !== '---' || end < 1 || fields.size !== 9 || fields.get('format') !== 'markdown' ||
    !dateTime.safeParse(JSON.parse(fields.get('fetched_at') ?? 'null')).success ||
    !Object.entries(metadata).every(([name, value]) => fields.has(name) && JSON.parse(fields.get(name)!) === (value ?? ''))) {
    throw new Error('Knbase Markdown 首部与回执不一致')
  }
  await chmod(path, 0o400)
  return article
}

export async function readArticle(article: Article, directory: string): Promise<Buffer> {
  const bytes = await readManagedFile(article.path, directory, 8 * 1024 * 1024)
  if (bytes.length !== article.size_bytes || digest(bytes) !== article.sha256) {
    throw new Error('Markdown 实际字节与 Knbase 回执不一致')
  }
  return bytes
}

export function assertDataReceipt(receipt: DataReceipt, article?: Article, source?: ResolvedSource | null) {
  const { edition_before, edition_after, latest_edition, data_through, status, input_source, input_file, input_edition } = receipt
  if (receipt.canonical_export_path !== CPCA_EXPORT || !edition_before || !edition_after ||
    latest_edition !== edition_after || data_through !== edition_after || edition_before > edition_after ||
    (status === 'no_new_data' && edition_before !== edition_after) ||
    (receipt.capability_id === CPCA_REFRESH && status === 'updated' && edition_before === edition_after)) {
    throw new Error('Data 回执的 Canonical 路径或期次不一致')
  }
  if (receipt.capability_id === CPCA_INGEST && (!article || !source || !input_file || !input_edition ||
    input_file.name !== basename(article.path) || input_file.size_bytes !== article.size_bytes || input_file.sha256 !== article.sha256 ||
    input_source?.source_type !== 'wechat' || input_source.url !== article.source_url || input_source.title !== source.title ||
    input_source.published_at !== source.published_at ||
    (edition_before < edition_after && (input_edition.period_end !== edition_after ||
      (input_edition.period_kind !== 'month_to_date' &&
        !(input_edition.period_kind === 'month' && /车市扫描/.test(source.title ?? ''))))))) {
    throw new Error('Data 摄入回执与已校验的 Knbase 原文或期次不一致')
  }
}
