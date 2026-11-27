import { execFile } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { parseArgs, promisify } from 'node:util'
import { CpcaBriefing } from './cpca-briefing.ts'
import { CpcaParamsSchema } from './cpca-intent.ts'
import { executable } from '../deployment.ts'
import { commandError } from '../infra/commands.ts'
import { CPCA_JOB, managedProjects } from './managed-projects.ts'

const exec = promisify(execFile)
try {
  const { values } = parseArgs({ options: {
    job: { type: 'string' }, mode: { type: 'string' }, date: { type: 'string' }, url: { type: 'string' }, redraw: { type: 'string' },
    'preflight-if-current': { type: 'boolean' },
    'state-dir': { type: 'string' }, 'request-id': { type: 'string' }, 'isolation-root': { type: 'string' }, status: { type: 'boolean' },
    'run-id': { type: 'string' }, phase: { type: 'string' }, 'authorization-ref': { type: 'string' },
    sha256: { type: 'string' }, note: { type: 'string' }, 'feishu-cli': { type: 'string' },
  } })
  const stateDir = values['state-dir']
  const requestId = values['request-id']
  const runId = values['run-id']
  if (values.job !== CPCA_JOB || !stateDir || !isAbsolute(stateDir) || (!!requestId === !!runId) ||
    (requestId && !/^[A-Za-z0-9._-]{1,100}$/.test(requestId))) {
    throw new Error('需要 --job cpca-weekly-briefing --state-dir <绝对路径> 以及 --request-id 或 --run-id')
  }
  if ((values.status || runId) && [values.mode, values.date, values.url, values.redraw, values['preflight-if-current'], values['isolation-root']].some(value => value !== undefined)) {
    throw new Error('读取状态和生产续跑须使用原始父任务参数')
  }
  if ((values.phase || values['authorization-ref'] || values.sha256 || values.note || values['feishu-cli']) && (!runId || values.status)) {
    throw new Error('生产续跑参数须与 --run-id 和 --phase 一起使用')
  }
  const params = CpcaParamsSchema.parse({ mode: values.mode, date: values.date, url: values.url, redraw: values.redraw,
    ...(values['preflight-if-current'] && { preflight_if_current: true }) })
  let isolationRoot: string | undefined
  if (values['isolation-root'] !== undefined) {
    if (!isAbsolute(values['isolation-root'])) throw new Error('--isolation-root 需要绝对路径')
    isolationRoot = await realpath(values['isolation-root'])
    if (!isolationRoot.startsWith((await realpath(stateDir)) + '/')) throw new Error('隔离工作区必须位于 --state-dir 下')
  }
  const isolated = (root: string) => managedProjects({ ...process.env,
    DSH_SUPERAGENT_KNBASE_ROOT: join(root, 'mashang-knbase'), DSH_SUPERAGENT_DATA_ROOT: join(root, 'mashang-data'),
  }, join(root, 'mashang-service'))
  const job = new CpcaBriefing({ stateDir, isolationRoot, projects: isolationRoot ? () => isolated(isolationRoot) : undefined })
  const signal = AbortSignal.timeout(16 * 60_000)
  const phase = values.phase
  const reference = values['authorization-ref']?.trim()
  const fingerprint = values.sha256
  let result
  if (runId) {
    if (!phase) {
      if (reference || fingerprint || values.note || values['feishu-cli']) throw new Error('缺少 --phase')
      result = await job.statusRun(runId)
    } else if (phase === 'deliver') {
      const bot = values['feishu-cli']
      if (!bot || !isAbsolute(bot) || reference || fingerprint || values.note) throw new Error('交付须指定已部署的飞书 Bot CLI 绝对路径')
      const cli = executable(bot, '')
      result = await job.release(runId, { action: 'deliver', send: async (origin, image, id) => {
        const args = ['im', '+messages-reply', '--as', 'bot', '--format', 'json', '--message-id', origin.message_id,
          '--reply-in-thread', '--idempotency-key', id, '--image', `./${basename(image)}`]
        const { stdout } = await exec(cli, args, { cwd: dirname(image), signal, timeout: 90_000, maxBuffer: 1024 * 1024,
          env: { ...process.env, LARKSUITE_CLI_NO_UPDATE_NOTIFIER: '1', LARKSUITE_CLI_NO_SKILLS_NOTIFIER: '1' } })
          .catch((error: unknown) => { throw commandError(error, cli) })
        const reply = JSON.parse(stdout) as { ok?: boolean; data?: { message_id?: string; chat_id?: string } }
        if (!reply.ok || !reply.data?.message_id || !reply.data.chat_id) throw new Error('飞书未确认图片交付')
        return { messageId: reply.data.message_id, chatId: reply.data.chat_id }
      } }, signal)
    } else {
      if (!reference || reference.length > 200 || !fingerprint || !/^[a-f0-9]{64}$/.test(fingerprint) || values['feishu-cli']) {
        throw new Error('生成和人工审批须提供明确的 --authorization-ref 与 --sha256')
      }
      if (phase === 'render' && !values.note) result = await job.release(runId, { action: 'render', reference, sha256: fingerprint }, signal)
      else if ((phase === 'approve' || phase === 'reject') && values.note?.trim() && values.note.length <= 1000) {
        result = await job.release(runId, { action: 'review', decision: phase, reference, sha256: fingerprint, note: values.note }, signal)
      } else throw new Error('生产阶段须为 render、approve、reject 或 deliver，人工审批须写 --note')
    }
  } else {
    result = values.status ? await job.status(`local:${requestId}`) : await job.run(params, `local:${requestId}`, 'local-operator', signal)
  }
  if (!result) throw new Error('找不到该请求的运行记录')
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
  process.exitCode = phase === 'deliver' ? (result.delivery ? 0 : 1) : phase === 'approve' ? (result.status === 'success' ? 0 : 1) :
    phase === 'reject' ? (result.status === 'validation_failed' && result.approval?.decision === 'reject' ? 0 : 1) :
      ['preflight_passed', 'success', 'pending_review', 'no_new_data', 'no_new_edition'].includes(result.status) ? 0 : 1
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : 'Job 执行失败'}\n`)
  process.exitCode = 2
}
