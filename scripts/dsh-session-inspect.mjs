#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { createReadStream, realpathSync } from 'node:fs'
import { access, lstat, readdir } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'

const DEFAULT_LIMIT = 100
const MAX_LIMIT = 500
const SESSION_LOG = /^session(?:\.v(\d+))?\.jsonl(?:\.(zstd))?$/
const TRANSCRIPT_TYPES = new Set(['user/message', 'assistant/message', 'tool/result'])

const usage = `Usage: dsh-session-inspect <ticket-id> [options]

Inspect a ticket and its persisted Worker Session without modifying DSH state.

Options:
  --dsh-home <path>  DSH home (defaults to DSH_HOME, then ~/.dsh)
  --db <path>        orchestrator.sqlite path (use when DSH home has multiple profiles)
  --offset <number>  First projected transcript message (default: 0)
  --limit <number>   Projected messages to return, 1-${MAX_LIMIT} (default: ${DEFAULT_LIMIT})
  -h, --help         Show this help

Examples:
  DSH_HOME="$PWD/.artifacts/superagent-setup/dsh-home" dsh-session-inspect <ticket-id>
  dsh-session-inspect <ticket-id> --dsh-home ~/.dsh --offset 100 --limit 50`

function parseArgs(argv) {
  const parsed = { ticketId: undefined, dshHome: process.env.DSH_HOME || join(homedir(), '.dsh'),
    dbPath: undefined, offset: 0, limit: DEFAULT_LIMIT, help: false }
  const valueOptions = new Map([
    ['--dsh-home', 'dshHome'], ['--db', 'dbPath'], ['--offset', 'offset'], ['--limit', 'limit'],
  ])
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === '--help' || arg === '-h') { parsed.help = true; continue }
    const option = valueOptions.get(arg)
    if (option) {
      const value = argv[++index]
      if (!value || value.startsWith('--')) throw new Error(`${arg} needs a value`)
      if (option === 'offset' || option === 'limit') {
        if (!/^\d+$/.test(value)) throw new Error(`${arg} must be a non-negative integer`)
        const number = Number(value)
        if (!Number.isSafeInteger(number)) throw new Error(`${arg} must be a safe integer`)
        parsed[option] = number
      } else parsed[option] = value
      continue
    }
    if (arg.startsWith('-')) throw new Error(`Unknown option: ${arg}`)
    if (parsed.ticketId !== undefined) throw new Error('Provide exactly one ticket ID')
    parsed.ticketId = arg
  }
  if (parsed.help) return parsed
  if (!parsed.ticketId || parsed.ticketId.length > 256 || /[/\\\0-\x1f]/.test(parsed.ticketId)) {
    throw new Error('Provide one ticket ID without path separators or control characters')
  }
  if (parsed.limit < 1 || parsed.limit > MAX_LIMIT) throw new Error(`--limit must be between 1 and ${MAX_LIMIT}`)
  return parsed
}

async function exists(path) {
  try { await access(path); return true } catch { return false }
}

async function resolveDatabase(dshHome, explicitPath) {
  if (explicitPath) {
    const path = resolve(explicitPath)
    if (!await exists(path)) throw new Error(`Database not found: ${path}`)
    return path
  }
  const stateRoot = join(dshHome, 'state')
  let entries
  try { entries = await readdir(stateRoot, { withFileTypes: true }) }
  catch { throw new Error(`No DSH state directory found: ${stateRoot}`) }
  const candidates = []
  const direct = join(stateRoot, 'orchestrator.sqlite')
  if (await exists(direct)) candidates.push(direct)
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const candidate = join(stateRoot, entry.name, 'orchestrator.sqlite')
    if (await exists(candidate)) candidates.push(candidate)
  }
  if (candidates.length === 0) throw new Error(`No orchestrator.sqlite found under ${stateRoot}`)
  if (candidates.length > 1) {
    throw new Error(`Multiple orchestrator databases found; pass --db to choose one:\n${candidates.map(path => `  ${path}`).join('\n')}`)
  }
  return candidates[0]
}

function readTicket(dbPath, ticketId) {
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const row = db.prepare('SELECT value FROM ticket WHERE id = ?').get(ticketId)
    if (!row || typeof row.value !== 'string') throw new Error(`Ticket not found: ${ticketId}`)
    let ticket
    try { ticket = JSON.parse(row.value) } catch { throw new Error(`Ticket record is not valid JSON: ${ticketId}`) }
    return {
      id: ticket.id ?? ticketId,
      title: ticket.title ?? null,
      created_at: ticket.createdAt ?? null,
      updated_at: ticket.updatedAt ?? null,
      ended: ticket.ended ?? null,
      origin_trigger_id: ticket.origin?.triggerId ?? null,
      execution: ticket.execution ? {
        name: ticket.execution.name ?? null,
        directory: ticket.execution.directory ?? null,
        assignment: ticket.execution.assignment ?? null,
      } : null,
      assignments: Array.isArray(ticket.assignments) ? ticket.assignments.map(assignment => ({
        id: assignment.id,
        state: assignment.state,
        created_at: assignment.createdAt ?? null,
        started_at: assignment.startedAt ?? null,
        ended_at: assignment.endedAt ?? null,
        ended_reason: assignment.endedReason ?? null,
        report: assignment.report ? {
          state: assignment.report.state,
          summary: assignment.report.summary,
          at: assignment.report.at,
        } : null,
      })) : [],
    }
  } finally {
    db.close()
  }
}

