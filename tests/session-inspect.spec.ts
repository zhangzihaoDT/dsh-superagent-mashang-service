import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'

const SCRIPT = resolve('scripts/dsh-session-inspect.mjs')
const temporary: string[] = []
const createHome = () => {
  const home = mkdtempSync(join(tmpdir(), 'dsh-session-inspect-'))
  temporary.push(home)
  mkdirSync(join(home, 'state', 'superagent'), { recursive: true })
  mkdirSync(join(home, 'sessions', 'workspace-root'), { recursive: true })
  const databasePath = join(home, 'state', 'superagent', 'orchestrator.sqlite')
  const db = new DatabaseSync(databasePath)
  db.exec('CREATE TABLE ticket (id TEXT PRIMARY KEY, value TEXT NOT NULL)')
  const ticket = {
    id: 'ticket-1',
    title: 'Inspect the Session',
    createdAt: '2026-12-10T01:00:00.000Z',
    updatedAt: '2026-12-10T01:10:00.000Z',
    origin: { triggerId: 'trigger-1' },
    execution: { name: 'inspect-session', directory: '/work/inspect-session', assignment: 'Find the issue.' },
    assignments: [{ id: 'assignment-1', state: 'ended', createdAt: '2026-12-10T01:00:00.000Z',
      startedAt: '2026-12-10T01:00:01.000Z', endedAt: '2026-12-10T01:10:00.000Z',
      report: { state: 'ready', summary: 'Inspection completed.', at: '2026-12-10T01:10:00.000Z' } }],
  }
  db.prepare('INSERT INTO ticket (id, value) VALUES (?, ?)').run(ticket.id, JSON.stringify(ticket))
  db.close()
  return { home, databasePath, sessionPath: join(home, 'sessions', 'workspace-root', 'worker-ticket-1') }
}

const event = (type: string, data: unknown, seq: number) => JSON.stringify({ type, seq, time: `2026-12-10T01:00:${String(seq).padStart(2, '0')}.000Z`, data })
const sessionLog = (sessionPath: string) => {
  mkdirSync(sessionPath, { recursive: true })
  const lines = [
    JSON.stringify({ type: 'session', version: 4, id: 'worker-ticket-1', cwd: '/work/inspect-session' }),
    event('system/message', { role: 'system', content: [{ type: 'text', text: 'System instructions' }] }, 0),
    event('user/message', { role: 'user', content: [{ type: 'text', text: 'Please inspect this.' }] }, 1),
    event('assistant/message', { message: { role: 'assistant', content: [
      { type: 'reasoning', text: 'private reasoning' }, { type: 'text', text: 'I found the cause.' },
    ] } }, 2),
    event('tool/call', { name: 'read', arguments: { path: 'src/file.ts' } }, 3),
    event('tool/result', { message: { role: 'tool', content: [{ type: 'text', text: 'File contents' }] } }, 4),
  ]
  const path = join(sessionPath, 'session.v4.jsonl')
  writeFileSync(path, `${lines.join('\n')}\n`)
  return path
}

function run(home: string, ...args: string[]) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env: { ...process.env, DSH_HOME: home } })
}

describe('dsh-session-inspect', () => {
  afterEach(() => {
    for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true })
  })

  it('reads ticket metadata and a projected transcript page without exposing reasoning', () => {
    const { home, databasePath, sessionPath } = createHome()
    sessionLog(sessionPath)
    const before = readFileSync(databasePath)

    const result = run(home, 'ticket-1', '--offset', '1', '--limit', '2')

    expect(result.status).toBe(0)
    const value = JSON.parse(result.stdout)
    expect(value.ticket).toMatchObject({
      id: 'ticket-1', title: 'Inspect the Session', origin_trigger_id: 'trigger-1',
      execution: { assignment: 'Find the issue.' },
      assignments: [{ id: 'assignment-1', report: { state: 'ready', summary: 'Inspection completed.' } }],
    })
    expect(value.session).toMatchObject({
      session_id: 'worker-ticket-1', found: true, format_version: 4, event_count: 5, message_count: 3,
      offset: 1, limit: 2, next_offset: null,
    })
    expect(value.session.messages).toEqual([
      { event_index: 2, type: 'assistant/message', message: { role: 'assistant', content: [{ type: 'text', text: 'I found the cause.' }] } },
      { event_index: 4, type: 'tool/result', message: { role: 'tool', content: [{ type: 'text', text: 'File contents' }] } },
    ])
    expect(result.stdout).not.toContain('private reasoning')
    expect(readFileSync(databasePath)).toEqual(before)
  })

  it('returns ticket metadata when its Worker Session log is absent', () => {
    const { home } = createHome()
    const result = run(home, 'ticket-1')

    expect(result.status).toBe(0)
    expect(JSON.parse(result.stdout).session).toMatchObject({
      session_id: 'worker-ticket-1', found: false, reason: 'session-not-found', messages: [], next_offset: null,
    })
  })

  it('fails clearly for unknown tickets and invalid page sizes', () => {
    const { home } = createHome()

    const missing = run(home, 'missing')
    expect(missing.status).toBe(1)
    expect(missing.stderr).toContain('Ticket not found: missing')

    const invalid = run(home, 'ticket-1', '--limit', '501')
    expect(invalid.status).toBe(2)
    expect(invalid.stderr).toContain('--limit must be between 1 and 500')
  })

  it('requires an explicit database when the DSH home has multiple profiles', () => {
    const { home } = createHome()
    const otherProfile = join(home, 'state', 'other')
    mkdirSync(otherProfile, { recursive: true })
    writeFileSync(join(otherProfile, 'orchestrator.sqlite'), '')

    const result = run(home, 'ticket-1')

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Multiple orchestrator databases found')
    expect(result.stderr).toContain('--db')
  })
})
