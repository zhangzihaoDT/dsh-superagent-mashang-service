import { execFile } from 'node:child_process'
import { basename, dirname } from 'node:path'
import { promisify } from 'node:util'
import { commandError } from '../infra/commands.ts'

const exec = promisify(execFile)

export async function sendCpcaImage(cli: string, origin: { message_id: string },
  image: string, id: string, signal: AbortSignal) {
  const args = ['im', '+messages-reply', '--as', 'bot', '--format', 'json', '--message-id', origin.message_id,
    '--reply-in-thread', '--idempotency-key', id, '--image', `./${basename(image)}`]
  const { stdout } = await exec(cli, args, { cwd: dirname(image), signal, timeout: 90_000, maxBuffer: 1024 * 1024,
    env: { ...process.env, LARKSUITE_CLI_NO_UPDATE_NOTIFIER: '1', LARKSUITE_CLI_NO_SKILLS_NOTIFIER: '1' } })
    .catch((error: unknown) => { throw commandError(error, cli) })
  const reply = JSON.parse(stdout) as { ok?: boolean; data?: { message_id?: string; chat_id?: string } }
  if (!reply.ok || !reply.data?.message_id || !reply.data.chat_id) throw new Error('飞书未确认图片交付')
  return { messageId: reply.data.message_id, chatId: reply.data.chat_id }
}
