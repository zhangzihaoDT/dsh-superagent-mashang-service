/** Normalizes Feishu live events, chat history items, and topic replies into domain Triggers. */
import { z } from 'zod'
import { key, type ChannelRef, type IdentityProvenance, type Trigger } from '../core/index.ts'
import type { FeishuMessage, FeishuRef } from './feishu-read.ts'

export const SOURCE = 'feishu'
const IdType = z.enum(['open_id', 'user_id', 'union_id', 'app_id'])
type HistorySender = { id: string; id_type?: string | undefined; tenant_key?: string | undefined; app_id?: string | undefined
  identity_namespace?: string | undefined; open_bot_id?: string | undefined }

export function historyIdentity(sender: HistorySender, sourcePath: IdentityProvenance['sourcePath']): IdentityProvenance {
  const openBotId = sourcePath === 'subscription_thread' ? sender.open_bot_id : undefined
  return {
    sourcePath, originalField: openBotId === undefined ? 'sender.id' : 'sender.open_bot_id',
    id: openBotId ?? sender.id,
    idType: openBotId === undefined ? IdType.safeParse(sender.id_type).data ?? 'unknown' : 'unknown',
    evidenceLevel: sourcePath === 'subscription_thread' ? 'connector_normalized' : 'platform_history',
    senderId: sender.id,
    ...(openBotId === undefined ? {} : { openBotId }),
    ...(sender.id_type === undefined ? {} : { reportedIdType: sender.id_type }),
    ...(sender.tenant_key === undefined ? {} : { tenantKey: sender.tenant_key }),
    ...(sender.app_id === undefined ? {} : { senderAppId: sender.app_id }),
    ...(sender.identity_namespace === undefined ? {} : { identityNamespace: sender.identity_namespace }),
  }
}
/** Constructs a Feishu reply address; `direct` and `threaded` disambiguate p2p chats and existing topics. */
export const feishuChannel = (chatId: string, messageId: string, direct = false, threaded = false): ChannelRef =>
  ({ source: SOURCE, thread: `feishu:${chatId}`, address: { chatId, messageId, ...direct ? { direct: 'true' } : {},
    ...direct ? { threaded: threaded ? 'true' : 'false' } : {} } })
/** A message as the live event consumer prints it; the history and topic-page paths normalize what they read into this shape. */
const EventSchema = z.object({ message_id: z.string(), chat_id: z.string(), chat_type: z.enum(['p2p', 'group']),
  sender_id: z.string(), sender_type: z.enum(['user', 'bot']), content: z.string(), create_time: z.string(),
  mentions: z.array(z.object({ id: z.string(), key: z.string().optional(), name: z.string().optional() })).default([]),
  msg_type: z.string().optional(), message_type: z.string().optional(),
  root_id: z.string().optional(), parent_id: z.string().optional(), thread_id: z.string().optional(), message_app_link: z.url().optional() })
export type FeishuEvent = z.infer<typeof EventSchema>
export const feishuThreadId = (chatId: string, rootId: string | undefined, messageId: string): string => `${chatId}:${rootId ?? messageId}`
/** Deterministic trigger ID for a Feishu message; every read path for this message produces the same ID. */
export const feishuTriggerId = (messageId: string): string => key('feishu', messageId)
export const withMentionNames = (text: string, mentions: { key?: string | undefined; name?: string | undefined }[]): string =>
  mentions.reduce((result, mention) => mention.key && mention.name ? result.replaceAll(mention.key, `@${mention.name}`) : result, text)

const attachmentOnlyTypes = /^(?:image|file|audio|media|sticker|merge_forward)$/i
function postText(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const text: string[] = []
  for (const item of value) {
    if (Array.isArray(item)) { text.push(...postText(item)); continue }
    if (!item || typeof item !== 'object') continue
    const node = item as { tag?: unknown; text?: unknown; user_name?: unknown; user_id?: unknown; content?: unknown }
    if (node.tag === 'text' && typeof node.text === 'string') text.push(node.text)
    else if (node.tag === 'a' && typeof node.text === 'string') text.push(node.text)
    else if (node.tag === 'at') text.push(`@${typeof node.user_name === 'string' ? node.user_name : typeof node.user_id === 'string' ? node.user_id : ''}`)
    else if (node.tag === 'quote' || node.tag === 'img' || node.tag === 'media' || node.tag === 'file') continue
    else if (Array.isArray(node.content)) text.push(...node.content.flatMap(paragraph => postText([paragraph])))
  }
  return text
}

