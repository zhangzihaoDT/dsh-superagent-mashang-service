import { key, type FeishuReplyPayload, type OutboundMessage, type ReplyTable, type ResultTable,
  type StructuredResultTable, type TableCell } from '../core/index.ts'
import { CliError } from '../infra/commands.ts'
import { checkedImText } from '../infra/text.ts'

const RICH_BYTES = 28 * 1024
const TEXT_BYTES = 140 * 1024
const columns = [
  { name: 'label', display_name: '配置项', data_type: 'text', width: '36%' },
  { name: 'count', display_name: '笔数', data_type: 'number', width: 'auto' },
  { name: 'totalShare', display_name: '全量占比', data_type: 'text', width: 'auto' },
  { name: 'knownShare', display_name: '已知项占比', data_type: 'text', width: 'auto' },
]

/** The full reply cannot fit in one Feishu text message. */
export class FeishuReplyTooLarge extends Error {
  constructor() { super('飞书交付失败：完整正文超过 140 KiB 的单条消息预算。') }
}

export function checkShortFeishuReply(message: OutboundMessage): void {
  if (!message.businessJobResult) checkedImText(message.text)
}

function payload(message: OutboundMessage, type: FeishuReplyPayload['msg_type'], value: unknown): FeishuReplyPayload {
  const { direct, threaded } = message.channel.address
  return { msg_type: type, content: JSON.stringify(value), reply_in_thread: !(direct === 'true' && threaded === 'false'),
    uuid: key(message.id, type) }
}

function fits(reply: FeishuReplyPayload, budget: number): boolean {
  return Buffer.byteLength(JSON.stringify(reply), 'utf8') <= budget
}

const markdown = (content: string) => ({ tag: 'markdown', content })
const nativeTable = (columns: object[], rows: object[]) => ({
  tag: 'table', row_height: 'auto', page_size: Math.min(10, rows.length), columns, rows,
})
const lineBreaks = /\r\n?|\n/g
const escapeCell = (value: string, lineBreak = ' ') => value.replace(/[&<>]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[char]!)
  .replace(/[\\|`*_[\]~!#]/g, '\\$&').replace(lineBreaks, lineBreak)

function plainCell(cell: TableCell): string {
  return Array.isArray(cell) ? cell.map(part => part.text).join('') : String(cell)
}

function richCell(cell: TableCell, lineBreak = ' '): string {
  if (!Array.isArray(cell)) return escapeCell(String(cell), lineBreak)
  return cell.map(({ text, bold }) => {
    const escaped = escapeCell(text, lineBreak)
    return bold ? escaped.replace(/\S(?:.*\S)?/, value => '**' + value + '**') : escaped
  }).join('')
}

function formatNotes(notes: StructuredResultTable['notes'], rich: boolean): string {
  if (typeof notes === 'string') return rich ? escapeCell(notes, '\n') : notes
  return notes.map(note => rich ? '- ' + escapeCell(note) : '• ' + note).join('\n')
}

function structuredTable(table: StructuredResultTable): object {
  const fields = table.columns.map((display_name, index) => {
    const cells = table.rows.map(row => row[index]!)
    const rich = cells.some(cell => Array.isArray(cell) || (typeof cell === 'string' && /[\r\n]/.test(cell)))
    const data_type = rich ? 'markdown' : cells.every(cell => typeof cell === 'number') ? 'number' : 'text'
    const width = table.columns.length === 2 ? (index === 0 ? '32%' : '68%') : 'auto'
    return { name: 'col_' + index, display_name, data_type, width }
  })
  const rows = table.rows.map(row => Object.fromEntries(fields.map(({ name, data_type }, index) => {
    const cell = row[index]!
    return [name, data_type === 'markdown' ? richCell(cell, '<br>') : data_type === 'number' ? cell : plainCell(cell)]
  })))
  return nativeTable(fields, rows)
}

function tableElements(table: ReplyTable): object[] | undefined {
  if ('columns' in table) {
    if (!table.rows.length || table.rows.length > 100) return
    return [
      markdown(table.introduction),
      structuredTable(table),
      ...[formatNotes(table.notes, true), table.footer].filter((text): text is string => !!text).map(markdown),
    ]
  }
  const populated = table.sections.filter(section => section.rows.length > 0)
  if (!populated.length || populated.length > 5 || populated.some(section => section.rows.length > 100) || table.sections.length > 98) return
  return [
    markdown(table.introduction),
    ...table.sections.flatMap(({ description, rows }) => [markdown(description), ...(rows.length ? [nativeTable(columns, rows)] : [])]),
    markdown(table.notes),
  ]
}

function structuredText(table: StructuredResultTable, rich: boolean): string {
  const markdownRow = (cells: string[]) => '| ' + cells.join(' | ') + ' |'
  const sections = rich ? [
    [
      markdownRow(table.columns.map(label => escapeCell(label))),
      markdownRow(table.columns.map(() => '---')),
      ...table.rows.map(row => markdownRow(row.map(cell => richCell(cell)))),
    ].join('\n'),
  ] : [
    table.rows.map(row => '• ' + row.map((cell, index) => table.columns[index] + ' ' + plainCell(cell)).join(' · ')).join('\n'),
  ]
  return [table.introduction, ...sections, formatNotes(table.notes, rich), table.footer].filter(Boolean).join('\n\n')
}

function tableMarkdown(table: ResultTable): string {
  return [table.introduction, ...table.sections.map(({ description, rows }) => [
    description,
    ...(rows.length ? ['', '| 配置项 | 笔数 | 全量占比 | 已知项占比 |', '| --- | ---: | ---: | ---: |',
      ...rows.map(row => `| ${escapeCell(row.label)} | ${row.count} | ${row.totalShare} | ${row.knownShare} |`)] : []),
  ].join('\n')), table.notes].join('\n\n')
}

/** Select a transport before accepting a reply. Every rich payload has a full plain-text fallback. */
export function prepareFeishuReply(message: OutboundMessage, after?: FeishuReplyPayload['msg_type']): FeishuReplyPayload | undefined {
  if (!message.purpose || message.purpose === 'attention') {
    checkShortFeishuReply(message)
    return
  }
  const structured = message.table && 'columns' in message.table ? message.table : undefined
  const plain = payload(message, 'text', { text: structured ? structuredText(structured, false) : message.text })
  if (!fits(plain, TEXT_BYTES)) throw new FeishuReplyTooLarge()
  if (!after && message.table) {
    const elements = tableElements(message.table)
    if (elements) {
      const interactive = payload(message, 'interactive', { schema: '2.0', config: { update_multi: true }, body: { elements } })
      if (fits(interactive, RICH_BYTES)) return interactive
    }
  }
  if (after !== 'post') {
    const text = message.table
      ? 'columns' in message.table ? structuredText(message.table, true) : tableMarkdown(message.table)
      : message.text
    const post = payload(message, 'post', { zh_cn: { content: [[{ tag: 'md', text }]] } })
    if (fits(post, RICH_BYTES)) return post
  }
  return plain
}

/** Only an explicit API rejection can authorize sending a different request. */
export function canDowngradeFeishuReply(reply: FeishuReplyPayload, error: unknown): boolean {
  if (reply.msg_type === 'text' || !(error instanceof CliError)) return false
  return error.code === 230025 ||
    (reply.msg_type === 'interactive' && error.code === 230099) ||
    (error.code === 230001 && /(?:invalid|unsupported|malformed|parse|failed).*(?:content|markdown|\btag\b|msg_type)|(?:content|markdown|\btag\b|msg_type).*(?:invalid|unsupported|malformed|parse|failed)/i.test(error.message))
}
