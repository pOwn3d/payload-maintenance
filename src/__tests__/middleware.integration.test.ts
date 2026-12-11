/**
 * The middleware against a real Payload (throwaway SQLite, real HTTP handler)
 * on a host that sets `serverURL`: its internal calls are routed to
 * `handleEndpoints`, so Payload's own CSRF and the plugin's limits apply.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { NextRequest } from 'next/server'
import { buildConfig, getPayload, handleEndpoints, type Payload, type SanitizedConfig } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { maintenancePlugin } from '../plugin.js'
import { INTERNAL_TICKET_HEADER, signInternalTicket } from '../utils/bypassToken.js'

const ORIGIN = 'http://localhost:3000'
const SECRET = 'throwaway-secret'

let directory: string
let config: SanitizedConfig
let payload: Payload
let token: string

const api = (url: string, init?: RequestInit) =>
  handleEndpoints({ config, request: new Request(url, init) })

/** A fresh middleware instance: the status cache is process-wide. */
const makeMiddleware = async () => {
  vi.resetModules()
  const { createMaintenanceMiddleware } = await import('../middleware/maintenanceMiddleware.js')
  return createMaintenanceMiddleware({ cacheDuration: 0 })
}

const visit = (headers: Record<string, string> = {}) =>
  new NextRequest(`${ORIGIN}/blog`, { headers })

beforeAll(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'maint-middleware-'))
  config = await buildConfig({
    secret: SECRET,
    serverURL: ORIGIN,
    telemetry: false,
    typescript: { autoGenerate: false },
    logger: { options: { level: 'silent' } },
    db: sqliteAdapter({ client: { url: `file:${path.join(directory, 'host.db')}` } }),
    collections: [
      { slug: 'users', auth: true, fields: [] },
      { slug: 'media', upload: { staticDir: path.join(directory, 'media') }, fields: [] },
    ],
    plugins: [maintenancePlugin()],
  })
  payload = await getPayload({ config })
  const credentials = { email: 'admin@example.test', password: 'throwaway-password' }
  await payload.create({ collection: 'users', data: credentials })
  token = (await payload.login({ collection: 'users', data: credentials })).token!
  await payload.updateGlobal({ slug: 'maintenance', data: { enabled: true } as never })
  vi.stubEnv('PAYLOAD_SECRET', SECRET)
  vi.stubGlobal('fetch', (input: unknown, init?: RequestInit) => api(String(input), init))
}, 120_000)

afterAll(async () => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  await payload?.destroy()
  fs.rmSync(directory, { recursive: true, force: true })
})

describe('middleware on a host with serverURL', () => {
  it('serves the site to a signed-in administrator', async () => {
    const middleware = await makeMiddleware()
    expect(await middleware(visit({ cookie: `payload-token=${token}` }))).toBeNull()
  })

  it('keeps the maintenance page for everyone else', async () => {
    const middleware = await makeMiddleware()
    expect((await middleware(visit()))?.status).toBe(503)
  })

  it('still reads the status once visitors have used up the public limit', async () => {
    await payload.updateGlobal({ slug: 'maintenance', data: { enabled: false } as never })
    // No forwarding header, like the internal call: both land in the same bucket.
    const publicStatus = () =>
      api(`${ORIGIN}/api/maintenance/status`, {
        headers: { 'x-forwarded-for': '127.0.0.1' },
      })
    for (let i = 0; i < 60; i++) await publicStatus()
    expect((await publicStatus()).status).toBe(429)
    // Only a ticket signed with the Payload secret and still valid is exempt.
    const soon = Date.now() + 60_000
    for (const ticket of [
      'true',
      `${soon}.forged`,
      await signInternalTicket('another-secret', soon),
      await signInternalTicket(SECRET, Date.now() - 1),
    ]) {
      const answer = await api(`${ORIGIN}/api/maintenance/status`, {
        headers: { 'x-forwarded-for': '127.0.0.1', [INTERNAL_TICKET_HEADER]: ticket },
      })
      expect(answer.status, ticket).toBe(429)
    }
    await payload.updateGlobal({ slug: 'maintenance', data: { enabled: true } as never })

    vi.stubGlobal('fetch', (input: unknown, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      headers.set('x-forwarded-for', '127.0.0.1')
      return api(String(input), { ...init, headers })
    })
    const middleware = await makeMiddleware()
    expect((await middleware(visit()))?.status).toBe(503)
  })
})
