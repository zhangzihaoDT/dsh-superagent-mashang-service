/** Feishu outbound channel: posts threaded bot replies and constructs chat deep links. */
import type { OutboundMessage } from '../core/index.ts'
import { CliError } from '../infra/commands.ts'
import { canDowngradeFeishuReply, checkShortFeishuReply } from './feishu-reply.ts'
import type { SourceContext } from './host.ts'
import type { ChannelLink, ChannelLinks } from './kind.ts'
import { feishuTriggerId } from './feishu-trigger.ts'

/** Feishu or Lark AppLink that opens a chat; used when the message's own link was not delivered with the event. */
export const feishuChatLink = (brand: 'feishu' | 'lark', chatId: string): string =>
  `https://applink.${brand === 'lark' ? 'larksuite.com' : 'feishu.cn'}/client/chat/open?openChatId=${encodeURIComponent(chatId)}`
/**
 * True when Feishu permanently rejects a reply because the target message was recalled, withdrawn, or not found.
 * Only a Feishu response carrying one of these error codes means the target message is gone; timeouts or crashes do not.
 */
const gone = (error: unknown): boolean => error instanceof CliError && error.code !== undefined && (error.code === 230011
  || /withdrawn/i.test(error.message) || (Math.floor(error.code / 100) === 2300 && /not found/i.test(error.message)))
/** Delivers a Feishu message using a flat p2p send or the existing reply-in-topic path. */
export async function sendFeishu(host: Pick<SourceContext, 'commands'>, message: OutboundMessage): Promise<'sent' | 'gone'> {
  const { chatId, messageId, direct, threaded } = message.channel.address
  if (!messageId) throw new Error('Missing Feishu reply target')
  const standalone = direct === 'true' && threaded === 'false'
  if (standalone && !chatId) throw new Error('Missing Feishu chat target')
  const payload = message.feishuReply
  const reply = standalone
    ? ['im', '+messages-send', '--chat-id', chatId!]
    : ['im', '+messages-reply', '--message-id', messageId, '--reply-in-thread']
  const largeStandalonePayload = standalone && payload?.msg_type === 'text'
    && Buffer.byteLength(payload.content, 'utf8') > 100 * 1024
  try {
    if (!payload) {
      checkShortFeishuReply(message)
      if (standalone && Buffer.byteLength(message.text, 'utf8') > 100 * 1024) {
        await host.commands.lark(['api', 'POST', '/open-apis/im/v1/messages?receive_id_type=chat_id', '--data', '-'],
          undefined, JSON.stringify({ receive_id: chatId, msg_type: 'text', content: JSON.stringify({ text: message.text }), uuid: message.id }))
      } else {
        await host.commands.lark([...reply, standalone ? '--text' : '--markdown', message.text, '--idempotency-key', message.id])
      }
    } else if (payload.msg_type === 'text') {
      // Linux limits individual argv entries to 128 KiB. Send large text bodies via stdin.
      if (standalone && largeStandalonePayload) {
        await host.commands.lark(['api', 'POST', '/open-apis/im/v1/messages?receive_id_type=chat_id', '--data', '-'],
          undefined, JSON.stringify({ receive_id: chatId, msg_type: payload.msg_type, content: payload.content, uuid: payload.uuid }))
      } else if (standalone) {
        await host.commands.lark([...reply, '--msg-type', payload.msg_type, '--content', payload.content, '--idempotency-key', payload.uuid])
      } else {
        await host.commands.lark(['api', 'POST', `/open-apis/im/v1/messages/${encodeURIComponent(messageId)}/reply`, '--data', '-'],
          undefined, JSON.stringify(payload))
      }
    } else {
      await host.commands.lark([...reply, '--msg-type', payload.msg_type, '--content', payload.content, '--idempotency-key', payload.uuid])
    }
  }
  catch (error) {
    if (payload && canDowngradeFeishuReply(payload, error)) throw error
    if (gone(error)) return 'gone'
    throw error
  }
  return 'sent'
}
/** Fallback chat link on the bot's brand; the message's own deep link on its Trigger is preferred when available. */
export const feishuLink = (address: Record<string, string>, links: ChannelLinks): ChannelLink => ({
  url: feishuChatLink(links.feishu?.brand ?? 'feishu', address.chatId ?? ''), label: { zh: '飞书消息', en: 'Feishu message' },
  ...address.messageId ? { triggerId: feishuTriggerId(address.messageId) } : {},
})
