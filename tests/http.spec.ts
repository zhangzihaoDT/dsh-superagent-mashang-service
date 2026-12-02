import { expect, it, vi } from 'vitest'
import { z } from 'zod'
import { registerHttp } from '../src/app/http.ts'
import { PromptConflict } from '../src/app/prompts.ts'
import { SettingsConflict } from '../src/app/settings.ts'
import type { HttpHost } from '../src/app/http.ts'
import type { Api } from '../src/app/api.ts'
import { SettingsSchema } from '../src/policy.ts'
import { SetupError } from '../src/setup.ts'

type Handler = (req: unknown, res: unknown) => Promise<void>
type Headers = Record<string, string | undefined>
/** Mount management HTTP routes on a fake web server and return a request helper that includes default panel headers. */
function serve(runtime: Partial<Record<keyof HttpHost, unknown>>, host = '127.0.0.1',
  requestRejection: ((req: { headers: Headers }) => 401 | 403 | undefined) | null = () => undefined,
  onBody = () => {}) {
  let handler: Handler = async () => {}
  const ctx = { get: () => requestRejection && { requestRejection }, webServer: { host, port: 3082, register: (route: { handler: Handler }) => { handler = route.handler; return () => {} } } }
  registerHttp(ctx as never, runtime as unknown as HttpHost)
  return async (method: string, path: string, body?: unknown, headers: Headers = {}) => {
    let status = 0, text = ''
    const chunks = body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]
    const sent = Object.fromEntries(Object.entries({ host: '127.0.0.1:3082', 'x-orchestrator-request': '1', ...headers }).filter(([,
      value]) => value !== undefined))
    const req = { method, url: `/orchestrator/api/${path}`, headers: sent, async *[Symbol.asyncIterator]() { onBody(); yield* chunks } }
    await handler(req, { writeHead: (code: number) => { status = code }, end: (data: string) => { text = data } })
    return { status, body: JSON.parse(text) as Record<string, unknown> }
  }
}

const operations = {
  'GET state': 'state',
  'GET overview': 'overview',
  'GET search': 'search?q=synthetic',
  'GET sources': 'sources',
  'GET settings': 'settings',
  'POST sources/:id/labels': 'sources/synthetic/labels',
  'GET threads': 'threads',
  'GET threads/:key': 'threads/synthetic%3A1%2F2',
  'POST threads/:key/unsubscribe': 'threads/synthetic%3A1%2F2/unsubscribe',
  'POST triggers/:id/requeue': 'triggers/synthetic/requeue',
  'GET decisions': 'decisions',
  'POST decisions/:id/dismiss': 'decisions/synthetic/dismiss',
  'GET tickets': 'tickets',
  'GET tickets/:id': 'tickets/synthetic',
  'POST tickets/:id/retry': 'tickets/synthetic/retry',
  'POST tickets/:id/stop': 'tickets/synthetic/stop',
  'POST executor/pause': 'executor/pause',
  'PUT settings/:block': 'settings/executor',
  'GET policy/history': 'policy/history',
  'POST policy-sync/:id': 'policy-sync/synthetic',
  'POST setup/check': 'setup/check',
  'GET models': 'models',
  'GET prompts': 'prompts',
  'PUT prompts': 'prompts',
  'POST prompts/preview': 'prompts/preview',
} satisfies Record<keyof Api, string>

const panelAuth = ({ headers }: { headers: Headers }) => headers.cookie === 'fixture=valid' ? undefined : 401

it.each(Object.entries(operations))('%s authenticates before readiness, body reads and handler entry', async (operation, path) => {
  const method = operation.split(' ')[0]!
  const enter = vi.fn(() => { throw new Error('Synthetic handler boundary') })
  const ready = vi.fn(() => Promise.resolve())
  const bodyRead = vi.fn()
  const auth = vi.fn(panelAuth)
  // Fail on any runtime dependency the handler touches. No real runner, approval service or filesystem is connected.
  const store = new Proxy({}, { get: enter })
  const runtime = new Proxy({}, { get(_target, key) {
    if (key === 'store') return store
    if (key === 'ready') return ready()
    return enter()
  } })
  const call = serve(runtime, '127.0.0.1', auth, bodyRead)
  const payload = { paused: true, revision: 0, value: {}, config: {}, baseRevision: 0 }
  for (const cookie of [undefined, 'fixture=invalid']) {
    expect(await call(method, path, payload, { cookie })).toEqual({ status: 401, body: { error: 'Authentication required' } })
  }
  expect(auth).toHaveBeenCalledTimes(2)
  expect(ready).not.toHaveBeenCalled()
  expect(bodyRead).not.toHaveBeenCalled()
  expect(enter).not.toHaveBeenCalled()
  expect(await call(method, path, payload, { cookie: 'fixture=valid' }))
    .toEqual({ status: 500, body: { error: 'Synthetic handler boundary' } })
  expect(ready).toHaveBeenCalledOnce()
  expect(enter).toHaveBeenCalledOnce()
})

it('fails closed when host authentication is unavailable or forbids the request', async () => {
  const runtime = { get ready() { throw new Error('Unexpected runtime access') } }
  expect(await serve(runtime, '127.0.0.1', null)('GET', 'state')).toMatchObject({ status: 503 })
  expect(await serve(runtime, '127.0.0.1', () => 403)('GET', 'state')).toMatchObject({ status: 403 })
})

it('authenticates before decoding malformed dynamic parameters', async () => {
  const call = serve({ ready: Promise.resolve() }, '127.0.0.1', panelAuth)
  const path = 'tickets/%ZZ'
  expect(await call('GET', path)).toMatchObject({ status: 401 })
  expect(await call('GET', path, undefined, { cookie: 'fixture=valid' })).toMatchObject({ status: 400 })
})

