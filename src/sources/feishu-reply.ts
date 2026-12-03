import { key, type FeishuReplyPayload, type OutboundMessage, type ResultTable } from '../core/index.ts'
import { CliError } from '../infra/commands.ts'
import { checkedImText } from '../infra/text.ts'

const RICH_BYTES = 28 * 1024
const TEXT_BYTES = 140 * 1024
const columns = [
  { name: 'label', display_name: '配置项', data_type: 'text', width: 'auto' },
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
  return { msg_type: type, content: JSON.stringify(value), reply_in_thread: true, uuid: key(message.id, type) }
}

function fits(reply: FeishuReplyPayload, budget: number): boolean {
  return Buffer.byteLength(JSON.stringify(reply), 'utf8') <= budget
}

function card(table: ResultTable): object | undefined {
  const populated = table.sections.filter(section => section.rows.length > 0)
  if (!populated.length || populated.length > 5 || populated.some(section => section.rows.length > 100) || table.sections.length > 98) return
  const markdown = (content: string) => ({ tag: 'markdown', content })
  return { schema: '2.0', config: { update_multi: true }, body: { elements: [
    markdown(table.introduction),
    ...table.sections.flatMap(({ description, rows }) => [
      markdown(description),
      ...(rows.length ? [{ tag: 'table', page_size: Math.min(10, rows.length), columns, rows }] : []),
    ]),
    markdown(table.notes),
  ] } }
}

const escapeCell = (value: string) => value.replace(/[&<>]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[char]!)
  .replace(/[\\|`*_[\]~]/g, '\\$&').replace(/\r\n|\r|\n/g, ' ')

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
  const plain = payload(message, 'text', { text: message.text })
  if (!fits(plain, TEXT_BYTES)) throw new FeishuReplyTooLarge()
  if (!after && message.table) {
    const body = card(message.table)
    if (body) {
      const interactive = payload(message, 'interactive', body)
      if (fits(interactive, RICH_BYTES)) return interactive
    }
  }
  if (after !== 'post') {
    const markdown = message.table ? tableMarkdown(message.table) : message.text
    const post = payload(message, 'post', { zh_cn: { content: [[{ tag: 'md', text: markdown }]] } })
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
