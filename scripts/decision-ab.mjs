import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const help = `Usage: node scripts/decision-ab.mjs [--probe | --baseline-probe] [--cases <json>]
        [--provider <DSH provider>] [--model <DSH model>] [--effort <DSH effort>]

Set OPENCODE_API_KEY for the OpenCode Go calls. Use DSH_HOME to select the baseline credentials.
The default baseline is deepseek-account/deepseek-flash with max reasoning effort.`

async function main() {
  const { values } = parseArgs({ options: { probe: { type: 'boolean' }, 'baseline-probe': { type: 'boolean' },
    cases: { type: 'string' }, provider: { type: 'string' }, model: { type: 'string' }, effort: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  } })
  if (values.help) { console.log(help); return 0 }
  if (values.probe && values['baseline-probe']) throw new Error('Choose one connectivity probe')
  if (!values['baseline-probe']) {
    const { probeSystemOne } = await import('../lib/decision-experiment.js')
    const probe = await probeSystemOne(process.env.OPENCODE_API_KEY ?? '')
    if (values.probe) { console.log(JSON.stringify(probe, null, 2)); return 0 }
    console.error(`System One probe succeeded (${probe.latency_ms} ms)`)
  }
  const dir = mkdtempSync(join(tmpdir(), 'dsh-decision-ab-'))
  const configuredHome = process.env.DSH_HOME?.trim()
  const home = configuredHome === '~' || configuredHome?.startsWith('~/')
    ? resolve(homedir(), configuredHome.slice(2)) : resolve(configuredHome || join(homedir(), '.dsh'))
  const profile = basename(dir).toLowerCase()
  try {
    const patch = join(dir, 'decision-ab.patch.yml')
    const plugin = fileURLToPath(new URL('../lib/decision-experiment-dsh.js', import.meta.url))
    writeFileSync(patch, JSON.stringify([
      { id: 'headless-startup', disabled: true }, { id: 'headless-runner', disabled: true },
      { id: 'authorization', disabled: false }, { id: 'credentials', disabled: false },
      { id: 'deepseek-account', disabled: false }, { id: 'llm-retry', disabled: true },
      { insert: [{ id: 'dsh-superagent-decision-experiment', name: plugin }] },
    ]))
    const useDefault = !values.provider && !values.model
    const effort = values.effort ?? (useDefault ? 'max' : undefined)
    const model = { provider: values.provider ?? 'deepseek-account', model: values.model ?? 'deepseek-flash',
      ...(effort ? { reasoningEffort: effort } : {}) }
    const cases = values.cases ? resolve(values.cases) : fileURLToPath(new URL('../examples/decision-ab.json', import.meta.url))
    const output = join(dir, 'result.json')
    const config = { model, cases, output, baselineProbe: values['baseline-probe'] === true }
    const child = spawnSync('dsh', ['--profile', profile, '--from-default-profile', 'headless', '--patch', patch], {
      cwd: dir, stdio: ['inherit', process.stderr, 'inherit'],
      env: { ...process.env, DSH_HOME: home, DSH_TELEMETRY_DISABLED: '1', DSH_DECISION_AB_CONFIG: JSON.stringify(config) },
    })
    if (child.error) throw child.error
    if (existsSync(output)) process.stdout.write(readFileSync(output))
    else if (child.status === 0) throw new Error('DSH did not produce a result')
    return child.status ?? 1
  } finally {
    rmSync(join(home, 'profiles', profile), { recursive: true, force: true })
    rmSync(dir, { recursive: true, force: true })
  }
}

try { process.exitCode = await main() }
catch (error) {
  // Provider responses and model output can contain request data. Only print known diagnostics.
  const message = error instanceof Error ? error.message : ''
  console.error(`Decision experiment: ${/^(System One HTTP \d{3}|OPENCODE_API_KEY is required|Choose one connectivity probe|DSH did not produce a result)$/.test(message)
    ? message : error?.code === 'ERR_MODULE_NOT_FOUND' ? 'build the project with pnpm build first'
    : error?.code === 'ENOENT' ? 'DSH executable unavailable' : 'request or command failed'}`)
  process.exitCode = 1
}
