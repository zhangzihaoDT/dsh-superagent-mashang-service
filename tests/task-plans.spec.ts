import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ServiceQueries } from '../src/app/service-queries.ts'
import { CpcaBriefing } from '../src/app/cpca-briefing.ts'
import { cpcaNaturalParams } from '../src/app/cpca-intent.ts'
import { BusinessJobs } from '../src/app/business-jobs.ts'
import { BusinessJobRoute } from '../src/app/business-job-route.ts'
import { GO_USAGE_ENDPOINT, LUNA_DECISION, SYSTEM_ONE_ENDPOINT } from '../src/app/luna-decision.ts'
import { routeChoices, type RouteChoice } from '../src/app/task-plans.ts'
import { key } from '../src/core/index.ts'
import { CPCA_REFRESH } from '../src/app/managed-projects.ts'
import { KV } from '../src/kv.ts'
import { feishu, MEMBER, startRuntime } from './fixtures/host.ts'

const article = 'https://mp.weixin.qq.com/s/0DBljG2119GfgPEChpnGUQ'
const original = '根据下面这篇乘联分会文章，更新全国乘用车市场零售数据，并按照之前的固定模板准备本期市场零售简报。如果数据已经是最新的，就使用现有数据进行简报预检。不要生成图片，不要正式发布。\n' + article
const open = '为什么 LS8 最近锁单下降？结合现有数据调查可能的原因。'
const params = { mode: 'refresh', date: 'latest', url: article, preflight_if_current: true }
const fixture = async (choice: RouteChoice, failure?: 'http' | 'invalid' | 'quota') => {
  vi.stubEnv('OPENCODE_API_KEY', 'fixture-only')
  const fetch = vi.fn(async (url: string, _request?: RequestInit) => {
    if (url === GO_USAGE_ENDPOINT) return Response.json({ usage: Object.fromEntries(['rolling', 'weekly', 'monthly'].map(id => [id, {
      status: failure === 'quota' ? 'rate-limited' : 'ok', percent: failure === 'quota' ? 100 : 20,
      resetsAt: new Date(Date.now() + 60_000).toISOString(),
    }])) })
    if (failure === 'http') return new Response('', { status: 503 })
    return Response.json({ model: LUNA_DECISION, answers: { route: { type: 'choice', choice: failure === 'invalid' ? 'unregistered' : choice,
      probabilities: Object.fromEntries(Object.keys(routeChoices).map(id => [id, Number(id === choice)])), confidence: 1 } },
      usage: { input_tokens: 19, output_tokens: 0, opencode: { billing_source: 'go', allowance: 0.0001, tokens: { cache_read: 2 } } } })
  })
  vi.stubGlobal('fetch', fetch)
  const run = vi.spyOn(CpcaBriefing.prototype, 'run').mockImplementation(async (input, id, requester) => ({
    job: 'cpca-weekly-briefing', run_id: id, requested_by: requester, params: input, status: 'preflight_passed',
    service_outcome: 'preflight_passed', started_at: new Date().toISOString(), finished_at: new Date().toISOString(), steps: [],
  }))
  const host = await startRuntime(undefined, { lunaGoOnly: true, decision: choice })
  return { host, fetch, run }
}

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks() })