it('answers each kind of failure with its own status', async () => {
  const saves: unknown[] = []
  const call = serve({
    ready: Promise.resolve(),
    store: { tickets: { get: () => undefined }, blockRevision: () => 0 },
    sources: { instances: () => [{ id: 'github' }] },
    settings: { save: async (...args: unknown[]) => {
      saves.push(args)
      if (args[1] === 'stale') throw new SettingsConflict('Settings changed. Reload before saving.')
      if (args[1] === 'invalid') z.object({ maxWorkers: z.number() }).parse({})
      if (args[1] === 'refused') throw new SetupError('agentCliUnset')
      if (args[1] === 'broken') throw new Error('disk full')
      return { saved: true, revision: 1, restarting: false }
    } },
  })
  expect(await call('PUT', 'settings/executor', { value: 'stale', revision: 0 })).toMatchObject({ status: 409 })
  expect(await call('PUT', 'settings/executor', { value: 'invalid', revision: 0 })).toMatchObject({ status: 400, body: { issues: [{ path: 'maxWorkers' }] } })
  expect(await call('PUT', 'settings/source:github', { value: 'refused', revision: 0 })).toMatchObject({ status: 400, body: { setup: { code: 'agentCliUnset', place: 'github' } } })
  expect(await call('PUT', 'settings/executor', { value: 'broken', revision: 0 })).toEqual({ status: 500, body: { error: 'disk full' } })
  // Block names are validated before calling settings.save: reject unknown blocks or non-existent Sources.
  expect(await call('PUT', 'settings/pause', { value: {}, revision: 0 })).toMatchObject({ status: 400 })
  expect(await call('PUT', 'settings/source:feishu', { value: {}, revision: 0 })).toEqual({ status: 404, body: { error: 'Source not found' } })
  expect(saves).toHaveLength(4)
  expect(await call('POST', 'tickets/t9/retry')).toEqual({ status: 404, body: { error: 'Ticket not found' } })
  expect(await call('GET', 'nothing/here')).toEqual({ status: 404, body: { error: 'Unknown operation' } })
  expect(await call('POST', 'executor/pause', 'not json')).toEqual({ status: 400, body: { error: 'The request body is not JSON' } })
})

it('decodes path parameters and parses each route\'s query', async () => {
  const seen: unknown[] = []
  const call = serve({
    ready: Promise.resolve(),
    store: { settings: () => SettingsSchema.parse({}),
      read: { decisions: (filter: unknown, offset: number, limit: number) => { seen.push({ filter, offset, limit }); return { items: [], more: false } } } },
    links: () => () => ({ url: '', label: { zh: '', en: '' } }),
    engine: { unsubscribe: (key: string) => { seen.push(key); return true } },
    sessions: { delivery: async () => 'injected' },
  })
  expect(await call('POST', `threads/${encodeURIComponent('feishu:oc_1:om/root')}/unsubscribe`)).toMatchObject({ status: 200, body: { context_delivery: 'injected' } })
  // Invalid offsets default to 0, and limits above the route maximum are clamped.
  expect(await call('GET', 'decisions?kind=accept%2Creopen&limit=500&offset=x&window=24h')).toEqual({ status: 200, body: { items: [], next_offset: null } })
  expect(seen).toEqual(['feishu:oc_1:om/root', { filter: { kinds: ['accept', 'reopen'], since: expect.any(String) }, offset: 0, limit: 200 }])
})

it('answers only a same-origin request from the panel on the loopback address', async () => {
  const call = serve({ ready: Promise.resolve(), sessions: { delivery: async () => 'injected' }, engine: { unsubscribe: () => true } })
  const post = (headers: Headers) => call('POST', 'threads/github%3A1/unsubscribe', undefined, headers)
  for (const headers of [{ 'x-orchestrator-request': undefined }, { host: 'evil.example:3082' }, { host: '127.0.0.1:9999' },
    { origin: 'http://evil.example' }, { host: 'localhost:3082', origin: 'http://127.0.0.1:3082' }]) {
    expect(await post(headers), JSON.stringify(headers)).toEqual({ status: 403,
      body: { error: 'Same-origin management request required' } })
  }
  expect(await post({ host: 'localhost:3082', origin: 'http://localhost:3082' })).toMatchObject({ status: 200 })
  // Management routes require a loopback Web server.
  expect(() => serve({}, '0.0.0.0')).toThrow('Orchestrator management requires a loopback Web server')
})

it('answers a prompt save that lost a race with 409, and a settings body over 128 KiB with 400', async () => {
  const saves: unknown[] = []
  const call = serve({
    ready: Promise.resolve(),
    machine: { promptMaxChars: { get: () => 100_000 } },
    store: { atomic: (work: () => unknown) => work(), blockRevision: () => 0 },
    prompts: { save: () => { throw new PromptConflict('Prompt version changed to 3; compare the latest version before saving') } },
    sessions: { notify: () => {}, delivery: async () => 'injected' },
    settings: { save: async (...args: unknown[]) => { saves.push(args); return { saved: true, revision: 1, restarting: false } } },
  })
  expect(await call('PUT', 'prompts', { config: {}, baseRevision: 2 }))
    .toEqual({ status: 409, body: { error: 'Prompt version changed to 3; compare the latest version before saving' } })
  const value = { prepare: 'x'.repeat(128 * 1024) }
  expect(await call('PUT', 'settings/executor', { value, revision: 0 })).toEqual({ status: 400,
    body: { error: `Request exceeds ${128 * 1024} bytes` } })
  expect(saves).toEqual([])
})
