import { afterEach, describe, expect, it, vi } from 'vitest'
import { DatasetSchema, LUNA_DECISION, SYSTEM_ONE_ENDPOINT, decisionInput, lunaJudge, parseBaselineVerdict,
  probeSystemOne, runDecisionExperiment, type Judge } from '../src/app/decision-experiment.ts'

const dataset = DatasetSchema.parse({ cases: [
  { id: 'first-case', expected: 'accept', candidate: { trigger: 'A synthetic copy fix' } },
  { id: 'second-case', expected: 'ignore', candidate: { trigger: 'An open design question' } },
] })
const usage = { input_tokens: 19, output_tokens: 0 }
const reply = {
  model: LUNA_DECISION, usage, answers: { admission: {
    type: 'choice', choice: 'accept', confidence: 0.65, probabilities: { accept: 0.77, ignore: 0.2, unavailable: 0.03 },
  } },
}

afterEach(() => vi.unstubAllGlobals())

describe('Luna Decision wire contract', () => {
  it('uses the OpenCode Go System One endpoint and the typed minimal probe', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({
      model: LUNA_DECISION, usage, answers: { requires_data_analysis: { type: 'noul', noul: 0.98 } },
    }))
    vi.stubGlobal('fetch', fetch)
    await expect(probeSystemOne('  test-key  ')).resolves.toMatchObject({ answers: { requires_data_analysis: { noul: 0.98 } } })
    const [url, request] = fetch.mock.calls[0]!
    expect(url).toBe(SYSTEM_ONE_ENDPOINT)
    expect(request).toMatchObject({ method: 'POST', redirect: 'error',
      headers: { Authorization: 'Bearer test-key', 'Content-Type': 'application/json' } })
    expect(Object.keys(request.headers)).toEqual(['Authorization', 'Content-Type'])
    expect(JSON.parse(request.body)).toMatchObject({ model: LUNA_DECISION, questions: { requires_data_analysis: { type: 'noul' } } })
  })

  it('validates typed answers and omits provider error bodies', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(reply))
      .mockResolvedValueOnce(Response.json({ ...reply, answers: { admission: { ...reply.answers.admission, choice: 'ignore' } } }))
      .mockResolvedValueOnce(Response.json({ error: 'private request details' }, { status: 401 }))
    vi.stubGlobal('fetch', fetch)
    const judge = lunaJudge('test-key')
    const input = decisionInput(dataset.cases[0]!.candidate, dataset.policy)
    const signal = new AbortController().signal
    await expect(judge(input, signal)).resolves.toMatchObject({ verdict: 'accept', model: LUNA_DECISION, usage })
    expect(JSON.parse(fetch.mock.calls[0]![1].body)).toEqual({ ...input, model: LUNA_DECISION })
    expect(fetch.mock.calls[0]![1].signal).toBe(signal)
    await expect(judge(input, signal)).rejects.toThrow('highest probability')
    await expect(judge(input, signal)).rejects.toThrow(/^System One HTTP 401$/)
  })
})

it('pairs identical inputs, reverses call order, and retains failed and false-accept attempts', async () => {
  const order: string[] = []
  const baseline = vi.fn<Judge>().mockImplementation(async () => {
    order.push('A')
    return { verdict: 'accept', model: 'general' }
  })
  const luna = vi.fn<Judge>().mockImplementationOnce(async () => {
    order.push('B')
    throw new Error('System One HTTP 429')
  }).mockImplementationOnce(async () => {
    order.push('B')
    return { verdict: 'ignore', model: LUNA_DECISION }
  })
  const report = await runDecisionExperiment(dataset, baseline, luna)
  expect(order).toEqual(['A', 'B', 'B', 'A'])
  for (const [index, [input]] of baseline.mock.calls.entries()) {
    expect(input).toEqual(luna.mock.calls[index]![0])
    expect(input.state.candidate).not.toHaveProperty('expected')
    expect(input.state.candidate).not.toHaveProperty('id')
    expect(input.state.enabled_rules.map(rule => rule.id)).toEqual(['copy', 'visual'])
  }
  expect(report).toMatchObject({ cases: 2, both_valid: 1, agreed: 0, only_A_correct: 1, only_B_correct: 1,
    A: { accuracy: 0.5, errors: 0, false_accepts: 1, non_accept_cases: 1, missed_accepts: 0 },
    B: { accuracy: 0.5, errors: 1, false_accepts: 0, non_accept_cases: 1, missed_accepts: 1 },
    pairs: [{ A: { status: 'ok' }, B: { status: 'error', error: 'System One HTTP 429' } }, { first: 'B' }],
  })
  expect(parseBaselineVerdict('ignore\n')).toBe('ignore')
  expect(() => parseBaselineVerdict('accept because the change is small')).toThrow()
})
