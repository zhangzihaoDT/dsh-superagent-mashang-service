import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { sendCpcaImage } from '../src/app/cpca-feishu.ts'

it('sends a CPCA image as a standalone message for a flat direct chat', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'cpca-feishu-'))
  const cli = join(directory, 'lark-cli')
  const argsFile = join(directory, 'args.json')
  writeFileSync(cli, `#!/usr/bin/env node
import { writeFileSync } from 'node:fs'
writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)))
console.log(JSON.stringify({ ok: true, data: { message_id: 'om_sent', chat_id: 'oc_dm' } }))
`)
  chmodSync(cli, 0o700)
  const image = join(directory, 'poster.png')
  writeFileSync(image, 'image')
  try {
    expect(await sendCpcaImage(cli, { message_id: 'om_source', chat_id: 'oc_dm', direct: true, threaded: false },
      image, 'job-id', new AbortController().signal)).toEqual({ messageId: 'om_sent', chatId: 'oc_dm' })
    expect(JSON.parse(readFileSync(argsFile, 'utf8'))).toEqual([
      'im', '+messages-send', '--as', 'bot', '--format', 'json',
      '--chat-id', 'oc_dm', '--idempotency-key', 'job-id', '--image', './poster.png',
    ])

    await sendCpcaImage(cli, { message_id: 'om_source', chat_id: 'oc_dm', direct: true, threaded: true },
      image, 'topic-job-id', new AbortController().signal)
    expect(JSON.parse(readFileSync(argsFile, 'utf8'))).toEqual([
      'im', '+messages-reply', '--as', 'bot', '--format', 'json',
      '--message-id', 'om_source', '--reply-in-thread', '--idempotency-key', 'topic-job-id', '--image', './poster.png',
    ])
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
