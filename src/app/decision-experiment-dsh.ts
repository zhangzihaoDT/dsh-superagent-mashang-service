/** DSH profile entry for the offline experiment. Calls the baseline model without creating an Agent Session. */
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import type { ReasoningEffortId, TokenUsage } from '@deepseek-ai/dsh-llm'
import { z } from 'zod'
import { RoleModelSchema, type RoleModel } from '../policy.ts'
import { DatasetSchema, CALL_TIMEOUT_MS, LUNA_DECISION, decisionError, decisionInput, lunaJudge, parseBaselineVerdict,
  runDecisionExperiment, type Judge } from './decision-experiment.ts'

export const name = 'dsh-superagent-decision-experiment'
export const inject = ['llm', 'deepseekAccount']

function dshJudge(llm: Context['llm'], route: RoleModel): Judge {
  return async (input, signal) => {
    const config = await llm.resolveCallConfig({ provider: route.provider, model: route.model,
      ...(route.reasoningEffort ? { reasoningEffort: route.reasoningEffort as ReasoningEffortId } : {}) }, signal)
    let text = ''
    let usage: TokenUsage | undefined
    let finished = false
    for await (const chunk of llm.stream({ ...config, signal, tools: [],
      system: 'Evaluate the supplied state against the question and criteria. Output exactly one choice key in plain text.',
      messages: [{ role: 'user', content: [{ type: 'text', text: JSON.stringify(input) }] }],
    })) {
      if (chunk.type === 'text-delta') text += chunk.text
      if (chunk.type === 'usage') usage = chunk.usage
      if (chunk.type === 'finish') {
        if (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted') {
          const { code } = chunk.reason.failure
          throw new Error(`DSH model call failed${/^[A-Z0-9_]{1,64}$/.test(code) ? ` (${code})` : ''}`)
        }
        finished = chunk.reason.kind === 'stop'
      }
    }
    if (!finished) throw new Error('DSH model finished without a verdict')
    return { verdict: parseBaselineVerdict(text), model: config.model, usage: usage && { ...usage } }
  }
}

export async function apply(ctx: Context) {
  // appExit is provided by the DSH CLI launcher, outside the SuperAgent runtime.
  const exit = (ctx as Context & { appExit?: (code: number) => void }).appExit
  if (!exit) throw new Error('Run the decision experiment using the DSH CLI')
  try {
    const config = z.object({ model: RoleModelSchema, cases: z.string(), output: z.string(), baselineProbe: z.boolean() }).parse(
      JSON.parse(process.env.DSH_DECISION_AB_CONFIG ?? '{}'))
    const write = (value: unknown) => writeFile(config.output, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx', mode: 0o600 })
    const dataset = DatasetSchema.parse(JSON.parse(await readFile(config.cases, 'utf8')))
    const baseline = dshJudge(ctx.llm, config.model)
    if (config.baselineProbe) {
      const started = performance.now()
      const item = dataset.cases[0]!
      const result = await baseline(decisionInput(item.candidate, dataset.policy), AbortSignal.timeout(CALL_TIMEOUT_MS))
      await write({ id: item.id, expected: item.expected, ...result, latency_ms: Math.round(performance.now() - started) })
      exit(0)
      return
    }
    const report = await runDecisionExperiment(dataset, baseline, lunaJudge(process.env.OPENCODE_API_KEY ?? ''))
    const datasetSha = createHash('sha256').update(JSON.stringify(dataset)).digest('hex')
    await write({ models: { A: config.model, B: LUNA_DECISION },
      dataset_sha256: datasetSha, timeout_ms: CALL_TIMEOUT_MS, policy: dataset.policy, ...report })
    exit(report.both_valid === report.cases ? 0 : 1)
  } catch (error) {
    const detail = decisionError(error)
    console.error('Decision experiment: ' + (detail.startsWith('DSH model ') ? detail : 'invalid configuration, dataset, or baseline response'))
    exit(1)
  }
}
