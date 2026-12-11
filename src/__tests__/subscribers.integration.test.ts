/**
 * Public writes and the subscriber export, through a real Payload on a throwaway
 * SQLite file and its real HTTP handler.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { buildConfig, getPayload, handleEndpoints, type Payload, type SanitizedConfig } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { maintenancePlugin } from '../plugin.js'

const SUBSCRIBERS = 'maintenance-subscribers' as never
const ANALYTICS = 'maintenance-analytics' as never

let directory: string
let config: SanitizedConfig
let payload: Payload
let token: string
const logged: string[] = []

const call = (method: string, route: string, body?: unknown, asAdmin = false) =>
  handleEndpoints({
    config,
    request: new Request(`http://localhost:3000/api${route}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(asAdmin ? { Authorization: `JWT ${token}` } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  })

const signup = (email: string) => call('POST', '/maintenance/newsletter', { email, consent: true })
const count = async (collection: never) => (await payload.count({ collection })).totalDocs
const setMaintenance = (data: Record<string, unknown>) =>
  payload.updateGlobal({ slug: 'maintenance', data: data as never })

beforeAll(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'maint-subscribers-'))
  config = await buildConfig({
    secret: 'throwaway-secret',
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
  for (const level of ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const) {
    vi.spyOn(payload.logger, level).mockImplementation(((...args: unknown[]) => {
      logged.push(args.map(String).join(' '))
    }) as never)
  }
}, 120_000)

afterAll(async () => {
  await payload?.destroy()
  fs.rmSync(directory, { recursive: true, force: true })
})

beforeEach(async () => {
  await payload.delete({ collection: SUBSCRIBERS, where: { id: { exists: true } } })
  await payload.delete({ collection: ANALYTICS, where: { id: { exists: true } } })
  await setMaintenance({
    enabled: true,
    showNewsletterForm: true,
    scheduledStart: null,
    scheduledEnd: null,
    messages: [{ language: 'fr', title: 't', description: 'd' }],
  })
  logged.length = 0
})

describe('public writes', () => {
  it.each([
    ['maintenance is off', { enabled: false }],
    ['the form is switched off', { showNewsletterForm: false }],
  ])('stores no address while %s', async (_label, data) => {
    await setMaintenance(data)
    expect((await signup('a@exemple.fr')).status).toBe(403)
    expect(await count(SUBSCRIBERS)).toBe(0)
  })

  it('records no view while maintenance is off', async () => {
    await setMaintenance({ enabled: false })
    const res = await call('POST', '/maintenance/track', { path: '/' })
    expect(await res.json()).toEqual({ tracked: false })
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(await count(ANALYTICS)).toBe(0)

    await setMaintenance({ enabled: true })
    await call('POST', '/maintenance/track', { path: '/' })
    await vi.waitFor(async () => expect(await count(ANALYTICS)).toBe(1))
  })

  it('opens both during a scheduled window nobody saved yet', async () => {
    // Off first: switching off by hand would untick the automation set with it.
    await setMaintenance({ enabled: false })
    await setMaintenance({
      autoEnable: true,
      scheduledStart: new Date(Date.now() - 60_000).toISOString(),
      scheduledEnd: new Date(Date.now() + 3_600_000).toISOString(),
    })
    expect((await signup('a@exemple.fr')).status).toBe(200)
    expect(await count(SUBSCRIBERS)).toBe(1)
  })

  it('keeps one row when the same address arrives several times at once, whatever its case', async () => {
    const answers = await Promise.all(
      ['Ana@Exemple.fr', 'ana@exemple.fr', ' ANA@exemple.fr ', 'ana@exemple.fr', 'ana@EXEMPLE.FR'].map(
        signup,
      ),
    )
    expect(answers.map((answer) => answer.status)).toEqual([200, 200, 200, 200, 200])
    const rows = await payload.find({ collection: SUBSCRIBERS })
    expect(rows.docs.map((doc) => (doc as { email?: string }).email)).toEqual(['ana@exemple.fr'])
  })

  it('recognises a row stored with capitals by an earlier version', async () => {
    await payload.create({ collection: SUBSCRIBERS, data: { email: 'Old@Exemple.fr' } as never })
    expect((await signup('old@exemple.fr')).status).toBe(200)
    expect(await count(SUBSCRIBERS)).toBe(1)
  })

  it('does not take a longer address for a known one', async () => {
    await signup('xana@exemple.fr')
    await signup('ana@exemple.fr')
    expect(await count(SUBSCRIBERS)).toBe(2)
  })

  it('refuses a consent that is not exactly true', async () => {
    const res = await call('POST', '/maintenance/newsletter', {
      email: 'a@exemple.fr',
      consent: 'false',
    })
    expect(res.status).toBe(400)
    expect(await count(SUBSCRIBERS)).toBe(0)
  })

  it('writes no address in the logs', async () => {
    await signup('secret.person@exemple.fr')
    await signup('secret.person@exemple.fr')
    expect(logged.join('\n')).not.toContain('secret.person')
  })
})

describe('export and unsubscribe', () => {
  const exported = async () => {
    const res = await call('GET', '/maintenance/subscribers/export', undefined, true)
    const lines = (await res.text()).replace(/^﻿/, '').split('\n')
    const header = lines[0]!.split(',')
    const rows = lines.slice(1).map((line) => {
      const cells = [...line.matchAll(/"((?:[^"]|"")*)"/g)].map((match) => match[1]!)
      return Object.fromEntries(header.map((name, i) => [name, cells[i]]))
    })
    return { header, rows }
  }

  it('carries the proof of consent and a working unsubscribe link', async () => {
    await signup('a@exemple.fr')
    const { header, rows } = await exported()
    expect(header).toEqual([
      'email',
      'language',
      'subscribedAt',
      'ip',
      'consentAt',
      'consentSource',
      'unsubscribeUrl',
    ])
    const row = rows[0]!
    expect(Number.isNaN(Date.parse(row.consentAt!))).toBe(false)
    expect(row.consentSource).toBe('maintenance-page')
    const link = new URL(row.unsubscribeUrl!)
    expect(link.origin + link.pathname).toBe('http://localhost:3000/api/maintenance/unsubscribe')

    // Mail scanners follow links: opening it must not unsubscribe anyone.
    const route = link.pathname.slice('/api'.length) + link.search
    const opened = await call('GET', route)
    expect(opened.status).toBe(200)
    expect(await opened.text()).toContain('<form method="post"')
    expect(await count(SUBSCRIBERS)).toBe(1)

    const confirmed = await call('POST', route)
    expect(confirmed.status).toBe(200)
    expect(await count(SUBSCRIBERS)).toBe(0)
    expect((await call('POST', route)).status).toBe(404)
  })

  it('leaves the link empty for a row without a token', async () => {
    await payload.create({ collection: SUBSCRIBERS, data: { email: 'by-hand@exemple.fr' } as never })
    const { rows } = await exported()
    expect(rows[0]!.unsubscribeUrl).toBe('')
  })

  it('keeps the unsubscribe link usable while maintenance is off', async () => {
    await signup('a@exemple.fr')
    const link = new URL((await exported()).rows[0]!.unsubscribeUrl!)
    await setMaintenance({ enabled: false })
    expect((await call('POST', link.pathname.slice(4) + link.search)).status).toBe(200)
    expect(await count(SUBSCRIBERS)).toBe(0)
  })
})
