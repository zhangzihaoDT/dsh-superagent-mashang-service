import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { Effects } from '../src/app/effects.ts'
import { Outbox } from '../src/app/outbox.ts'
import { Store } from '../src/app/store.ts'
import type { OutboundMessage, ResultTable } from '../src/core/index.ts'
import { CliError, Commands } from '../src/infra/commands.ts'
import { HealthBoard } from '../src/infra/health.ts'
import { SettingsSchema } from '../src/policy.ts'
import { feishuKind } from '../src/sources/feishu.ts'
import { feishuChannel } from '../src/sources/feishu-trigger.ts'
import { FeishuReplyTooLarge, prepareFeishuReply } from '../src/sources/feishu-reply.ts'
import { sendFeishu } from '../src/sources/feishu-channel.ts'
import { SourceRegistry } from '../src/sources/registry.ts'
import { testDeployment } from './fixtures/deployment.ts'

const result: OutboundMessage = { id: 'mix', kind: 'reply', purpose: 'business-result',
  channel: feishuChannel('oc_chat', 'om_source', true),
  text: '配置 Mix\n\n增程 12 笔\n\n数据截止 · 运行编号 query-run' }
const section = { description: '覆盖率 100%', rows: [{ label: '配置 | A', count: 12, totalShare: '100%', knownShare: '100%' }] }
const table: ResultTable = { introduction: '## 配置 Mix\n\n仅统计用户车', sections: [section, { ...section, description: '按动力 · 增程' }],
  notes: '数据截止 · 运行编号 query-run' }

it('uses actual double-serialized UTF-8 size at the rich and plain limits', () => {
  const text = '中🙂"\\\n'.repeat(500)
  const post = prepareFeishuReply({ ...result, text })!
  expect(post.msg_type).toBe('post')
  const remainingRich = 28 * 1024 - Buffer.byteLength(JSON.stringify(post))
  expect(prepareFeishuReply({ ...result, text: text + 'a'.repeat(remainingRich) })?.msg_type).toBe('post')
  expect(prepareFeishuReply({ ...result, text: text + 'a'.repeat(remainingRich) + 'a' })?.msg_type).toBe('text')

  const plainText = text.repeat(10)
  const plain = prepareFeishuReply({ ...result, text: plainText })!
  expect(plain.msg_type).toBe('text')
  expect(JSON.parse(plain.content).text).toBe(plainText)
  const remainingText = 140 * 1024 - Buffer.byteLength(JSON.stringify(plain))
  expect(prepareFeishuReply({ ...result, text: plainText + 'a'.repeat(remainingText) })?.msg_type).toBe('text')
  expect(() => prepareFeishuReply({ ...result, text: plainText + 'a'.repeat(remainingText) + 'a' })).toThrow(FeishuReplyTooLarge)
})

it('falls back to Markdown with all rows when a card exceeds its table budget', () => {
  const sections = Array.from({ length: 6 }, (_, index) => ({ ...section,
    rows: [{ ...section.rows[0]!, label: `配置 | ${index}` }] }))
  const reply = prepareFeishuReply({ ...result, table: { ...table, sections } })!
  expect(reply.msg_type).toBe('post')
  const text = JSON.parse(reply.content).zh_cn.content[0][0].text
  for (let index = 0; index < 6; index++) expect(text).toContain(`| 配置 \\| ${index} | 12 | 100% | 100% |`)
  expect(text).toContain(table.notes)
})

it('renders structured cells and preserves the full result in both fallbacks', () => {
  const reply = { ...result, table: {
    introduction: '奕境 X9 近期上险量',
    columns: ['月份', '上险量'],
    rows: [
      ['2026-10', [{ text: '2,600', bold: true }, { text: ' 辆\n（上险口径）' }]],
      ['2026-09', '302 辆'],
    ],
    notes: ['来源 TP&MIX-ways', '数据截至 2026-10'],
  } } satisfies OutboundMessage
  const card = prepareFeishuReply(reply)!
  expect(card.msg_type).toBe('interactive')
  const [, nativeTable, notes] = JSON.parse(card.content).body.elements
  expect(nativeTable).toMatchObject({ tag: 'table', row_height: 'auto', page_size: 2,
    columns: [{ display_name: '月份', data_type: 'text' }, { display_name: '上险量', data_type: 'markdown' }],
    rows: [{ col_0: '2026-10', col_1: '**2,600** 辆<br>（上险口径）' }, { col_0: '2026-09', col_1: '302 辆' }] })
  expect(notes.content).toBe('- 来源 TP&amp;MIX-ways\n- 数据截至 2026-10')

  const post = prepareFeishuReply(reply, 'interactive')!
  expect(JSON.parse(post.content).zh_cn.content[0][0].text).toContain('| 2026-10 | **2,600** 辆 （上险口径） |')
  const plain = prepareFeishuReply(reply, 'post')!
  expect(JSON.parse(plain.content).text).toBe('奕境 X9 近期上险量\n\n' +
    '• 月份 2026-10 · 上险量 2,600 辆\n（上险口径）\n• 月份 2026-09 · 上险量 302 辆\n\n' +
    '• 来源 TP&MIX-ways\n• 数据截至 2026-10')
})

it('keeps numeric cells and all rows when a native table paginates', () => {
  const many = { ...table, sections: [{ ...section, rows: Array.from({ length: 11 }, () => section.rows[0]!) }] }
  const reply = prepareFeishuReply({ ...result, table: many })!
  const nativeTable = JSON.parse(reply.content).body.elements[2]
  expect(nativeTable).toMatchObject({ page_size: 10, row_height: 'auto', rows: many.sections[0]!.rows })
  expect(nativeTable.columns[1].data_type).toBe('number')
})