async function sessionLog(dshHome, sessionId) {
  const sessionsRoot = join(dshHome, 'sessions')
  let workspaces
  try { workspaces = await readdir(sessionsRoot, { withFileTypes: true }) }
  catch { return { found: false, sessionId, reason: 'sessions-directory-not-found' } }
  const sessionDirs = []
  for (const workspace of workspaces) {
    if (!workspace.isDirectory()) continue
    const candidate = join(sessionsRoot, workspace.name, sessionId)
    try {
      if (!(await lstat(candidate)).isDirectory()) continue
      const entries = await readdir(candidate, { withFileTypes: true })
      sessionDirs.push({ path: candidate, entries })
    } catch { /* This workspace does not contain the requested Session. */ }
  }
  if (sessionDirs.length === 0) return { found: false, sessionId, reason: 'session-not-found' }
  if (sessionDirs.length > 1) throw new Error(`Session ID is present in multiple workspace directories: ${sessionId}`)

  const generations = sessionDirs[0].entries.flatMap(entry => {
    if (!entry.isFile()) return []
    const match = SESSION_LOG.exec(entry.name)
    if (!match) return []
    return [{ path: join(sessionDirs[0].path, entry.name), version: Number(match[1] ?? 0), compressed: !!match[2] }]
  }).sort((a, b) => b.version - a.version || Number(b.compressed) - Number(a.compressed))
  if (generations.length === 0) return { found: true, sessionId, reason: 'no-supported-session-log' }
  return { found: true, sessionId, ...generations[0] }
}

function projectEvent(event) {
  if (!TRANSCRIPT_TYPES.has(event?.type)) return undefined
  const message = event.type === 'user/message' ? event.data : event.data?.message
  if (!message || typeof message.role !== 'string' || !Array.isArray(message.content)) return undefined
  return { type: event.type, message: { role: message.role, content: message.content.filter(block => block?.type !== 'reasoning') } }
}

async function readSession(log, offset, limit) {
  if (!log.found || !log.path) {
    return { session_id: log.sessionId, found: log.found, ...(log.reason ? { reason: log.reason } : {}),
      event_count: 0, message_count: 0, offset, limit, messages: [], next_offset: null }
  }

  let input
  let child
  let stderr = ''
  let childClosed
  if (log.compressed) {
    child = spawn('zstd', ['-q', '-d', '-c', '--', log.path], { stdio: ['ignore', 'pipe', 'pipe'] })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', chunk => { stderr += chunk })
    childClosed = new Promise(resolveClose => {
      child.once('error', error => resolveClose({ error }))
      child.once('close', code => resolveClose({ code }))
    })
    input = child.stdout
  } else input = createReadStream(log.path)

  let eventCount = 0
  let messageCount = 0
  let lineCount = 0
  let headerSeen = false
  let malformedLine
  const messages = []
  const lines = createInterface({ input, crlfDelay: Infinity })
  for await (const line of lines) {
    lineCount++
    if (!line.trim()) continue
    let event
    try { event = JSON.parse(line) }
    catch { malformedLine ??= lineCount; continue }
    if (!headerSeen && event?.type === 'session') { headerSeen = true; continue }
    headerSeen = true
    const entry = projectEvent(event)
    if (entry) {
      if (messageCount >= offset && messages.length < limit) {
        messages.push({ event_index: eventCount, ...entry })
      }
      messageCount++
    }
    eventCount++
  }

  if (child) {
    const result = await childClosed
    if (result.error) throw new Error(`Could not read compressed Session; ensure zstd is installed: ${result.error.message}`)
    if (result.code !== 0) throw new Error(`Could not decode Session log${stderr.trim() ? `: ${stderr.trim()}` : ''}`)
  }
  if (malformedLine !== undefined) throw new Error(`Invalid JSON in Session log at line ${malformedLine}`)

  const nextOffset = offset + messages.length < messageCount ? offset + messages.length : null
  return {
    session_id: log.sessionId,
    found: true,
    file: log.path,
    format_version: log.version || null,
    event_count: eventCount,
    message_count: messageCount,
    offset,
    limit,
    messages,
    next_offset: nextOffset,
  }
}

export async function inspectTicket({ ticketId, dshHome, dbPath, offset = 0, limit = DEFAULT_LIMIT }) {
  const home = resolve(dshHome || process.env.DSH_HOME || join(homedir(), '.dsh'))
  const database = await resolveDatabase(home, dbPath)
  const ticket = readTicket(database, ticketId)
  const sessionId = `worker-${ticketId}`
  const log = await sessionLog(home, sessionId)
  const session = await readSession(log, offset, limit)
  return { ticket, session }
}

async function main(argv) {
  let args
  try { args = parseArgs(argv) }
  catch (error) {
    console.error(`${error.message}\n\n${usage}`)
    process.exitCode = 2
    return
  }
  if (args.help) { console.log(usage); return }
  try {
    const result = await inspectTicket(args)
    console.log(JSON.stringify(result, null, 2))
  } catch (error) {
    console.error(`Session inspection failed: ${error.message}`)
    process.exitCode = 1
  }
}

function invokedDirectly() {
  if (!process.argv[1]) return false
  try { return import.meta.url === pathToFileURL(realpathSync(resolve(process.argv[1]))).href }
  catch { return false }
}

if (invokedDirectly()) {
  await main(process.argv.slice(2))
}
