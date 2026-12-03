import { describe, expect, it } from 'vitest'
import { parseExplicitJob } from '../src/app/explicit-job.ts'

describe('parseExplicitJob', () => {
  it.each([
    ['/job launch-lock-summary\n{"generation":"LS9"}', 'launch-lock-summary'],
    ['request_id: WO-20261203-001\n\n/job launch-lock-summary\n{"generation":"LS9"}', 'launch-lock-summary'],
    ['@LLM-chatbot /job launch-lock-summary\n{"generation":"LS9"}', 'launch-lock-summary'],
    ['请执行单个只读 Job：\n\n/job launch-lock-summary\n{"generation":"LS9"}', 'launch-lock-summary'],
  ])('recognizes explicit command in %j', (text, jobId) => {
    expect(parseExplicitJob(text)).toMatchObject({
      status: 'parsed',
      request: { jobId, params: { generation: 'LS9' } },
    })
  })

  it('separates post-JSON business instruction from params and ignores request preamble', () => {
    expect(parseExplicitJob(`request_id: WO-20261203-001

请执行单个只读 Job：

/job launch-lock-summary
{"generation":"LS9"}

口径：上市以来累计锁单。`)).toEqual({
      status: 'parsed',
      request: { jobId: 'launch-lock-summary', params: { generation: 'LS9' }, instruction: '上市以来累计锁单。' },
    })
  })

  it('parses multiline JSON, nested values, braces in strings, and an optional JSON code fence', () => {
    expect(parseExplicitJob('/job launch-lock-summary\n{"generation":"LS9","extra":{"label":"brace } {","items":[1,{"n":2}]}}'))
      .toMatchObject({ status: 'parsed', request: { params: { generation: 'LS9', extra: { label: 'brace } {', items: [1, { n: 2 }] } } } })
    expect(parseExplicitJob('/job launch-lock-summary\n```json\n{"generation":"LS9"}\n```\n口径：上市以来累计锁单。'))
      .toMatchObject({ status: 'parsed', request: { params: { generation: 'LS9' }, instruction: '上市以来累计锁单。' } })
  })

  it('does not guess between multiple commands or parameter objects', () => {
    expect(parseExplicitJob('/job launch-lock-summary\n{"generation":"LS9"}\n{"generation":"LS8"}')).toMatchObject({
      status: 'error', code: 'ambiguous_parameters',
    })
    expect(parseExplicitJob('/job launch-lock-summary\n/job order-config-mix')).toMatchObject({
      status: 'error', code: 'multiple_commands',
    })
  })

  it('treats a bare /job marker as an explicit parse error rather than a natural-language request', () => {
    expect(parseExplicitJob('/job')).toMatchObject({ status: 'error', code: 'job_id_missing' })
  })

  it('does not recognize commands that appear only in quotes or code examples', () => {
    expect(parseExplicitJob('引用内容：\n> /job launch-lock-summary\n{"generation":"LS9"}')).toMatchObject({ status: 'not_explicit' })
    expect(parseExplicitJob('示例：\n```\n/job launch-lock-summary\n{"generation":"LS9"}\n```')).toMatchObject({ status: 'not_explicit' })
  })
})
