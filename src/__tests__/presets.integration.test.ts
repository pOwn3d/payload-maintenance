/**
 * Applying a preset, through a real Payload on a throwaway SQLite file: it
 * changes the look, keeps what was written and invents no address.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { buildConfig, getPayload, handleEndpoints, type Payload, type SanitizedConfig } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { maintenancePlugin } from '../plugin.js'
import { presets, presetToPayloadData } from '../presets/index.js'

let directory: string
const hosts: Payload[] = []

async function makeHost(name: string, options: Parameters<typeof maintenancePlugin>[0] = {}) {
  const config: SanitizedConfig = await buildConfig({
    secret: 'throwaway-secret',
    telemetry: false,
    typescript: { autoGenerate: false },
    logger: { options: { level: 'silent' } },
    db: sqliteAdapter({ client: { url: `file:${path.join(directory, `${name}.db`)}` } }),
    collections: [
      { slug: 'users', auth: true, fields: [] },
      { slug: 'media', upload: { staticDir: path.join(directory, 'media') }, fields: [] },
    ],
    plugins: [maintenancePlugin(options)],
  })
  const payload = await getPayload({ config, key: name })
  hosts.push(payload)
  const credentials = { email: 'admin@example.test', password: 'throwaway-password' }
  await payload.create({ collection: 'users', data: credentials })
  const token = (await payload.login({ collection: 'users', data: credentials })).token!
  const apply = (body: Record<string, unknown>) =>
    handleEndpoints({
      config,
      payloadInstanceCacheKey: name,
      request: new Request('http://localhost/api/maintenance/presets/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `JWT ${token}` },
        body: JSON.stringify(body),
      }),
    })
  const read = async () =>
    (await payload.findGlobal({ slug: 'maintenance' })) as unknown as {
      template: string
      showNewsletterForm: boolean
      messages: Array<Record<string, string>>
    }
  return { payload, apply, read }
}

beforeAll(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  // Several databases in one process: Payload would push the schema to the first only.
  vi.stubEnv('PAYLOAD_FORCE_DRIZZLE_PUSH', 'true')
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'maint-presets-'))
})

afterAll(async () => {
  for (const payload of hosts) await payload.destroy()
  fs.rmSync(directory, { recursive: true, force: true })
})

describe('preset data', () => {
  it('carries no placeholder address and no dead button', () => {
    for (const preset of presets) {
      const data = presetToPayloadData(preset, ['fr', 'en'])
      expect(JSON.stringify(data), preset.id).not.toMatch(/example\.|mailto:|"#"/)
      for (const message of data.messages) {
        expect(Boolean(message.buttonLabel), preset.id).toBe(Boolean(message.buttonUrl))
      }
    }
  })
})

describe('applying a preset', () => {
  it('keeps the messages and the signup choice already there', async () => {
    const { payload, apply, read } = await makeHost('written')
    await payload.updateGlobal({
      slug: 'maintenance',
      data: {
        showNewsletterForm: false,
        messages: [{ language: 'fr', title: 'Mon titre', description: 'Mon texte' }],
      } as never,
    })

    expect((await apply({ presetId: 'corporate-blue' })).status).toBe(200)

    const after = await read()
    expect(after.template).toBe('countdown')
    expect(after.showNewsletterForm).toBe(false)
    expect(after.messages).toEqual([
      expect.objectContaining({ language: 'fr', title: 'Mon titre', description: 'Mon texte' }),
    ])
  }, 120_000)

  it('writes its own messages only where there are none', async () => {
    const { apply, read } = await makeHost('blank')
    expect((await apply({ presetId: 'corporate-blue' })).status).toBe(200)
    expect((await read()).messages.map((m) => m.language)).toEqual(['fr', 'en'])
  }, 120_000)

  it('works on a host whose languages it has no text for', async () => {
    const { apply, read } = await makeHost('german', {
      languages: [{ label: 'Deutsch', value: 'de' }],
    })
    const res = await apply({ presetId: 'corporate-blue' })
    expect(res.status).toBe(200)
    const after = await read()
    expect(after.template).toBe('countdown')
    expect(after.messages ?? []).toEqual([])
    // A caller asking for a language the host does not offer gets the look too.
    expect((await apply({ presetId: 'aurora-borealis', languages: ['fr'] })).status).toBe(200)
  }, 120_000)

  it('answers 200 to a request naming only languages it does not speak', async () => {
    const { apply } = await makeHost('asked')
    expect((await apply({ presetId: 'corporate-blue', languages: ['de'] })).status).toBe(200)
  }, 120_000)
})
