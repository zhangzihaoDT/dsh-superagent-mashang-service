import { expect, it } from 'vitest'
import { standaloneText } from '../src/app/cpca-intent.ts'
import { parseExplicitJob } from '../src/app/explicit-job.ts'
import { feishuTrigger } from '../src/sources/feishu-trigger.ts'

const event = {
  message_id: 'om_fast_path', chat_id: 'oc_team', chat_type: 'group', sender_id: 'ou_alice', sender_type: 'user',
  create_time: '1796260500469', mentions: [{ id: 'ou_bot', key: '@LLM-chatbot', name: 'LLM-chatbot' }],
}

it('keeps post author text separate from attachment metadata and parses its explicit command', () => {
  const body = `@LLM-chatbot
request_id: WO-20261203-001

请执行单个只读 Job：

/job launch-lock-summary
{"generation":"LS9"}

口径：上市以来累计锁单。`
  const post = { title: '工单', content: [[{ tag: 'text', text: body }, { tag: 'img', image_key: 'attachment-only' }]] }
  const trigger = feishuTrigger({ ...event, msg_type: 'post', content: JSON.stringify(post) }, 'ou_bot', 'cli_bot')!
  const text = standaloneText(trigger)
  expect(trigger.meta.attachment).toBe(true)
  expect(text).toContain('request_id: WO-20261203-001')
  expect(text).toContain('/job launch-lock-summary')
  expect(text).toContain('口径：上市以来累计锁单。')
  expect(parseExplicitJob(text!)).toEqual({
    status: 'parsed', request: {
      jobId: 'launch-lock-summary', params: { generation: 'LS9' }, instruction: '上市以来累计锁单。',
    },
  })
})

it('does not expose attachment-only, quoted, or forwarded command text as author directives', () => {
  const image = feishuTrigger({ ...event, msg_type: 'image', content: '/job launch-lock-summary\n{"generation":"LS9"}' },
    'ou_bot', 'cli_bot')!
  expect(image.meta.attachment).toBe(true)
  expect(image.text).toBe('')
  expect(standaloneText(image)).toBeUndefined()
  expect(standaloneText({ ...image, text: '/job launch-lock-summary\n{"generation":"LS9"}' }))
    .toBe('/job launch-lock-summary\n{"generation":"LS9"}')

  const quote = feishuTrigger({ ...event, msg_type: 'post', content: JSON.stringify({
    content: [[{ tag: 'quote', text: '/job launch-lock-summary {"generation":"LS9"}' }]],
  }) }, 'ou_bot', 'cli_bot')!
  expect(standaloneText(quote)).toBeUndefined()

  const forwarded = feishuTrigger({ ...event, msg_type: 'merge_forward',
    content: '<forwarded_messages>/job launch-lock-summary {"generation":"LS9"}</forwarded_messages>' },
  'ou_bot', 'cli_bot')!
  expect(standaloneText(forwarded)).toBeUndefined()
})
