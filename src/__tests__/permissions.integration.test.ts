/**
 * Rights, through a real Payload on a throwaway SQLite file and its real HTTP
 * handler. The host has a single `users` collection with a role, and an
 * `access.admin` that accepts administrators only.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import {
  buildConfig,
  getPayload,
  handleEndpoints,
  type Payload,
  type SanitizedConfig,
} from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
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
        auth: true,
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
