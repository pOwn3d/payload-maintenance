/**
 * Rights and scheduled windows, through a real Payload on a throwaway SQLite file and its real HTTP
 * handler. The host has a single `users` collection with a role, and an
 * `access.admin` that accepts administrators only.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { NextRequest } from 'next/server'
import {
  buildConfig,
  getPayload,
  handleEndpoints,
  type Payload,
  type SanitizedConfig,
} from 'payload'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { maintenancePlugin } from '../plugin.js'

const COLLECTIONS = [
  'maintenance-subscribers',
  'maintenance-history',
  'maintenance-analytics',
  'maintenance-webhook-logs',
]

const ADMIN_ROUTES: Array<[string, string, unknown?]> = [
  ['POST', '/maintenance/toggle'],
  ['GET', '/maintenance/stats'],
  ['GET', '/maintenance/subscribers/export'],
  ['GET', '/maintenance/analytics'],
  ['DELETE', '/maintenance/analytics/purge'],
  ['POST', '/maintenance/schedule-check'],
  ['POST', '/maintenance/presets/apply', { presetId: 'unknown-preset' }],
]

const writers: Array<string | undefined> = []
/** Runs once, between the moment a write is decided and the moment it is saved. */
let beforeNextWrite: (() => void) | undefined
let directory: string
let config: SanitizedConfig
let payload: Payload
const tokens: Record<'admin' | 'customer', string> = { admin: '', customer: '' }

