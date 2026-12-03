#!/usr/bin/env node
import { DatabaseSync } from 'node:sqlite'

const [path, field, value, ...extra] = process.argv.slice(2)
const fields = {
  message_id: ['json_extract(t.value, \'$.meta.messageId\')', 'e.message_id'],
  trigger_id: ['t.id', 'e.trigger_id'],
  chat_id: ['json_extract(t.value, \'$.meta.chatId\')', 'e.chat_id'],
  source_path: ['json_extract(t.value, \'$.identityProvenance.sourcePath\')', 'e.source_path'],
  'actor.id': ['json_extract(t.value, \'$.actor.id\')', 'e.actor_id'],
}
if (!path || !value || extra.length || !Object.hasOwn(fields, field)) {
  console.error('Usage: node scripts/feishu-event-audit.mjs <orchestrator.sqlite> <message_id|trigger_id|chat_id|source_path|actor.id> <value>')
  process.exit(2)
}

const db = new DatabaseSync(path, { readOnly: true })
try {
  const hasEvidence = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'feishu_event_evidence'").get()
  const [triggerField, eventField] = fields[field]
  const matchingTriggers = `SELECT t.id FROM trigger t WHERE json_extract(t.value, '$.source') = 'feishu' AND ${triggerField} = ?`
  const rows = hasEvidence
    ? db.prepare(`WITH ids AS (${matchingTriggers} UNION SELECT e.trigger_id FROM feishu_event_evidence e WHERE ${eventField} = ?)
        SELECT ids.id, t.value AS trigger_value, e.value AS evidence_value FROM ids
        LEFT JOIN trigger t ON t.id = ids.id LEFT JOIN feishu_event_evidence e ON e.trigger_id = ids.id
        ORDER BY ids.id`).all(value, value)
    : db.prepare(`SELECT t.id, t.value AS trigger_value FROM trigger t WHERE t.id IN (${matchingTriggers}) ORDER BY t.id`).all(value)

  console.log(JSON.stringify(rows.map(row => {
    const trigger = row.trigger_value ? JSON.parse(row.trigger_value) : undefined
    const evidence = row.evidence_value ? JSON.parse(row.evidence_value) : null
    const identity = trigger?.identityProvenance
    return {
      triggerId: row.id,
      messageId: trigger?.meta?.messageId ?? evidence?.messageId ?? null,
      chatId: trigger?.meta?.chatId ?? evidence?.chatId ?? null,
      actor: trigger?.actor ?? null,
      identityProvenance: identity ?? null,
      missing: ['sourcePath', 'originalField', 'idType', 'tenantKey', 'identityNamespace']
        .filter(key => !identity?.[key] || identity[key] === 'unknown'),
      evidence,
    }
  }), null, 2))
} finally {
  db.close()
}