it('preserves lists where the answer uses them and keeps prose notes as prose', () => {
  const points = '- 10 月上险 2,600 辆\n- 9 月上险 302 辆'
  const post = prepareFeishuReply({ ...result, text: points })!
  expect(JSON.parse(post.content).zh_cn.content[0][0].text).toBe(points)

  const card = prepareFeishuReply({ ...result, table: {
    introduction: points,
    columns: ['月份', '上险量'],
    rows: [['2026-10', 2600], ['2026-09', 302]],
    notes: '按月度上险统计，数据截至 2026-10。',
    footer: '运行编号 query-run',
  } })!
  const [intro, nativeTable, note, footer] = JSON.parse(card.content).body.elements
  expect(intro.content).toBe(points)
  expect(nativeTable.tag).toBe('table')
  expect(note.content).toBe('按月度上险统计，数据截至 2026-10。')
  expect(footer.content).toBe('运行编号 query-run')
})

it('persists a downgrade across restart, retries ambiguous failures without changing format, and drops a recalled target', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'feishu-reply-'))
  const path = join(directory, 'store.sqlite')
  let clock = Date.now()
  let store = new Store(path)
  const sources = new SourceRegistry(() => SettingsSchema.parse({ sources: { feishu: { enabled: true, config: { directMessages: true } } } }))
  sources.register(feishuKind)
  const commands = new Commands(() => testDeployment(), {}, new AbortController().signal)
  const lark = vi.spyOn(commands, 'lark')
  const start = () => {
    const effects = new Effects(store, new HealthBoard(), () => clock)
    const outbox = new Outbox({ store, effects, sources, commands, paused: () => false })
    effects.start()
    return outbox
  }
  try {
    let outbox = start()
    lark.mockRejectedValueOnce(new CliError('Invalid card content', 230099))
      .mockRejectedValueOnce(new CliError('lark-cli timed out'))
    outbox.send({ ...result, table })
    await outbox.sent()
    expect(lark).toHaveBeenCalledTimes(2)
    const card = JSON.parse(lark.mock.calls[0]![0][lark.mock.calls[0]![0].indexOf('--content') + 1]!)
    expect(card.body.elements.filter((item: { tag: string }) => item.tag === 'table')).toHaveLength(2)
    expect(card.body.elements[2]).toMatchObject({ tag: 'table', page_size: 1, rows: section.rows })
    expect(store.receipts.get(result.id)).toMatchObject({ status: 'pending', feishuReply: { msg_type: 'post' } })

    const timedOut = lark.mock.calls[1]
    store.close()
    store = new Store(path)
    clock += 5000
    lark.mockRejectedValueOnce(new CliError('Message content length exceeds limit', 230025)).mockResolvedValueOnce({})
    outbox = start()
    await outbox.sent()
    expect(lark.mock.calls[2]).toEqual(timedOut)
    const [args] = lark.mock.calls[3]!
    expect(args).toEqual(expect.arrayContaining(['im', '+messages-send', '--chat-id', 'oc_chat', '--msg-type', 'text']))
    expect(args).not.toContain('--reply-in-thread')
    expect(JSON.parse(args[args.indexOf('--content') + 1]!)).toMatchObject({ text: result.text })
    expect(store.receipts.get(result.id)?.status).toBe('sent')

    lark.mockRejectedValueOnce(new CliError('Target withdrawn', 230011))
    outbox.send({ ...result, id: 'recalled' })
    await outbox.sent()
    expect(store.receipts.get('recalled')).toMatchObject({ status: 'dropped', dropped: { reason: 'channelGone' } })
    expect(lark).toHaveBeenCalledTimes(5)
  } finally {
    store.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

it('sends oversized standalone DM payloads through the messages API with their persisted idempotency key', async () => {
  const lark = vi.fn().mockResolvedValue({})
  const text = 'message body '.repeat(9000)
  const payload = { msg_type: 'text' as const, content: JSON.stringify({ text }), reply_in_thread: false, uuid: 'dm-idempotency' }
  await sendFeishu({ commands: { lark } } as never, { ...result, text, feishuReply: payload })
  expect(lark).toHaveBeenCalledWith(
    ['api', 'POST', '/open-apis/im/v1/messages?receive_id_type=chat_id', '--data', '-'],
    undefined,
    JSON.stringify({ receive_id: 'oc_chat', msg_type: 'text', content: payload.content, uuid: payload.uuid }),
  )
})

it('keeps legacy replies, acknowledgements and attention on the short-message path', () => {
  const long = '实际结果。 detailed result. '.repeat(101)
  const legacy = { ...result, purpose: undefined }
  expect(prepareFeishuReply({ ...legacy, businessJobResult: true, text: long })).toBeUndefined()
  expect(prepareFeishuReply({ ...legacy, text: '收到。', kind: 'acknowledgement' })).toBeUndefined()
  expect(() => prepareFeishuReply({ ...legacy, kind: 'acknowledgement', text: long })).toThrow('maximum is 100')
  expect(() => prepareFeishuReply({ ...result, purpose: 'attention', text: long })).toThrow('maximum is 100')
})

it('marks p2p messages as flat except when their source already belongs to a topic', () => {
  const flat = prepareFeishuReply(result)!
  const topic = prepareFeishuReply({ ...result, channel: feishuChannel('oc_chat', 'om_topic', true, true) })!
  const group = prepareFeishuReply({ ...result, channel: feishuChannel('oc_group', 'om_group') })!
  expect(flat.reply_in_thread).toBe(false)
  expect(topic.reply_in_thread).toBe(true)
  expect(group.reply_in_thread).toBe(true)
})
