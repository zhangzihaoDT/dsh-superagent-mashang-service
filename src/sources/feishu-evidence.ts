/** Identity evidence at the CLI boundary. Message bodies and arbitrary event fields are excluded. */
import { createHash } from 'node:crypto'
import type { IdentityProvenance } from '../core/index.ts'
import type { FeishuBot } from '../deployment.ts'
import { feishuTriggerId } from './feishu-trigger.ts'

export interface FeishuEventEvidence {
  schemaVersion: 1
  receivedAt: string
  sourcePath: 'realtime_event'
  messageId: string
  triggerId: string
  chatId: string
  actorId: string
  connector: NonNullable<IdentityProvenance['connector']>
  payload: {
    message_id: string
    chat_id: string
    sender_id: string
    sender_type?: 'user' | 'bot'
    message_type?: string
    mentions?: { id: string }[]
  }
  payloadHash: string
}

export function realtimeIdentity(id: string, bot: FeishuBot): IdentityProvenance {
  return { sourcePath: 'realtime_event', originalField: 'sender_id', id, idType: 'open_id',
    evidenceLevel: 'connector_normalized', connector: { appId: bot.appId, botId: bot.botId, ...(bot.version ? { version: bot.version } : {}) } }
}

const match = (value: unknown, pattern: RegExp): string | undefined =>
  typeof value === 'string' && pattern.test(value) ? value : undefined
const types = new Set(['text', 'post', 'image', 'file', 'audio', 'media', 'sticker', 'interactive', 'share_chat',
  'share_user', 'system', 'merge_forward', 'location', 'video', 'folder'])

export function feishuEventEvidence(input: unknown, bot: FeishuBot, receivedAt: string): FeishuEventEvidence | undefined {
  if (!input || typeof input !== 'object') return
  const event = input as Record<string, unknown>
  const messageId = match(event.message_id, /^om_[a-zA-Z0-9]{1,128}$/)
  const chatId = match(event.chat_id, /^oc_[a-zA-Z0-9]{1,128}$/)
  const actorId = match(event.sender_id, /^(ou|cli)_[a-zA-Z0-9]{1,128}$/)
  if (!messageId || !chatId || !actorId) return
  const senderType = event.sender_type
  const messageType = event.message_type ?? event.msg_type
  const mentions = Array.isArray(event.mentions) ? event.mentions.flatMap(mention => {
    const id = match(mention?.id, /^(ou|cli)_[a-zA-Z0-9]{1,128}$/)
    return id ? [{ id }] : []
  }) : undefined
  const payload: FeishuEventEvidence['payload'] = { message_id: messageId, chat_id: chatId, sender_id: actorId,
    ...(senderType === 'user' || senderType === 'bot' ? { sender_type: senderType } : {}),
    ...(typeof messageType === 'string' && types.has(messageType) ? { message_type: messageType } : {}),
    ...(mentions ? { mentions } : {}) }
  return { schemaVersion: 1, receivedAt, sourcePath: 'realtime_event', messageId, triggerId: feishuTriggerId(messageId),
    chatId, actorId, connector: { appId: bot.appId, botId: bot.botId, ...(bot.version ? { version: bot.version } : {}) }, payload,
    payloadHash: createHash('sha256').update(JSON.stringify(payload)).digest('hex') }
}
