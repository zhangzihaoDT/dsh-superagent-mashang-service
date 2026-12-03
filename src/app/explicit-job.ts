/** Structured parsing for author-written, explicit `/job` and legacy `run` requests. */

export interface ExplicitJobRequest {
  jobId: string
  params: Record<string, unknown>
  instruction?: string
}

export type ExplicitJobParse =
  | { status: 'not_explicit' }
  | { status: 'parsed'; request: ExplicitJobRequest }
  | { status: 'error'; code: 'multiple_commands' | 'ambiguous_parameters' | 'json_parse_failed' | 'job_id_missing'; reason: string; jobId?: string }

type Command = { jobId?: string; remainder: string; line: number }

const commandLine = /^\s*(?:(?:<at\b[^>]*>\s*<\/at>|@[\p{L}\p{N}_.-]+)\s+)?(?:\/job|run)(?:\s+([a-z0-9][\w-]*))?(?:\s+(.*))?\s*$/iu

function commandIn(text: string): Command[] {
  const commands: Command[] = []
  let fenced = false
  let quote = false
  for (const [lineNumber, line] of text.normalize('NFKC').split(/\r?\n/).entries()) {
    if (/^\s*```/.test(line)) { fenced = !fenced; continue }
    if (fenced) continue
    if (quote || /^\s*<(?:quote|quoted_message)\b/i.test(line)) {
      if (/<\/(?:quote|quoted_message)>/i.test(line)) quote = false
      else if (!/^\s*>/.test(line)) quote = true
      continue
    }
    if (/^\s*>/.test(line)) continue
    if (/<(?:quote|quoted_message)\b/i.test(line) && !/<\/(?:quote|quoted_message)>/i.test(line)) {
      quote = true
      continue
    }
    const match = commandLine.exec(line)
    if (match) commands.push({ ...(match[1] ? { jobId: match[1].toLowerCase() } : {}), remainder: match[2] ?? '', line: lineNumber })
  }
  return commands
}

function stringEnd(source: string, start: number): number {
  let escaped = false
  for (let at = start + 1; at < source.length; at++) {
    const char = source[at]!
    if (escaped) escaped = false
    else if (char === '\\') escaped = true
    else if (char === '"') return at + 1
  }
  return -1
}

/** Returns the end of one balanced object, respecting JSON strings and escapes. */
function objectEnd(source: string, start: number): number | undefined {
  let depth = 0
  let inString = false
  let escaped = false
  for (let at = start; at < source.length; at++) {
    const char = source[at]!
    if (inString) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') inString = true
    else if (char === '{') depth++
    else if (char === '}' && --depth === 0) return at + 1
  }
  return undefined
}

/** Check duplicate keys recursively before JSON.parse, which otherwise silently keeps the last value. */
function assertUniqueObjectKeys(source: string): void {
  let at = 0
  const whitespace = () => { while (/\s/.test(source[at] ?? '')) at++ }
  const readString = (): string => {
    const start = at
    const end = stringEnd(source, start)
    if (end < 0) throw new Error('Malformed JSON string')
    at = end
    return JSON.parse(source.slice(start, end)) as string
  }
  const value = (): void => {
    whitespace()
    if (source[at] === '"') { readString(); return }
    if (source[at] === '{') {
      at++
      whitespace()
      const keys = new Set<string>()
      if (source[at] === '}') { at++; return }
      while (at < source.length) {
        whitespace()
        if (source[at] !== '"') throw new Error('Malformed JSON object key')
        const key = readString()
        if (keys.has(key)) throw new Error(`Duplicate JSON key: ${key}`)
        keys.add(key)
        whitespace()
        if (source[at++] !== ':') throw new Error('Malformed JSON object')
        value()
        whitespace()
        const separator = source[at++]
        if (separator === '}') return
        if (separator !== ',') throw new Error('Malformed JSON object')
      }
      throw new Error('Malformed JSON object')
    }
    if (source[at] === '[') {
      at++
      whitespace()
      if (source[at] === ']') { at++; return }
      while (at < source.length) {
        value()
        whitespace()
        const separator = source[at++]
        if (separator === ']') return
        if (separator !== ',') throw new Error('Malformed JSON array')
      }
      throw new Error('Malformed JSON array')
    }
    while (at < source.length && !/[\s,\]}]/.test(source[at]!)) at++
    if (at === 0) throw new Error('Malformed JSON value')
  }
  value()
  whitespace()
  if (at !== source.length) throw new Error('Unexpected JSON content')
}

function instructionText(value: string): string | undefined {
  const normalized = value.trim().replace(/^(?:口径|说明|补充说明|instruction)\s*[:：]\s*/i, '').trim()
  return normalized || undefined
}

function parseParameters(remainder: string, jobId: string): ExplicitJobParse {
  const fence = /```(?:json)?\s*/i.exec(remainder)
  let jsonStart = -1
  let jsonEnd: number | undefined
  let jsonText = ''
  let instruction = ''
  let trailing = ''

  if (fence && (remainder.indexOf('{') < 0 || fence.index < remainder.indexOf('{'))) {
    const start = fence.index + fence[0].length
    jsonStart = remainder.indexOf('{', start)
    jsonEnd = jsonStart < 0 ? undefined : objectEnd(remainder, jsonStart)
    const close = jsonEnd === undefined ? -1 : remainder.indexOf('```', jsonEnd)
    if (jsonStart < 0 || jsonEnd === undefined || close < 0) {
      return { status: 'error', code: 'json_parse_failed', reason: 'JSON 代码块不完整或缺少对象参数。', jobId }
    }
    jsonText = remainder.slice(jsonStart, jsonEnd)
    instruction = `${remainder.slice(0, fence.index)} ${remainder.slice(close + 3)}`
    trailing = remainder.slice(close + 3)
    if (remainder.slice(close + 3).includes('```')) {
      return { status: 'error', code: 'ambiguous_parameters', reason: '发现多个参数代码块，无法确定参数归属。', jobId }
    }
  } else {
    jsonStart = remainder.indexOf('{')
    if (jsonStart < 0) return { status: 'parsed', request: { jobId, params: {}, ...(instructionText(remainder) ? { instruction: instructionText(remainder) } : {}) } }
    jsonEnd = objectEnd(remainder, jsonStart)
    if (jsonEnd === undefined) return { status: 'error', code: 'json_parse_failed', reason: '参数 JSON 对象未闭合。', jobId }
    jsonText = remainder.slice(jsonStart, jsonEnd)
    instruction = `${remainder.slice(0, jsonStart)} ${remainder.slice(jsonEnd)}`
    trailing = remainder.slice(jsonEnd)
  }

  const suffix = trailing
  for (let cursor = 0, brace = suffix.indexOf('{'); brace >= 0; brace = suffix.indexOf('{', cursor)) {
    const start = remainder.length - suffix.length + brace
    const end = objectEnd(remainder, start)
    if (end !== undefined) {
      try {
        const candidate = JSON.parse(remainder.slice(start, end))
        if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
          return { status: 'error', code: 'ambiguous_parameters', reason: '发现多个参数对象，无法确定应使用哪一个。', jobId }
        }
      } catch { /* A brace in ordinary trailing prose is not another valid parameter object. */ }
    }
    cursor = brace + 1
  }

  try {
    assertUniqueObjectKeys(jsonText)
    const parsed: unknown = JSON.parse(jsonText)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('参数必须是 JSON 对象')
    const params = parsed as Record<string, unknown>
    const parsedInstruction = instructionText(instruction)
    return { status: 'parsed', request: { jobId, params, ...(parsedInstruction ? { instruction: parsedInstruction } : {}) } }
  } catch {
    return { status: 'error', code: 'json_parse_failed', reason: '参数不是有效且无重复键的 JSON 对象。', jobId }
  }
}

/** Parse one command in the current author's text. Quotes and standalone code examples are not commands. */
export function parseExplicitJob(text: string): ExplicitJobParse {
  const commands = commandIn(text)
  if (!commands.length) return { status: 'not_explicit' }
  if (commands.length > 1) return {
    status: 'error', code: 'multiple_commands', reason: '发现多个显式 Job 命令，请一次只提交一个命令。',
  }
  const { jobId, remainder, line: commandLineAt } = commands[0]!
  if (!jobId) return { status: 'error', code: 'job_id_missing', reason: '显式命令缺少 Job 名称，请补充 `/job <job-id>`。' }
  const lines = text.normalize('NFKC').split(/\r?\n/)
  const tail = [remainder, ...lines.slice(commandLineAt + 1)].join('\n')
  return parseParameters(tail, jobId)
}