describe('unified decision paths', () => {
  it.each(['在吗？', '在吗', ' 你好！ ', 'Hello!'])('answers a private greeting once without model calls: %s', async text => {
    const { host, fetch } = await fixture('native')
    try {
      const trigger = feishu('greeting', text, { chat_type: 'p2p', mentions: [] })
      host.runtime.receive(trigger)
      await host.runtime.idle()
      host.runtime.receive(trigger)
      await host.runtime.idle()
      expect(host.runtime.store.receipts.get(key('direct-greeting', trigger.id))).toMatchObject({
        status: 'sent', text: '在的，有什么可以帮你？', channel: trigger.channel, triggerId: trigger.id,
      })
      expect(fetch).not.toHaveBeenCalled()
      expect(host.stream).not.toHaveBeenCalled()
      expect(host.candidates()).toEqual([])
      expect(host.runtime.store.tickets.list()).toEqual([])
    } finally { await host.stop() }
  })

  it('does not auto-reply to unauthorized private greetings', async () => {
    const { host } = await fixture('native')
    try {
      const trigger = feishu('stranger', '在吗？', { chat_type: 'p2p', sender_id: 'ou_stranger', mentions: [] })
      host.runtime.receive(trigger)
      await host.runtime.idle()
      expect(host.runtime.store.receipts.get(key('direct-greeting', trigger.id))).toBeUndefined()
    } finally { await host.stop() }
  })

  it.each([
    ['在吗？', { chat_type: 'group' }],
    ['在吗？帮我分析一下销量', { chat_type: 'p2p' }],
    ['你好', { chat_type: 'p2p', msg_type: 'post' }],
  ] as const)('keeps normal routing for %s with %j', async (text, overrides) => {
    const { host } = await fixture('native')
    try {
      const trigger = feishu('regular', text, overrides)
      host.runtime.receive(trigger)
      await host.runtime.idle()
      expect(host.runtime.store.receipts.get(key('direct-greeting', trigger.id))).toBeUndefined()
      expect(host.candidates()).toEqual([trigger.id])
    } finally { await host.stop() }
  })

  it.each([undefined, 'http', 'invalid', 'quota'] as const)('routes CPCA with Luna condition %s and never launches a worker', async failure => {
    const { host, fetch, run } = await fixture('cpca-weekly-briefing', failure)
    try {
      const trigger = feishu('p5-cpca', original, { chat_type: 'p2p' })
      host.runtime.receive(trigger)
      await host.runtime.idle()
      const plan = host.runtime.store.get(KV.taskPlans.route(trigger.id))
      expect(plan).toMatchObject({ path: 'fast', job: 'cpca-weekly-briefing', outcome: 'queued', jobResult: { runId: trigger.id, status: 'preflight_passed' },
        decidedAt: expect.any(String), completedAt: expect.any(String), deliveredAt: expect.any(String) })
      expect(plan).toMatchObject(failure ? { fallback: { http: 'http_503', invalid: 'invalid_choice', quota: 'quota_limited' }[failure],
        attempts: [{ model: LUNA_DECISION, calls: failure === 'quota' ? 0 : 1 }, { model: 'deepseek-flash', calls: 1, usage: { input: 8, output: 2, cache: 3 } }] }
        : { attempts: [{ model: LUNA_DECISION, calls: 1, usage: { input: 19, output: 0 } }] })
      expect(host.stream).toHaveBeenCalledTimes(failure ? 1 : 0)
      expect(run).toHaveBeenCalledExactlyOnceWith(params, trigger.id, expect.any(String), expect.anything(),
        expect.objectContaining({ trigger_id: trigger.id, message_id: trigger.meta.messageId }))
      expect(host.runtime.store.tickets.list()).toEqual([])
      expect(host.candidates()).toEqual([])
      expect([...host.agents.keys()].filter(id => id.startsWith('worker-'))).toEqual([])
      const reply = host.runtime.store.receipts.get(key('cpca-weekly-briefing', trigger.id))
      expect(reply).toMatchObject({ status: 'sent', text: expect.stringContaining('Fast Path') })
      expect(reply?.text).not.toContain('方案')
      const call = fetch.mock.calls.find(([url]) => url === SYSTEM_ONE_ENDPOINT)?.[1]
      if (failure !== 'quota') {
        const body = JSON.parse(String(call?.body))
        expect(body.state).toContain('简报预检')
        expect(body.state).not.toContain(article)
        expect(body.questions.route.criteria).toEqual(routeChoices)
      }
      host.runtime.receive(trigger)
      await host.runtime.idle()
      expect(run).toHaveBeenCalledOnce()
    } finally { await host.stop() }
  })

  it.each([undefined, 'http'] as const)('hands open requests to Native Path under Luna condition %s', async failure => {
    const { host, run } = await fixture('native', failure)
    try {
      const trigger = feishu('p5-open', open, { chat_type: 'p2p' })
      host.runtime.receive(trigger)
      await host.runtime.idle()
      expect(host.candidates()).toEqual([trigger.id])
      const plan = host.runtime.store.get(KV.taskPlans.route(trigger.id))
      expect(plan).toMatchObject({ path: 'native' })
      expect(plan).toMatchObject(failure ? { fallback: 'http_503', attempts: [{ model: LUNA_DECISION }, { model: 'deepseek-flash', calls: 1 }] }
        : { attempts: [{ model: LUNA_DECISION, calls: 1 }] })
      await host.route({ kind: 'accept', trigger_id: trigger.id, title: open, worktree_name: 'order-analysis', acknowledgement: '收到。' })
      await host.runtime.idle()
      const [ticket] = host.runtime.store.tickets.list()
      expect(host.relays('worker-' + ticket?.id)).not.toEqual([])
      expect(run).not.toHaveBeenCalled()
    } finally { await host.stop() }
  })

  it('runs explicit registered jobs with no decision model and keeps their replies idempotent', async () => {
    const { host, fetch, run } = await fixture('native')
    const refresh = vi.spyOn(BusinessJobs.prototype, 'executeTrigger').mockResolvedValue({ runId: 'service-run', status: 'success' })
    try {
      const explicit = feishu('p5-explicit', '/job cpca-weekly-briefing mode=refresh preflight_if_current=true url=' + article)
      const service = feishu('p5-service', '/job data-refresh-config-attribute')
      for (const trigger of [explicit, service, explicit, service]) host.runtime.receive(trigger)
      await host.runtime.idle()
      expect(fetch).not.toHaveBeenCalled()
      expect(host.stream).not.toHaveBeenCalled()
      expect(run).toHaveBeenCalledOnce()
      expect(refresh).toHaveBeenCalledOnce()
      expect(host.runtime.store.get(KV.taskPlans.route(explicit.id))).toMatchObject({ path: 'fast', attempts: [] })
      expect(host.runtime.store.get(KV.taskPlans.route(service.id))).toMatchObject({ path: 'fast', attempts: [], jobResult: { runId: 'service-run' } })
      expect(host.runtime.store.tickets.list()).toEqual([])
    } finally { await host.stop() }
  })

  it('records an oversized business result with its run ID before enqueueing delivery', async () => {
    const { host } = await fixture('native')
    const message = '订单🙂'.repeat(15000)
    const refresh = vi.spyOn(BusinessJobs.prototype, 'executeTrigger').mockResolvedValue({ runId: 'large-run', status: 'success', message })
    try {
      const trigger = feishu('oversized-result', '/job data-refresh-config-attribute')
      host.runtime.receive(trigger)
      await host.runtime.idle()
      expect(refresh).toHaveBeenCalledOnce()
      expect(host.runtime.store.get(KV.taskPlans.route(trigger.id))).toMatchObject({
        jobResult: { runId: 'large-run', status: 'success' },
        resultDeliveryError: { reason: expect.stringContaining('140 KiB'), text: expect.stringContaining(message + '\n运行编号 large-run') },
      })
      expect(host.runtime.store.receipts.waiting()).toEqual([])
      expect(host.runtime.store.receipts.get(key('data-refresh-config-attribute', trigger.id))).toBeUndefined()
    } finally { await host.stop() }
  })

  it('asks for missing parameters after a valid fallback decision and performs no business operation', async () => {
    const { host, run } = await fixture('cpca-weekly-briefing', 'http')
    try {
      const trigger = feishu('p5-missing', original.split('\n')[0]!, { chat_type: 'p2p' })
      host.runtime.receive(trigger)
      await host.runtime.idle()
      expect(run).not.toHaveBeenCalled()
      expect(host.candidates()).toEqual([])
      expect(host.runtime.store.get(KV.taskPlans.route(trigger.id))).toMatchObject({ outcome: 'clarification', fallback: 'http_503' })
      expect(host.runtime.store.receipts.get(key('cpca-weekly-briefing', trigger.id))?.text).toContain('公众号原文链接')
    } finally { await host.stop() }
  })

  it('reports an archived month-end audit without claiming the weekly edition advanced', async () => {
    const { host, run } = await fixture('cpca-weekly-briefing')
    const now = new Date().toISOString()
    run.mockResolvedValueOnce({
      job: 'cpca-weekly-briefing', run_id: 'month-audit', requested_by: 'operator', params: { mode: 'refresh', date: 'latest' },
      status: 'no_new_data', started_at: now, finished_at: now,
      steps: [{
        run_id: 'data-audit', parent_run_id: 'month-audit', project: 'mashang-data', capability: CPCA_REFRESH,
        status: 'no_new_data', started_at: now,
        receipt: { capability_id: CPCA_REFRESH, status: 'no_new_data', edition_before: '2026-11-22', edition_after: '2026-11-22',
          latest_edition: '2026-11-22', data_through: '2026-11-22', edition_count: 108,
          archived_month_ends: ['2026-11-30'], latest_dataset_period: '2026-11-30', deferred_month_ends: [], error: null },
      }],
    } as never)
    try {
      const trigger = feishu('month-audit', '更新 CPCA 数据', { chat_type: 'p2p' })
      host.runtime.receive(trigger)
      await host.runtime.idle()
      expect(run).toHaveBeenCalledOnce()
      const reply = host.runtime.store.receipts.get(key('cpca-weekly-briefing', trigger.id))
      expect(reply?.text).toContain('周度 2026-11-22')
      expect(reply?.text).toContain('已归档月末数据 2026-11-30')
      expect(reply?.text).toContain('周度数据未变化')
      expect(reply?.text).not.toContain('数据已是最新')
      expect(reply?.text).not.toContain('数据已更新，最新周度期次未变化')
    } finally { await host.stop() }
  })

  it('keeps reporting the archived month-end data on a repeat refresh', async () => {
    const { host, run } = await fixture('cpca-weekly-briefing')
    const now = new Date().toISOString()
    run.mockResolvedValueOnce({
      job: 'cpca-weekly-briefing', run_id: 'month-repeat', requested_by: 'operator', params: { mode: 'refresh', date: 'latest' },
      status: 'no_new_data', started_at: now, finished_at: now,
      steps: [{
        run_id: 'data-repeat', parent_run_id: 'month-repeat', project: 'mashang-data', capability: CPCA_REFRESH,
        status: 'no_new_data', started_at: now,
        receipt: { capability_id: CPCA_REFRESH, status: 'no_new_data', edition_before: '2026-11-22', edition_after: '2026-11-22',
          latest_edition: '2026-11-22', data_through: '2026-11-22', edition_count: 108,
          archived_month_ends: [], latest_dataset_period: '2026-11-30', deferred_month_ends: [], error: null },
      }],
    } as never)
    try {
      const trigger = feishu('month-repeat', '更新 CPCA 数据', { chat_type: 'p2p' })
      host.runtime.receive(trigger)
      await host.runtime.idle()
      const reply = host.runtime.store.receipts.get(key('cpca-weekly-briefing', trigger.id))
      expect(reply?.text).toContain('周度 2026-11-22')
      expect(reply?.text).toContain('数据集最新至 2026-11-30')
      expect(reply?.text).toContain('周度数据未变化')
      expect(reply?.text).not.toContain('数据已是最新')
    } finally { await host.stop() }
  })

  it('routes one natural-language update-and-generate request to refresh plus redraw preview', async () => {
    const { host, run } = await fixture('cpca-weekly-briefing')
    try {
      const trigger = feishu('p5-update-redraw', '更新 CPCA 数据并生成最新一期的周报', { chat_type: 'p2p' })
      host.runtime.receive(trigger)
      await host.runtime.idle()
      expect(run).toHaveBeenCalledExactlyOnceWith({ mode: 'refresh', date: 'latest', redraw: 'preview' },
        trigger.id, expect.any(String), expect.anything(),
        expect.objectContaining({ trigger_id: trigger.id, message_id: trigger.meta.messageId }))
      expect(host.runtime.store.get(KV.taskPlans.route(trigger.id))).toMatchObject({ path: 'fast', job: 'cpca-weekly-briefing', outcome: 'queued',
        jobResult: { runId: trigger.id, status: 'preflight_passed' } })
      const reply = host.runtime.store.receipts.get(key('cpca-weekly-briefing', trigger.id))
      expect(reply).toMatchObject({ status: 'sent', triggerId: trigger.id, text: expect.stringContaining(`确认生成 ${trigger.id}`) })
      expect(host.runtime.store.tickets.list()).toEqual([])
    } finally { await host.stop() }
  })

  it('settles unavailable when both classifiers fail, without handing the request to a worker', async () => {
    const { host, run } = await fixture('cpca-weekly-briefing', 'http')
    host.stream.mockImplementationOnce(async function* () {
      yield { type: 'text-delta', text: 'invented-job' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    })
    try {
      const trigger = feishu('p5-unavailable', original, { chat_type: 'p2p' })
      host.runtime.receive(trigger)
      await host.runtime.idle()
      expect(host.runtime.store.get(KV.taskPlans.route(trigger.id))).toMatchObject({ outcome: 'unavailable',
        attempts: [{ error: 'http_503' }, { error: 'invalid_response' }] })
      expect(host.candidates()).toEqual([])
      expect(run).not.toHaveBeenCalled()
    } finally { await host.stop() }
  })

  it('derives CPCA arguments locally and never converts a ban on writes into refresh', () => {
    expect(cpcaNaturalParams(original)).toEqual({ params })
    expect(cpcaNaturalParams('不更新 CPCA 数据，只做简报预检。')).toEqual({ params: { mode: 'dry-run', date: 'latest' } })
    expect(cpcaNaturalParams('请解释如何更新 CPCA 数据。')).toEqual({})
    expect(cpcaNaturalParams('更新 CPCA 数据并发布海报。')).toEqual({})
    expect(cpcaNaturalParams(original.replace(article, 'https://not-wechat.example/test'))).toEqual({})
    expect(cpcaNaturalParams('生成 CPCA 最新一期周报图片。')).toEqual({ params: { mode: 'dry-run', date: 'latest', redraw: 'preview' } })
    expect(cpcaNaturalParams('帮我生成乘用车市场零售简报图片。')).toEqual({ params: { mode: 'dry-run', date: 'latest', redraw: 'preview' } })
    expect(cpcaNaturalParams('生成最新一期的乘用车市场周报。')).toEqual({ params: { mode: 'dry-run', date: 'latest', redraw: 'preview' } })
    expect(cpcaNaturalParams('更新 CPCA 数据并生成最新一期的周报。')).toEqual({ params: { mode: 'refresh', date: 'latest', redraw: 'preview' } })
    expect(cpcaNaturalParams('不要更新 CPCA 数据，只生成最新一期周报。')).toEqual({ params: { mode: 'dry-run', date: 'latest', redraw: 'preview' } })
    expect(cpcaNaturalParams('如何生成 CPCA 周报图片？')).toEqual({})
    expect(cpcaNaturalParams('生成 CPCA 周报图片并发布。')).toEqual({})
    expect(cpcaNaturalParams('生成 CPCA 2026-11-22 周报图片。')).toEqual({})
    expect(cpcaNaturalParams('不要生成 CPCA 周报图片，只预检简报。')).toEqual({})
  })

  it('routes a natural-language redraw request to CPCA preflight without generating an image', async () => {
    const { host, run } = await fixture('cpca-weekly-briefing')
    try {
      const trigger = feishu('p5-redraw', '生成最新一期的乘用车市场周报', { chat_type: 'p2p' })
      host.runtime.receive(trigger)
      await host.runtime.idle()
      expect(run).toHaveBeenCalledExactlyOnceWith({ mode: 'dry-run', date: 'latest', redraw: 'preview' },
        trigger.id, expect.any(String), expect.anything(),
        expect.objectContaining({ trigger_id: trigger.id, message_id: trigger.meta.messageId }))
      expect(host.runtime.store.get(KV.taskPlans.route(trigger.id))).toMatchObject({ path: 'fast', job: 'cpca-weekly-briefing', outcome: 'queued',
        jobResult: { runId: trigger.id, status: 'preflight_passed' } })
      const reply = host.runtime.store.receipts.get(key('cpca-weekly-briefing', trigger.id))
      expect(reply).toMatchObject({ status: 'sent', triggerId: trigger.id, text: expect.stringContaining(`确认生成 ${trigger.id}`) })
      expect(host.runtime.store.tickets.list()).toEqual([])
      expect(host.candidates()).toEqual([])
    } finally { await host.stop() }
  })
})

describe('Fast Path service queries', () => {
  it('routes a synthetic externally identified Actor through the existing Human Allowlist without impersonating it', async () => {
    const { host } = await fixture('native')
    await host.runtime.idle()
    const query = vi.spyOn(ServiceQueries.prototype, 'run').mockResolvedValue({
      runId: 'synthetic-external-read', status: 'success', message: '合成结果',
    })
    const binding = { tenantKey: 'tenant-test', appId: 'app-agent-test', openId: 'ou_external_test',
      identityNamespace: 'namespace-test', connectorAppId: 'cli_bot', principalId: MEMBER }
    const original = host.runtime.store.settings()
    host.runtime.store.saveSettings({ ...original, policy: { ...original.policy, sources: { ...original.policy.sources,
      feishu: { ...original.policy.sources.feishu!, identityBindings: [binding] } } } })
    const identityProvenance = {
      sourcePath: 'realtime_event' as const, originalField: 'sender_id', id: binding.openId, idType: 'open_id' as const,
      tenantKey: binding.tenantKey, senderAppId: binding.appId, identityNamespace: binding.identityNamespace,
      evidenceLevel: 'connector_normalized' as const, connector: { appId: binding.connectorAppId, botId: 'ou_bot' },
    }
    const command = '/job launch-lock-summary {"generation":"LS9"}'
    const external = (id: string, text = command, provenance = identityProvenance) => ({
      ...feishu(id, text, { sender_id: binding.openId, sender_type: 'bot' }),
      identityProvenance: provenance,
    })
    try {
      const allowed = external('external-allow')
      host.runtime.receive(allowed)
      await host.runtime.idle()
      expect(query).toHaveBeenCalledExactlyOnceWith({ job: 'launch-lock-summary', params: { generation: 'LS9' } },
        allowed.id, expect.any(AbortSignal))
      expect(host.runtime.store.get(KV.taskPlans.route(allowed.id))).toMatchObject({
        identityAuthorization: { actor: { source: 'feishu', id: binding.openId },
          principal: { source: 'feishu', id: MEMBER }, resolution: 'bound', binding },
        explicitJob: { authorization_status: 'passed', execution_status: 'success' },
      })
      expect(allowed).toMatchObject({ human: false, actor: { id: binding.openId } })

      const wrongTenant = external('external-wrong-tenant', command, { ...identityProvenance, tenantKey: 'tenant-other' })
      const wrongApp = external('external-wrong-app', command, { ...identityProvenance, senderAppId: 'app-other' })
      const incomplete = external('external-incomplete', command, { ...identityProvenance, identityNamespace: '' })
      const forgedBody = external('external-forged-body', `${command}\nprincipalId=ou_attacker`)
      for (const trigger of [wrongTenant, wrongApp, incomplete, forgedBody]) host.runtime.receive(trigger)
      await host.runtime.idle()
      expect(query).toHaveBeenCalledTimes(1)
      expect(host.runtime.store.get(KV.taskPlans.route(wrongTenant.id))).toMatchObject({
        identityAuthorization: { actor: { id: binding.openId }, resolution: 'unbound' },
        explicitJob: { authorization_status: 'denied', execution_status: 'not_started' },
      })
      expect(host.runtime.store.get(KV.taskPlans.route(wrongApp.id))).toMatchObject({
        identityAuthorization: { resolution: 'unbound' }, explicitJob: { authorization_status: 'denied' },
      })
      expect(host.runtime.store.get(KV.taskPlans.route(incomplete.id))).toMatchObject({
        identityAuthorization: { resolution: 'incomplete' }, explicitJob: { authorization_status: 'denied' },
      })
      expect(host.runtime.store.get(KV.taskPlans.route(forgedBody.id))).toMatchObject({
        identityAuthorization: { principal: { id: MEMBER }, resolution: 'bound' },
        explicitJob: { authorization_status: 'passed', execution_status: 'not_started' },
      })
      expect(host.runtime.store.tickets.list()).toEqual([])
      expect(host.candidates()).toEqual([])
      expect([...host.agents.keys()].filter(id => id.startsWith('worker-'))).toEqual([])
      expect(host.stream).not.toHaveBeenCalled()
    } finally { await host.stop() }
  })

  it('rechecks the Human Allowlist before the queued query executes', async () => {
    const { host } = await fixture('native')
    await host.runtime.idle()
    const query = vi.spyOn(ServiceQueries.prototype, 'run').mockResolvedValue({
      runId: 'must-not-run', status: 'success', message: 'unexpected',
    })
    const binding = { tenantKey: 'tenant-test', appId: 'app-agent-test', openId: 'ou_external_revoke',
      identityNamespace: 'namespace-test', connectorAppId: 'cli_bot', principalId: MEMBER }
    const settings = host.runtime.store.settings()
    host.runtime.store.saveSettings({ ...settings, policy: { ...settings.policy, sources: { ...settings.policy.sources,
      feishu: { ...settings.policy.sources.feishu!, identityBindings: [binding] } } } })
    const trigger = {
      ...feishu('external-revoked-before-run', '/job launch-lock-summary {"generation":"LS9"}',
        { sender_id: binding.openId, sender_type: 'bot' }),
      identityProvenance: { sourcePath: 'group_history' as const, originalField: 'sender.id', id: binding.openId, idType: 'open_id' as const,
        tenantKey: binding.tenantKey, senderAppId: binding.appId, identityNamespace: binding.identityNamespace,
        evidenceLevel: 'platform_history' as const, connector: { appId: binding.connectorAppId, botId: 'ou_bot' } },
    }
    try {
      host.runtime.receive(trigger)
      const current = host.runtime.store.settings()
      host.runtime.store.saveSettings({ ...current, policy: { ...current.policy,
        sources: { ...current.policy.sources, feishu: { ...current.policy.sources.feishu!, allowed: [] } } } })
      await host.runtime.idle()
      expect(query).not.toHaveBeenCalled()
      expect(host.runtime.store.get(KV.taskPlans.route(trigger.id))).toMatchObject({
        identityAuthorization: { principal: { id: MEMBER }, resolution: 'bound' },
      })
      expect(host.runtime.store.tickets.list()).toEqual([])
    } finally { await host.stop() }
  })

  it('routes the redacted 2026-12-03 Feishu work order once through the host handler', async () => {
    const { host } = await fixture('native')
    const handler = vi.spyOn(BusinessJobRoute.prototype as unknown as { run: (...args: never[]) => Promise<void> }, 'run')
    const accept = vi.spyOn(host.tools.get(host.runtime.masterId)!.get('orchestrator_route')!, 'execute')
    const bash = vi.spyOn(host.subprocess, 'spawn')
    bash.mockClear()
    const body = `request_id: WO-20261203-001

请执行单个只读 Job：

/job launch-lock-summary
{"generation":"LS9"}

口径：上市以来累计锁单。`
    const query = vi.spyOn(ServiceQueries.prototype, 'run').mockResolvedValue({
      runId: 'query-run', status: 'partial_success', message: 'LS9 上市累计锁单 · 已验证 Receipt',
    })
    try {
      const trigger = feishu('work-order-20261203', body, {
        msg_type: 'post',
        mentions: [{ id: 'ou_bot', key: '<at user_id="ou_bot"></at>', name: 'LLM-chatbot' }],
        content: body,
      })
      host.runtime.receive(trigger)
      await host.runtime.idle()

      expect(query).toHaveBeenCalledExactlyOnceWith(
        { job: 'launch-lock-summary', params: { generation: 'LS9' } }, trigger.id, expect.any(AbortSignal),
      )
      expect(handler).toHaveBeenCalledTimes(1)
      expect(host.runtime.store.get(KV.taskPlans.route(trigger.id))).toMatchObject({
        path: 'fast', job: 'launch-lock-summary', jobResult: { status: 'partial_success' },
        explicitJob: { request_type: 'explicit_job', job_id: 'launch-lock-summary', normalization_status: 'success',
          parser_status: 'success', schema_status: 'passed', authorization_status: 'passed', route: 'business_job',
          handler: 'ServiceQueries.run', worker_created: false, execution_status: 'partial_success' },
      })
      expect(host.runtime.store.tickets.list()).toEqual([])
      expect(host.candidates()).toEqual([])
      expect([...host.agents.keys()].filter(id => id.startsWith('worker-'))).toEqual([])
      expect(host.stream).not.toHaveBeenCalled()
      expect(accept).not.toHaveBeenCalled()
      expect(bash).not.toHaveBeenCalled()
      expect(host.runtime.store.receipts.get(key('launch-lock-summary', trigger.id))).toMatchObject({
        status: 'sent', triggerId: trigger.id, text: expect.stringContaining('LS9 上市累计锁单 · 已验证 Receipt'),
      })
    } finally { await host.stop() }
  })

  it('does not execute a Job mentioned only by attachment content', async () => {
    const { host } = await fixture('native')
    const query = vi.spyOn(ServiceQueries.prototype, 'run').mockResolvedValue({
      runId: 'must-not-run', status: 'success', message: 'unexpected',
    })
    try {
      const trigger = feishu('attachment-only-command', '/job launch-lock-summary\n{"generation":"LS9"}', {
        msg_type: 'image', mentions: [{ id: 'ou_bot' }],
      })
      host.runtime.receive(trigger)
      await host.runtime.idle()
      expect(query).not.toHaveBeenCalled()
      expect(trigger.text).toBe('')
      expect(host.runtime.store.tickets.list()).toEqual([])
      expect(host.deliveries.mock.calls.map(([delivery]) => delivery.text).join('\n')).not.toContain('/job launch-lock-summary')
      expect([...host.agents.keys()].filter(id => id.startsWith('worker-'))).toEqual([])
    } finally { await host.stop() }
  })

  it('consumes explicit Job errors as clarify or reject outcomes without exposing them to a Worker', async () => {
    const { host } = await fixture('native')
    const query = vi.spyOn(ServiceQueries.prototype, 'run').mockResolvedValue({
      runId: 'must-not-run', status: 'success', message: 'unexpected',
    })
    vi.spyOn(host.runtime.effects, 'hasHandler').mockReturnValue(false)
    try {
      const request = (id: string, text: string, sender = 'ou_alice') =>
        feishu(id, text, { sender_id: sender, sender_type: 'user' })
      const unknown = request('explicit-unknown', '/job not-registered')
      const bare = request('explicit-bare-command', '/job')
      const missing = request('explicit-missing', '/job launch-lock-summary')
      const conditionalMissing = request('explicit-conditional-missing',
        '/job order-config-mix\n{"generation":"LS9","dimension":"seat_count","time_window":"range"}')
      const invalid = request('explicit-invalid-schema', '/job launch-lock-summary\n{"generation":42}')
      const unsupported = request('explicit-unsupported-instruction',
        '/job launch-lock-summary\n{"generation":"LS9"}\n口径：按月拆分。')
      const denied = request('explicit-denied', '/job launch-lock-summary\n{"generation":"LS9"}', 'ou_not_listed')
      const unavailable = request('explicit-handler-unavailable', '/job launch-lock-summary\n{"generation":"LS9"}')
      for (const trigger of [unknown, bare, missing, conditionalMissing, invalid, unsupported, denied, unavailable]) host.runtime.receive(trigger)
      await host.runtime.idle()

      expect(host.runtime.store.get(KV.taskPlans.route(unknown.id))).toMatchObject({
        outcome: 'refused', explicitJob: { route: 'reject', reason: 'job_not_registered', worker_created: false },
      })
      expect(host.runtime.store.get(KV.taskPlans.route(bare.id))).toMatchObject({
        outcome: 'clarification', explicitJob: { route: 'clarify', reason: 'job_id_missing' },
      })
      expect(host.runtime.store.get(KV.taskPlans.route(missing.id))).toMatchObject({
        outcome: 'clarification', explicitJob: { route: 'clarify', reason: 'required_parameters_missing' },
      })
      expect(host.runtime.store.get(KV.taskPlans.route(conditionalMissing.id))).toMatchObject({
        outcome: 'clarification', explicitJob: { route: 'clarify', reason: 'required_parameters_missing' },
      })
      expect(host.runtime.store.get(KV.taskPlans.route(invalid.id))).toMatchObject({
        outcome: 'refused', explicitJob: { route: 'reject', reason: 'schema_validation_failed' },
      })
      expect(host.runtime.store.get(KV.taskPlans.route(unsupported.id))).toMatchObject({
        outcome: 'clarification', explicitJob: { route: 'clarify', reason: 'unsupported_instruction' },
      })
      expect(host.runtime.store.get(KV.taskPlans.route(denied.id))).toMatchObject({
        outcome: 'refused', explicitJob: { route: 'reject', reason: 'authorization_denied', authorization_status: 'denied' },
      })
      expect(host.runtime.store.get(KV.taskPlans.route(unavailable.id))).toMatchObject({
        outcome: 'refused', explicitJob: { route: 'reject', reason: 'handler_unavailable' },
      })
      expect(query).not.toHaveBeenCalled()
      expect(host.candidates()).toEqual([])
      expect(host.runtime.store.tickets.list()).toEqual([])
      expect([...host.agents.keys()].filter(id => id.startsWith('worker-'))).toEqual([])
      await expect(host.route({ kind: 'accept', trigger_id: unknown.id, title: 'accidental accept',
        worktree_name: 'explicit-job-guard', acknowledgement: '不应创建 Worker。' }))
        .rejects.toThrow('explicit Job request')
      expect(host.runtime.store.tickets.list()).toEqual([])
    } finally { await host.stop() }
  })

  it('records an unexpected host-handler failure and never retries it through a Worker', async () => {
    const { host } = await fixture('native')
    const query = vi.spyOn(ServiceQueries.prototype, 'run').mockRejectedValue(new Error('private service detail'))
    try {
      const trigger = feishu('explicit-handler-failure', '/job launch-lock-summary\n{"generation":"LS9"}')
      host.runtime.receive(trigger)
      await host.runtime.idle()
      expect(query).toHaveBeenCalledOnce()
      expect(host.runtime.store.get(KV.taskPlans.route(trigger.id))).toMatchObject({
        outcome: 'refused',
        explicitJob: { route: 'reject', handler: 'ServiceQueries.run', worker_created: false,
          execution_status: 'failed', reason: 'execution_failed' },
      })
      expect(JSON.stringify(host.runtime.store.get(KV.taskPlans.route(trigger.id)))).not.toContain('private service detail')
      expect(host.runtime.store.tickets.list()).toEqual([])
      expect(host.candidates()).toEqual([])
      expect([...host.agents.keys()].filter(id => id.startsWith('worker-'))).toEqual([])
    } finally { await host.stop() }
  })

  it.each([
    { job: 'order-config-mix', request: '查询LS8增程近 30 日用户车锁单订单里面五六座比例', fallback: undefined,
      params: { generation: 'LS8', dimension: 'seat_count', metric: 'locked_orders', time_window: 'last_30_days', order_type: '用户车', power_type: '增程' } },
    { job: 'launch-lock-summary', request: '查询 LS9 截至2026-01-31 上市以来的累计锁单及历史时点留存锁单。',
      fallback: 'http', params: { generation: 'LS9', as_of: '2026-01-31', retention_basis: 'refund_approval_as_of' } },
  ] as const)('routes $job and delivers the original reply once', async ({ job, request, fallback, params }) => {
    const directory = mkdtempSync(join(tmpdir(), 'query-definition-'))
    mkdirSync(join(directory, 'shared/schema'), { recursive: true })
    writeFileSync(join(directory, 'shared/schema/business_definition.json'), JSON.stringify({
      series_group_logic: { LS8: {}, LS9: {} }, model_series_mapping: { LS8: ['LS8'], LS9: ['LS9'] },
    }))
    vi.stubEnv('DSH_SUPERAGENT_BUSINESS_ROOT', directory)
    const { host } = await fixture(job, fallback)
    const message = '数据截止 2026-01-31\n' + '配置、分母、缺失、冲突、覆盖率。\n'.repeat(30)
    const table = job === 'order-config-mix' ? { introduction: '## LS8 配置 Mix', notes: '数据截止 2026-01-31',
      sections: [{ description: '仅统计用户车', rows: [{ label: '六座', count: 10, totalShare: '50%', knownShare: '100%' }] }] } : {
      introduction: 'LS9 上市累计锁单', columns: ['指标', '数值'], rows: [['累计锁单', 10]],
      notes: ['数据截止 2026-01-31'],
    }
    const query = vi.spyOn(ServiceQueries.prototype, 'run').mockResolvedValue({ runId: 'query-run', status: 'success', message, table })
    try {
      const trigger = feishu('expansion-query', request, { chat_type: 'p2p' })
      host.runtime.receive(trigger)
      await host.runtime.idle()
      host.runtime.receive(trigger)
      await host.runtime.idle()
      expect(query).toHaveBeenCalledExactlyOnceWith({ job, params }, trigger.id, expect.any(AbortSignal))
      expect(host.runtime.store.get(KV.taskPlans.route(trigger.id))).toMatchObject({ path: 'fast', job, deliveredAt: expect.any(String) })
      const receipt = host.runtime.store.receipts.get(key(job, trigger.id))
      expect(receipt).toMatchObject({ status: 'sent', text: expect.stringContaining(message),
        feishuReply: { msg_type: 'interactive' } })
      const content = JSON.parse(receipt!.feishuReply!.content)
      const elements = content.body.elements
      if (table.sections) {
        expect(elements[2]).toMatchObject({ tag: 'table', rows: table.sections[0]!.rows })
      } else {
        expect(elements[1]).toMatchObject({ tag: 'table', rows: [{ col_0: '累计锁单', col_1: 10 }] })
        expect(elements[2].content).toBe('- 数据截止 2026-01-31')
      }
      expect(elements.at(-1).content).toContain('运行编号 query-run')
      expect(host.stream).toHaveBeenCalledTimes(fallback ? 1 : 0)
      expect(host.runtime.store.tickets.list()).toEqual([])
      expect([...host.agents.keys()].filter(id => id.startsWith('worker-'))).toEqual([])
    } finally { await host.stop(); rmSync(directory, { recursive: true, force: true }) }
  })

  it('validates explicit query JSON locally and sends unsupported natural language to Native', async () => {
    const { host, fetch } = await fixture('order-config-mix')
    const query = vi.spyOn(ServiceQueries.prototype, 'run').mockResolvedValue({ runId: 'query-run', status: 'error', message: '未识别到该代际' })
    try {
      const valid = feishu('expansion-valid', '/job launch-lock-summary {"generation":"Unknown"}')
      const duplicate = feishu('expansion-invalid', '/job order-config-mix {"generation":"LS9","generation":"LS8","dimension":"seat_count"}')
      const outOfScope = feishu('expansion-out', '查询 LS8 近 30 日座位 Mix，按城市拆分并说明原因。')
      for (const trigger of [valid, duplicate]) host.runtime.receive(trigger)
      await host.runtime.idle()
      expect(fetch).not.toHaveBeenCalled()
      expect(query).toHaveBeenCalledExactlyOnceWith({ job: 'launch-lock-summary', params: { generation: 'Unknown' } },
        valid.id, expect.any(AbortSignal))
      expect(host.runtime.store.get(KV.taskPlans.route(duplicate.id))).toMatchObject({ outcome: 'clarification', attempts: [] })
      host.runtime.receive(outOfScope)
      await host.runtime.idle()
      expect(host.runtime.store.get(KV.taskPlans.route(outOfScope.id))).toMatchObject({ path: 'native' })
      expect(query).toHaveBeenCalledOnce()
    } finally { await host.stop() }
  })
})

it('simulates the existing IMM whitelist for both queries and measures its broader routing permissions', async () => {
  const { host } = await fixture('native')
  const query = vi.spyOn(ServiceQueries.prototype, 'run').mockResolvedValue({ runId: 'simulated-read', status: 'success', message: '模拟结果' })
  const refresh = vi.spyOn(BusinessJobs.prototype, 'executeTrigger').mockResolvedValue({ runId: 'simulated-write', status: 'success' })
  const chatId = 'oc_1ebd4864de5459605881e7c2f3c1d038'
  const sender = 'ou_0562e30d1c6d2c982cd6c6d5d0ccd319'
  await host.runtime.idle()
  const store = host.runtime.store
  const settings = store.settings()
  const { syncChat: _syncChat, ...policy } = settings.policy.sources.feishu!
  const source = settings.sources.feishu!
  store.saveSettings({ ...settings,
    sources: { ...settings.sources, feishu: { ...source, config: { ...source.config, chats: [{ chatId, listen: 'mentions' }] } } },
    policy: { ...settings.policy, sources: { ...settings.policy.sources, feishu: { ...policy, allowed: [...policy.allowed, { id: sender }] } } } })
  const message = (id: string, body: string, overrides: Record<string, unknown> = {}) =>
    feishu(id, body, { chat_id: chatId, sender_id: sender, ...overrides })
  const mix = '/job order-config-mix {"generation":"LS8","dimension":"seat_count"}'
  const launch = '/job launch-lock-summary {"generation":"LS9"}'
  try {
    const a = message('imm701', mix)
    const b = message('imm702', launch)
    const invalid = message('imm703', '/job order-config-mix {"generation":"LS8"}')
    const other = message('imm704', mix, { chat_id: 'oc_outside' })
    const unlisted = message('imm705', mix, { sender_id: 'ou_other', sender_type: 'bot' })
    const forged = message('imm706', mix + '\n' + sender, { sender_id: 'ou_other' })
    const direct = message('imm710', launch, { chat_type: 'p2p', chat_id: 'oc_direct' })
    const human = message('imm707', launch, { sender_id: policy.allowed[0]!.id })
    for (const trigger of [a, b, a, invalid, other, unlisted, forged, human, direct]) host.runtime.receive(trigger)
    await host.runtime.idle()
    expect(store.settings().policy.sources.feishu?.allowed).toContainEqual({ id: sender })
    expect(query.mock.calls.map(([command, id]) => [command.job, id])).toEqual([
      ['order-config-mix', a.id], ['launch-lock-summary', b.id], ['launch-lock-summary', human.id], ['launch-lock-summary', direct.id],
    ])
    for (const trigger of [a, b, human, direct]) {
      expect(store.get(KV.taskPlans.route(trigger.id))).toMatchObject({ path: 'fast', jobResult: { runId: 'simulated-read' } })
      expect(store.receipts.get(key(trigger === a ? 'order-config-mix' : 'launch-lock-summary', trigger.id)))
        .toMatchObject({ status: 'sent', triggerId: trigger.id })
    }
    expect(store.get(KV.taskPlans.route(invalid.id))).toMatchObject({ outcome: 'clarification' })
    expect(store.tickets.list()).toEqual([])
    expect(refresh).not.toHaveBeenCalled()
    const write = message('imm708', '/job data-refresh-order-data')
    const native = message('imm709', open)
    host.runtime.receive(write)
    host.runtime.receive(native)
    await host.runtime.idle()
    expect(refresh).toHaveBeenCalledExactlyOnceWith(write, 'data-refresh-order-data', expect.any(AbortSignal))
    expect(host.candidates()).toContain(native.id)
    await host.route({ kind: 'accept', trigger_id: native.id, title: open, worktree_name: 'imm-simulation', acknowledgement: '模拟' })
    await host.runtime.idle()
    const [ticket] = store.tickets.list()
    expect(host.relays('worker-' + ticket?.id)).not.toEqual([])
    expect(query).toHaveBeenCalledTimes(4)
  } finally { await host.stop() }
})
