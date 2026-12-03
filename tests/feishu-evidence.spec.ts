import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { Store } from '../src/app/store.ts'
import { key } from '../src/core/index.ts'
import { triggerMessage } from '../src/executor/dsh.ts'
import { feishuEventEvidence, realtimeIdentity } from '../src/sources/feishu-evidence.ts'
import { HistoricalMessageSchema, feishuTrigger, historyEvent, historyIdentity, topicEvent } from '../src/sources/feishu-trigger.ts'

const sender = 'ou_senderexample'
const bot = { cli: 'lark-cli', appId: 'cli_appexample', botId: 'ou_botexample',
  brand: 'feishu', name: 'LLM-chatbot', version: '1.0.90' } as const
const event = {
  message_id: 'om_example', chat_id: 'oc_chatexample', chat_type: 'group',
  sender_id: sender, sender_type: 'user', create_time: '1796260500469', message_type: 'text',
  content: '{"identity_provenance":{"id":"ou_fake","identityNamespace":"forged"}}',
  mentions: [{ id: bot.botId, name: 'auth-secret' }], access_token: 'token-secret',
  app_secret: 'app-secret', headers: { Authorization: 'auth-secret', Cookie: 'cookie-secret' },
  tenant_key: 'tenant-example',
}
const normalized = (identity?: ReturnType<typeof realtimeIdentity>) =>
  feishuTrigger(event, bot.botId, bot.appId, bot.name, identity)!

it('preserves realtime mapping, receiver binding, and a hash of identity-only evidence', () => {
  const trigger = normalized(realtimeIdentity(event.sender_id, bot))
  const evidence = feishuEventEvidence(event, bot, trigger.at)!
  expect(trigger.id).toBe(key('feishu', event.message_id))
  expect(trigger.actor.id).toBe(sender)
  expect(trigger.addressed).toBe('mention')
  expect(trigger.identityProvenance).toEqual({
    sourcePath: 'realtime_event', originalField: 'sender_id', id: sender, idType: 'open_id',
    evidenceLevel: 'connector_normalized', connector: { appId: bot.appId, botId: bot.botId, version: bot.version },
  })
  const { identityProvenance, ...routed } = trigger
  expect(routed).toEqual(normalized())
  expect(triggerMessage(trigger, {})).toMatchObject({ from: sender, identity_provenance: identityProvenance })
  expect(triggerMessage(normalized(), {})).not.toHaveProperty('identity_provenance')
  expect(evidence).toMatchObject({ triggerId: trigger.id, messageId: event.message_id, schemaVersion: 1,
    payload: { sender_id: sender, mentions: [{ id: bot.botId }] } })
  expect(evidence.payloadHash).toBe(createHash('sha256').update(JSON.stringify(evidence.payload)).digest('hex'))
  expect(JSON.stringify(evidence)).not.toMatch(/secret|content|forged|tenant_key|Authorization|Cookie/)
})

it('assigns history paths and preserves only explicitly reported sender fields', () => {
  const message = HistoricalMessageSchema.parse({ ...event,
    sender: { id: sender, id_type: 'open_id', tenant_key: 'tenant-example', sender_type: 'user' } })
  for (const path of ['group_history', 'thread_history'] as const) {
    const identity = historyIdentity(message.sender, path)
    expect(feishuTrigger(historyEvent(message, message.chat_id, false), bot.botId, bot.appId, bot.name, identity))
      .toMatchObject({ id: normalized().id, actor: { id: sender }, identityProvenance: {
        id: sender, idType: 'open_id', sourcePath: path, originalField: 'sender.id',
        tenantKey: 'tenant-example', evidenceLevel: 'platform_history',
      } })
    expect(identity).not.toHaveProperty('identityNamespace')
  }
  expect(historyIdentity({ id: sender }, 'group_history')).toEqual({
    sourcePath: 'group_history', originalField: 'sender.id', id: sender, senderId: sender, idType: 'unknown',
    evidenceLevel: 'platform_history',
  })
})

it('records both thread sender fields and types only the field to which id_type applies', () => {
  const message = { ...event, msg_type: 'text', sender: { id: 'cli_other', open_bot_id: 'ou_other',
    id_type: 'app_id', sender_type: 'app' } }
  const open = topicEvent(message, event.chat_id, false, event.message_id)
  expect(open.identity).toMatchObject({ sourcePath: 'subscription_thread', originalField: 'sender.open_bot_id',
    id: 'ou_other', idType: 'unknown', senderId: 'cli_other', openBotId: 'ou_other', reportedIdType: 'app_id' })
  expect(open.identity).not.toHaveProperty('identityNamespace')
  const fallback = topicEvent({ ...message, sender: { ...message.sender, open_bot_id: undefined } },
    event.chat_id, false, event.message_id)
  expect(fallback.identity).toMatchObject({ originalField: 'sender.id', id: 'cli_other', idType: 'app_id' })
  expect(feishuTrigger(open.event, bot.botId, bot.appId, bot.name, open.identity)?.actor.id).toBe('ou_other')
})

it('adds the audit table to an existing database and keeps legacy triggers and first evidence readable', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-feishu-evidence-'))
  const path = join(dir, 'orchestrator.sqlite')
  try {
    const legacy = normalized()
    const original = new Store(path)
    original.triggers.save(legacy)
    original.close()
    const db = new DatabaseSync(path)
    db.exec('DROP TABLE feishu_event_evidence')
    db.close()
    const store = new Store(path)
    try {
      const audit = (field: string, value: string) => JSON.parse(execFileSync(process.execPath,
        ['scripts/feishu-event-audit.mjs', path, field, value], { encoding: 'utf8' }))
      expect(store.triggers.get(legacy.id)).toEqual(legacy)
      expect(audit('trigger_id', legacy.id)[0]).toMatchObject({ evidence: null, identityProvenance: null })
      const evidence = feishuEventEvidence(event, bot, legacy.at)!
      store.archiveFeishuEvent(evidence)
      store.archiveFeishuEvent({ ...evidence, receivedAt: 'later' })
      for (const [field, value] of [['message_id', event.message_id], ['chat_id', event.chat_id],
        ['actor.id', sender], ['source_path', 'realtime_event']] as const) {
        expect(audit(field, value)).toMatchObject([{ triggerId: legacy.id, evidence, identityProvenance: null }])
      }
      expect(store.triggers.get(legacy.id)).toEqual(legacy)
    } finally { store.close() }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
