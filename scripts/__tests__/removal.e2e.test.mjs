/**
 * Taking the plugin out of a SQLite host, with the instructions the package
 * itself prints and documents.
 */
import fs from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { createHost, removeHosts } from './helpers/host.mjs'

const TIMEOUT = 300_000
const README = fs.readFileSync(new URL('../../README.md', import.meta.url), 'utf-8')
const PLUGIN_TABLES = [
  'maintenance',
  'maintenance_analytics',
  'maintenance_history',
  'maintenance_messages',
  'maintenance_social_links',
  'maintenance_subscribers',
  'maintenance_webhook_logs',
  'maintenance_webhooks',
]

const pluginTablesIn = (tables) => tables.filter((name) => name.startsWith('maintenance'))
const statementsIn = (text) => text.match(/\b(?:DROP TABLE|DELETE FROM)\b[^;\n]*;/g) ?? []

afterEach(removeHosts)

describe('removal — every printed or documented SQL statement', () => {
  it(
    'runs without error and leaves the host documents editable',
    () => {
      const host = createHost()
      host.saveGlobal()

      const run = host.uninstall('--dry-run')
      const documented = README.slice(
        README.indexOf('## Uninstall'),
        README.indexOf('## Requirements'),
      )
      const statements = [...statementsIn(run.output), ...statementsIn(documented)]

      expect(statements.length).toBeGreaterThan(0)
      expect(host.sql(statements)).toEqual([])
      expect(host.editHostDocuments()).toBe('ok')
    },
    TIMEOUT,
  )

  it(
    'names every table of the plugin, the arrays of the global included',
    () => {
      const host = createHost()
      expect(pluginTablesIn(host.tables())).toEqual(PLUGIN_TABLES)

      // Colour codes end with a letter and would hide the word boundary.
      const output = host.uninstall('--dry-run').output.replace(/\x1b\[[0-9;]*m/g, '')
      for (const table of PLUGIN_TABLES) {
        expect(output).toMatch(new RegExp(`\\b${table}\\b`))
        expect(README).toMatch(new RegExp(`\\b${table}\\b`))
      }
    },
    TIMEOUT,
  )
})

describe('removal — the documented procedure', () => {
  it(
    'with migrations: no plugin table left, host documents editable',
    () => {
      const host = createHost()
      host.env.NODE_ENV = 'production'
      const migrate = (name) => {
        const created = host.payload('migrate:create', name)
        expect(created.code, created.output).toBe(0)
        const applied = host.payload('migrate')
        expect(applied.code, applied.output).toBe(0)
      }
      migrate('install')
      host.saveGlobal()
      host.seed(['maintenance-subscribers'])

      host.setPlugin({ lockDocuments: false })
      migrate('unlock_maintenance')
      expect(host.uninstall().code).toBe(0)
      host.setPlugin(null)
      migrate('remove_maintenance')

      expect(pluginTablesIn(host.tables())).toEqual([])
      expect(host.editHostDocuments()).toBe('ok')
    },
    TIMEOUT,
  )

  it(
    'in dev push mode: no plugin table left, host documents editable',
    async () => {
      const host = createHost()
      host.saveGlobal()
      host.seed(['maintenance-subscribers'])

      host.setPlugin({ lockDocuments: false })
      let unlocked = await host.pushSchema()
      // Documented: the SQLite schema push may recreate an index it has just
      // created. The change is applied, and the next start succeeds.
      if (unlocked.code !== 0) {
        expect(unlocked.output).toMatch(/index payload_locked_documents_rels\w+ already exists/)
        unlocked = await host.pushSchema()
      }
      expect(unlocked.code, unlocked.output).toBe(0)
      expect(host.uninstall().code).toBe(0)
      host.setPlugin(null)
      const removed = await host.pushSchema()
      expect(removed.code, removed.output).toBe(0)

      expect(pluginTablesIn(host.tables())).toEqual([])
      expect(host.editHostDocuments()).toBe('ok')
    },
    TIMEOUT,
  )
})