const call = async (who: 'admin' | 'customer', method: string, route: string, body?: unknown) =>
  handleEndpoints({
    config,
    request: new Request(`http://localhost/api${route}`, {
      method,
      headers: { Authorization: `JWT ${tokens[who]}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  })

const lastHistoryAuthor = async () => {
  const history = await payload.find({
    collection: 'maintenance-history' as never,
    sort: '-createdAt',
    limit: 1,
  })
  return (history.docs[0] as { triggeredBy?: string } | undefined)?.triggeredBy
}

beforeAll(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'maint-rights-'))
  config = await buildConfig({
    secret: 'throwaway-secret',
    telemetry: false,
    typescript: { autoGenerate: false },
    logger: { options: { level: 'silent' } },
    db: sqliteAdapter({ client: { url: `file:${path.join(directory, 'host.db')}` } }),
    collections: [
      {
        slug: 'users',
        auth: { useAPIKey: true },
        access: {
          admin: ({ req }) => (req.user as { role?: string } | null)?.role === 'admin',
          create: () => true,
        },
        fields: [{ name: 'role', type: 'text' }],
      },
      { slug: 'media', upload: { staticDir: path.join(directory, 'media') }, fields: [] },
    ],
    plugins: [
      maintenancePlugin(),
      // A host hook on the global, to see who each write is attributed to.
      (incoming) => ({
        ...incoming,
        globals: incoming.globals?.map((global) => ({
          ...global,
          hooks: {
            ...global.hooks,
            beforeValidate: [
              ...(global.hooks?.beforeValidate ?? []),
              ({ data }) => {
                beforeNextWrite?.()
                beforeNextWrite = undefined
                return data
              },
            ],
            afterChange: [
              ...(global.hooks?.afterChange ?? []),
              ({ req }) => {
                writers.push(req.user?.email as string | undefined)
              },
            ],
          },
        })),
      }),
    ],
  })
  payload = await getPayload({ config })
  for (const [who, role] of [
    ['admin', 'admin'],
    ['customer', 'customer'],
  ] as const) {
    const credentials = { email: `${who}@example.test`, password: 'throwaway-password' }
    await payload.create({ collection: 'users', data: { ...credentials, role } as never })
    tokens[who] = (await payload.login({ collection: 'users', data: credentials })).token!
  }
}, 120_000)

afterAll(async () => {
  await payload?.destroy()
  fs.rmSync(directory, { recursive: true, force: true })
})

describe('an account Payload refuses in the admin panel', () => {
  it('is refused on every admin endpoint', async () => {
    for (const [method, route, body] of ADMIN_ROUTES) {
      expect((await call('customer', method, route, body)).status, `${method} ${route}`).toBe(401)
    }
  })

  it('cannot read or write the global', async () => {
    expect((await call('customer', 'GET', '/globals/maintenance')).status).toBe(403)
    expect(
      (await call('customer', 'POST', '/globals/maintenance', { enabled: true })).status,
    ).toBe(403)
  })

  it('cannot reach the plugin collections', async () => {
    for (const slug of COLLECTIONS) {
      expect((await call('customer', 'GET', `/${slug}`)).status, slug).toBe(403)
      expect((await call('customer', 'POST', `/${slug}`, {})).status, slug).toBe(403)
    }
  })
})

describe('the middleware during maintenance', () => {
  const visit = async (who: 'admin' | 'customer') => {
    vi.resetModules()
    const { createMaintenanceMiddleware } = await import('../middleware/maintenanceMiddleware.js')
    return createMaintenanceMiddleware({ cacheDuration: 0 })(
      new NextRequest('http://localhost/blog', {
        headers: { cookie: `payload-token=${tokens[who]}` },
      }),
    )
  }

  beforeAll(async () => {
    vi.stubGlobal('fetch', (input: unknown, init?: RequestInit) =>
      handleEndpoints({ config, request: new Request(String(input), init) }),
    )
    await payload.updateGlobal({ slug: 'maintenance', data: { enabled: true } as never })
  })

  afterAll(async () => {
    vi.unstubAllGlobals()
    await payload.updateGlobal({ slug: 'maintenance', data: { enabled: false } as never })
  })

  it('keeps the maintenance page for an account Payload refuses in the admin panel', async () => {
    expect((await visit('customer'))?.status).toBe(503)
  })

  it('serves the site to an administrator', async () => {
    expect(await visit('admin')).toBeNull()
  })
})

describe('an administrator', () => {
  it('is accepted on the endpoints, the global and the collections', async () => {
    for (const [method, route, body] of ADMIN_ROUTES) {
      // The unknown preset is refused on its content, after the rights check.
      const expected = route.endsWith('/apply') ? 400 : 200
      expect((await call('admin', method, route, body)).status, `${method} ${route}`).toBe(expected)
    }
    expect((await call('admin', 'GET', '/globals/maintenance')).status).toBe(200)
    for (const slug of COLLECTIONS) {
      expect((await call('admin', 'GET', `/${slug}`)).status, slug).toBe(200)
    }
  })

  it('is the author of the write made by applying a preset', async () => {
    writers.length = 0
    const applied = await call('admin', 'POST', '/maintenance/presets/apply', {
      presetId: 'corporate-blue',
    })
    expect(applied.status).toBe(200)
    expect(writers).toEqual(['admin@example.test'])
  })

  it('is named in the history after a toggle by the button', async () => {
    expect((await call('admin', 'POST', '/maintenance/toggle')).status).toBe(200)
    await vi.waitFor(async () => expect(await lastHistoryAuthor()).toBe('admin@example.test'))
  })

  it('is named in the history after a scheduled switch it triggered', async () => {
    await payload.updateGlobal({
      slug: 'maintenance',
      data: {
        enabled: false,
        autoEnable: true,
        scheduledStart: new Date(Date.now() - 60_000).toISOString(),
        scheduledEnd: new Date(Date.now() + 3_600_000).toISOString(),
      } as never,
    })
    const response = await call('admin', 'POST', '/maintenance/schedule-check')
    expect(((await response.json()) as { changed?: boolean }).changed).toBe(true)
    await vi.waitFor(async () => expect(await lastHistoryAuthor()).toBe('admin@example.test'))
  })
})

describe('a scheduled window and the switch', () => {
  const MINUTE = 60_000
  const at = (offset: number) => new Date(Date.now() + offset).toISOString()
  const slug = 'maintenance' as never

  const plan = async (start: number, end: number) => {
    // Two writes: resetting the switch must not count as a choice against the new window.
    await payload.updateGlobal({
      slug,
      data: { enabled: false, autoEnable: false, autoDisable: false, scheduledStart: null, scheduledEnd: null } as never,
    })
    await payload.updateGlobal({
      slug,
      data: { autoEnable: true, autoDisable: true, scheduledStart: at(start), scheduledEnd: at(end) } as never,
    })
  }
  const json = async (method: string, route: string, body?: unknown) =>
    (await (await call('admin', method, route, body)).json()) as Record<string, unknown>
  const online = async () => !(await json('GET', '/maintenance/status')).enabled
  const toggle = async () => (await json('POST', '/maintenance/toggle')).enabled
  const cron = async () => json('POST', '/maintenance/schedule-check')
  const stored = async () =>
    (await payload.findGlobal({ slug })) as unknown as Record<string, unknown>
  const jumpTo = (offset: number) => {
    const target = Date.now() + offset
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(target)
  }

  afterEach(() => {
    vi.useRealTimers()
  })

  it('can be overridden by switching maintenance on once the window is over', async () => {
    await plan(-20 * MINUTE, -10 * MINUTE)

    expect(await toggle()).toBe(true)
    expect(await online()).toBe(false)
    expect(await cron()).toMatchObject({ changed: false, enabled: true })
    expect(await stored()).toMatchObject({ autoDisable: false })
  })

  it('stays open when switched off during a window the cron had started', async () => {
    await plan(-MINUTE, 10 * MINUTE)
    expect(await cron()).toMatchObject({ changed: true, enabled: true })

    expect(await toggle()).toBe(false)
    expect(await online()).toBe(true)
    expect(await cron()).toMatchObject({ changed: false, enabled: false })
    expect(await online()).toBe(true)
  })

  it('stays open when switched off during a window no cron had seen', async () => {
    await plan(-MINUTE, 10 * MINUTE)
    expect(await online()).toBe(false)
    const entries = async () =>
      payload.find({ collection: 'maintenance-history' as never, sort: '-createdAt', limit: 1 })
    const before = (await entries()).totalDocs

    expect(await toggle()).toBe(false)
    expect(await online()).toBe(true)
    expect(await cron()).toMatchObject({ changed: false, enabled: false })
    const history = await entries()
    expect(history.totalDocs).toBe(before + 1)
    expect(history.docs[0]).toMatchObject({
      action: 'deactivated',
      triggeredBy: 'admin@example.test',
    })
  })

  it('stays open when unticked in the settings form during the window', async () => {
    await plan(-MINUTE, 10 * MINUTE)
    await cron()
    const form = await stored()

    expect((await call('admin', 'POST', '/globals/maintenance', { ...form, enabled: false })).status).toBe(200)
    expect(await online()).toBe(true)
    expect(await cron()).toMatchObject({ changed: false })
  })

  it('stays armed when the settings are saved without touching the switch', async () => {
    await plan(-MINUTE, 10 * MINUTE)
    const form = await stored()

    await call('admin', 'POST', '/globals/maintenance', { ...form, accentColor: '#112233' })

    expect(await stored()).toMatchObject({ autoEnable: true, autoDisable: true })
    expect(await online()).toBe(false)
  })

  it('still starts and ends on its own when nobody touches the switch', async () => {
    await plan(-MINUTE, 10 * MINUTE)
    expect(await cron()).toMatchObject({ changed: true, enabled: true })

    jumpTo(11 * MINUTE)
    expect(await online()).toBe(true)
    expect(await cron()).toMatchObject({ changed: true, enabled: false })
    expect(await stored()).toMatchObject({ autoEnable: true, autoDisable: true })
  })

  it('is not cancelled by switching on and off before it starts', async () => {
    await plan(5 * MINUTE, 15 * MINUTE)
    expect(await toggle()).toBe(true)
    expect(await toggle()).toBe(false)

    jumpTo(6 * MINUTE)
    expect(await cron()).toMatchObject({ changed: true, enabled: true })
  })

  it('keeps its end armed when the cron saves just after the end has passed', async () => {
    await plan(-MINUTE, 10 * MINUTE)
    beforeNextWrite = () => jumpTo(11 * MINUTE)

    await cron()

    expect(await stored()).toMatchObject({ autoDisable: true })
    expect(await cron()).toMatchObject({ changed: true, enabled: false })
  })

  it('can be applied by a scheduler holding the API key of an administrator', async () => {
    await plan(-MINUTE, 10 * MINUTE)
    const apiKey = 'throwaway-api-key-0123456789'
    const { docs } = await payload.find({
      collection: 'users',
      where: { email: { equals: 'admin@example.test' } },
    })
    await payload.update({
      collection: 'users',
      id: docs[0].id,
      data: { enableAPIKey: true, apiKey } as never,
    })

    const response = await handleEndpoints({
      config,
      request: new Request('http://localhost/api/maintenance/schedule-check', {
        method: 'POST',
        headers: { Authorization: `users API-Key ${apiKey}` },
      }),
    })

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ changed: true, enabled: true })
  })
})
