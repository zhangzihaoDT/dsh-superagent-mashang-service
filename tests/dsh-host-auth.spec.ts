import { EventEmitter } from 'node:events'
import { Duplex, Readable } from 'node:stream'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it, vi } from 'vitest'
import { registerHttp, type HttpHost } from '../src/app/http.ts'

const installedModules = process.env.DSH_AUTH_TEST_MODULES
const host = '127.0.0.1:3082'
type Handler = (request: unknown, response: unknown) => unknown
type Upgrade = (request: unknown, socket: Duplex, head: Buffer) => unknown

it.skipIf(!installedModules)('uses the installed DSH login, cookie, native API and WebSocket admission in isolation', async () => {
  // Load only package code. Credentials are generated in memory and the HTTP transport never binds a port.
  const load = (name: string) => import(pathToFileURL(resolve(installedModules!, '@deepseek-ai', name, 'lib/index.js')).href)
  const { Context } = await load('cordis')
  const connectionPlugin = await load('dsh-client-connection')
  const { TypertGatewayService } = await load('dsh-api-gateway')
  const ctx = new Context()
  const routes = new Map<string, Handler>()
  const upgrades = new Map<string, Upgrade>()
  ctx.reflect.provide('credentials', { modifyRecord: (_key: string, change: (current: undefined) => unknown) => change(undefined) })
  ctx.reflect.provide('webServer', { host: '127.0.0.1', protocol: 'http:', port: 3082,
    register: ({ path, handler }: { path: string; handler: Handler }) => { routes.set(path, handler); return () => routes.delete(path) },
    registerUpgrade: ({ path, handler }: { path: string; handler: Upgrade }) => { upgrades.set(path, handler); return () => upgrades.delete(path) } })
  await connectionPlugin.apply(ctx, {})
  new TypertGatewayService(ctx, { websocketHeartbeatIntervalMs: 60_000, streamInboxBytes: 65536 })
  const connection = ctx.get('connection')
  const native = vi.fn(() => new Response('synthetic native response'))
  connection.fetch.register({ path: '/api/synthetic', methods: ['GET'], requestBody: 'buffered', fetch: native })
  registerHttp(ctx, {
    store: {}, ready: Promise.resolve(), models: async () => ({ items: [] }),
    machine: {},
  } as unknown as HttpHost)

  async function request(handler: Handler, url: string, cookie?: string) {
    const headers = { host, 'x-orchestrator-request': '1', ...(cookie && { cookie }) }
    const req = Object.assign(Readable.from([]), { method: 'GET', url, headers })
    let status = 200
    let responseHeaders: Record<string, string> = {}
    const chunks: string[] = []
    const res = Object.assign(new EventEmitter(), {
      writeHead(code: number, values = {}) { status = code; responseHeaders = values },
      write(value: string | Uint8Array) { chunks.push(Buffer.from(value).toString()); return true },
      end(value?: string) { if (value) chunks.push(value) },
    })
    await handler(req, res)
    return { status, responseHeaders, body: chunks.join('') }
  }
  const index: Handler = (req, res) => connection.authorizeIndex(req, res)
  const origin = `http://${host}`
  expect((await request(index, '/')).status).toBe(401)
  const login = await request(index, connection.authenticatedUrl(origin))
  expect(login.status).toBe(303)
  const cookie = login.responseHeaders['set-cookie']?.split(';')[0]
  expect(Boolean(cookie)).toBe(true)
  const invalidCookie = cookie!.split('=')[0] + '=invalid'
  const orchestrator = routes.get('/orchestrator')!
  const api = routes.get('/api')!
  for (const credential of [undefined, invalidCookie]) {
    expect((await request(orchestrator, '/orchestrator/api/models', credential)).status).toBe(401)
    expect((await request(api, '/api/synthetic', credential)).status).toBe(401)
  }
  expect(native).not.toHaveBeenCalled()
  expect((await request(index, '/', cookie)).status).toBe(200)
  expect(await request(orchestrator, '/orchestrator/api/models', cookie))
    .toMatchObject({ status: 200, body: '{"items":[]}' })
  expect((await request(api, '/api/synthetic', cookie)).body).toBe('synthetic native response')
  expect(native).toHaveBeenCalledOnce()

  for (const [credential, status] of [[undefined, 401], [invalidCookie, 401], [cookie, 101]] as const) {
    const output: string[] = []
    const socket = Object.assign(new Duplex({
      read() {},
      write(chunk: Buffer, _encoding, done) { output.push(chunk.toString()); done() },
    }), { setTimeout() {}, setNoDelay() {} })
    const headers = { host, origin, upgrade: 'websocket', connection: 'Upgrade', 'sec-websocket-version': '13',
      'sec-websocket-key': Buffer.alloc(16).toString('base64'), ...(credential && { cookie: credential }) }
    upgrades.get('/api/remote.mux')!({ method: 'GET', url: '/api/remote.mux', headers }, socket, Buffer.alloc(0))
    socket.destroy()
    expect(output[0]?.split(' ')[1]).toBe(String(status))
  }
})