/** Extract only current-message author text; never promote attachment, quote, or forwarded payloads to directives. */
function authorText(content: string, type: string | undefined): string | undefined {
  if (type && attachmentOnlyTypes.test(type)) return
  let decoded: unknown
  try { decoded = JSON.parse(content) } catch { return content.trim() ? content : undefined }
  if (typeof decoded === 'string') return decoded.trim() ? decoded : undefined
  if (!decoded || typeof decoded !== 'object') return
  const value = decoded as { text?: unknown; content?: unknown }
  if (type === 'post') {
    const paragraphs = postText(value.content)
    if (paragraphs.length) return paragraphs.join('\n')
  }
  return typeof value.text === 'string' && value.text.trim() ? value.text : undefined
}
/**
 * Parses a Feishu message timestamp into an ISO-8601 string: live events and the history API return epoch milliseconds as a
 * string, whereas topic/thread pages return a local timestamp string such as `2026-09-11 12:00`.
 */
export function feishuTime(value: string): string {
  const time = /^\d+$/.test(value) ? Number(value) : Date.parse(value)
  if (!Number.isFinite(time)) throw new Error(`Unreadable Feishu message time: ${value}`)
  return new Date(time).toISOString()
}
/** Converts a normalized Feishu event into a Trigger, returning undefined for messages sent by the bot itself. */
export function feishuTrigger(input: unknown, botId: string, botAppId: string, botName?: string, identityProvenance?: IdentityProvenance): Trigger | undefined {
  const event = EventSchema.parse(input)
  if (event.sender_id === botId || event.sender_id === botAppId) return
  const direct = event.chat_type === 'p2p'
  const mentioned = event.mentions.some(mention => mention.id === botId || mention.id === botAppId)
  const type = event.msg_type ?? event.message_type
  const forwarded = type === 'merge_forward' || /<(?:forwarded_messages|merge_forward)\b/i.test(event.content)
  const body = authorText(event.content, type)
  let structured = false
  try { const decoded: unknown = JSON.parse(event.content); structured = !!decoded && typeof decoded === 'object' } catch { /* Plain author text. */ }
  const visibleText = body ?? (forwarded || (type && attachmentOnlyTypes.test(type)) || structured ? '' : event.content)
  const addressedMentions = event.mentions.filter(mention => mention.id === botId || mention.id === botAppId)
  const directive = (body ?? '').trimStart()
  const leadingKey = addressedMentions.find(mention => mention.key && directive.startsWith(mention.key))?.key
  // The live CLI can expand mention tokens before emitting the text. Only a verified bot mention can supply a display prefix.
  const leadingName = addressedMentions.flatMap(mention => [mention.name, botName])
    .filter((name): name is string => !!name)
    .map(name => `@${name}`)
    .find(prefix => directive.startsWith(prefix) && /^(?:\s|$)/u.test(directive.slice(prefix.length)))
  const leadingBot = leadingKey ?? leadingName
  const taskDirectiveText = leadingBot ? directive.slice(leadingBot.length).trimStart() : undefined
  const thread = feishuThreadId(event.chat_id, event.root_id, event.message_id)
  return { id: feishuTriggerId(event.message_id), source: SOURCE, threads: [{ source: SOURCE, id: thread }],
    actor: { source: SOURCE, id: event.sender_id }, ...(identityProvenance ? { identityProvenance } : {}), human: event.sender_type === 'user',
    ...(direct ? { addressed: 'direct' as const } : mentioned ? { addressed: 'mention' as const } : {}),
    at: feishuTime(event.create_time), text: withMentionNames(visibleText, event.mentions),
    channel: feishuChannel(event.chat_id, event.message_id, direct, !!(event.root_id || event.thread_id)), ...(event.message_app_link ? { url: event.message_app_link } : {}),
    meta: { chatId: event.chat_id, messageId: event.message_id, direct, mentioned, ...(type && type !== 'text' ? { attachment: true } : {}),
      ...(body === undefined || type === undefined || type === 'text' ? {} : { authorText: withMentionNames(body, event.mentions) }),
      ...(forwarded ? { forwarded: true } : {}),
      ...(taskDirectiveText ? { taskDirectiveText } : {}), ...(event.root_id ? { rootId: event.root_id } : {}),
      ...(event.parent_id ? { parentId: event.parent_id } : {}), ...(event.thread_id ? { threadId: event.thread_id } : {}) } }
}
export const feishuParent = (trigger: Trigger): string | undefined =>
  trigger.source === SOURCE && typeof trigger.meta.parentId === 'string' ? feishuTriggerId(trigger.meta.parentId) : undefined
