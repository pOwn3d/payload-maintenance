/**
 * Webhooks are their own feature: switching maintenance sends them whether or
 * not the history collection is kept. Real Payload, throwaway SQLite, no network.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { buildConfig, getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { maintenancePlugin } from '../plugin.js'

let directory: string
const hosts: Payload[] = []
const sent: Array<{ url: string; action: string }> = []

beforeAll(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.stubEnv('PAYLOAD_FORCE_DRIZZLE_PUSH', 'true')
  vi.stubGlobal('fetch', async (input: unknown, init?: RequestInit) => {
    sent.push({ url: String(input), action: JSON.parse(String(init!.body)).action })
    return new Response('ok')
  })
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'maint-hooks-'))
})

afterAll(async () => {
  for (const payload of hosts) await payload.destroy()
  vi.unstubAllGlobals()
  fs.rmSync(directory, { recursive: true, force: true })
})

describe.each([false, true])('enableHistory: %s', (enableHistory) => {
  it('sends the webhook on each switch', async () => {
    const name = `history-${enableHistory}`
    // A public address given as is: nothing to resolve.
    const url = `https://93.184.216.34/${name}`
    const config = await buildConfig({
      secret: 'throwaway-secret',
      telemetry: false,
      typescript: { autoGenerate: false },
      logger: { options: { level: 'silent' } },
      db: sqliteAdapter({ client: { url: `file:${path.join(directory, `${name}.db`)}` } }),
      collections: [
        { slug: 'users', auth: true, fields: [] },
        { slug: 'media', upload: { staticDir: path.join(directory, 'media') }, fields: [] },
      ],
      plugins: [maintenancePlugin({ enableHistory })],
    })
    const payload = await getPayload({ config, key: name })
    hosts.push(payload)
    const switchTo = (enabled: boolean) =>
      payload.updateGlobal({
        slug: 'maintenance',
        data: {
          enabled,
          messages: [{ language: 'fr', title: 't', description: 'd' }],
          webhooks: [{ enabled: true, type: 'custom', url }],
        } as never,
      })

    await switchTo(true)
    await switchTo(false)

    await vi.waitFor(() =>
      expect(sent.filter((s) => s.url === url).map((s) => s.action).sort()).toEqual([
        'activated',
        'deactivated',
      ]),
    )
    // The delivery is journalled in its own collection, history or not.
    await vi.waitFor(async () =>
      expect((await payload.count({ collection: 'maintenance-webhook-logs' })).totalDocs).toBe(2),
    )
  }, 120_000)
})