export function feishuRef(trigger: Trigger): FeishuRef | undefined {
  const meta = trigger.meta as { chatId?: string; messageId?: string }
  if (trigger.source !== SOURCE || !meta.chatId || !meta.messageId) return undefined
  return { triggerId: trigger.id, chatId: meta.chatId, messageId: meta.messageId, at: trigger.at }
}

/** A message from the history API; a deleted message may have no body/content. */
export const HistoricalMessageSchema = z.looseObject({
  message_id: z.string(), chat_id: z.string(), create_time: z.string(),
  root_id: z.string().optional(), parent_id: z.string().optional(), thread_id: z.string().optional(),
  deleted: z.boolean().optional(), msg_type: z.string().optional(), message_app_link: z.string().optional(),
  sender: z.looseObject({ id: z.string().default(''), sender_type: z.string(), id_type: z.string().optional().catch(undefined),
    tenant_key: z.string().optional().catch(undefined), app_id: z.string().optional().catch(undefined),
    identity_namespace: z.string().optional().catch(undefined) }),
  body: z.looseObject({ content: z.string() }).optional(),
  mentions: z.array(z.looseObject({ id: z.string(), key: z.string().optional(), name: z.string().optional() })).optional(),
})
export type HistoricalMessage = z.infer<typeof HistoricalMessageSchema>
/** One page of the history API; items are validated individually so an unreadable item is skipped alone. */
export const HistoryPageSchema = z.looseObject({
  items: z.array(z.unknown()).default([]), has_more: z.boolean().default(false), page_token: z.string().optional(),
})
export function historyText(message: HistoricalMessage): string {
  let content: unknown
  try { content = JSON.parse(message.body?.content ?? '') }
  catch { content = message.body?.content ?? '' /* Feishu also returns plain-text system messages. */ }
  const plain = content && typeof content === 'object' && 'text' in content && typeof content.text === 'string' ? content.text : undefined
  return typeof content === 'string' ? content : plain ?? JSON.stringify(content)
}
export function historyEvent(message: HistoricalMessage, chatId: string, direct: boolean): unknown {
  return { message_id: message.message_id, chat_id: chatId, chat_type: direct ? 'p2p' : 'group', create_time: message.create_time,
    sender_id: message.sender.id, sender_type: message.sender.sender_type === 'user' ? 'user' : 'bot', content: historyText(message), msg_type: message.msg_type,
    mentions: message.mentions ?? [], root_id: message.root_id, parent_id: message.parent_id, thread_id: message.thread_id,
    message_app_link: message.message_app_link }
}
/**
 * Adapts a topic-page message into the live-event schema, falling back to `root` when Feishu omits `root_id` on replies;
 * an app's message carries its bot's `open_bot_id`, and a deleted message may have no content.
 */
export function topicEvent(message: FeishuMessage, chatId: string, direct: boolean, root: string) {
  return { identity: historyIdentity(message.sender, 'subscription_thread'), event: { message_id: message.message_id, chat_id: chatId, chat_type: direct ? 'p2p' : 'group', create_time: message.create_time,
    sender_id: message.sender.open_bot_id ?? message.sender.id, sender_type: message.sender.sender_type === 'user' ? 'user' : 'bot',
    content: message.content ?? '', msg_type: message.msg_type, mentions: message.mentions ?? [], parent_id: message.parent_id, thread_id: message.thread_id,
    root_id: message.root_id ?? (message.message_id === root ? undefined : root), message_app_link: message.message_app_link } }
}
