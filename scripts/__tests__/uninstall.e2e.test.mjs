/**
 * End to end: real `payload run`, real SQLite file, real `.bin` symlink.
 *
 * The pure helpers of the uninstaller were already covered and all passed while
 * `--dry-run` deleted every row: the defect lived between the two processes.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createHost, removeHosts } from './helpers/host.mjs'

const SUBSCRIBERS = 'maintenance-subscribers'
const HISTORY = 'maintenance-history'
const TIMEOUT = 180_000

afterEach(removeHosts)

describe('uninstall — --dry-run', () => {
  it(
    'counts through `payload run` and leaves the database byte for byte',
    () => {
      const host = createHost()
      host.seed([SUBSCRIBERS])
      const database = path.join(host.dir, 'host.db')
      const before = fs.readFileSync(database)

      const run = host.uninstall('--dry-run')

      expect(run.output).toContain('3 document(s) would be deleted')
      expect(run.code).toBe(0)
      expect(fs.readFileSync(database).equals(before)).toBe(true)
      expect(host.counts([SUBSCRIBERS])).toEqual({ [SUBSCRIBERS]: 3 })
      expect(host.packageManagerCalls()).toEqual([])
    },
    TIMEOUT,
  )

  it(
    'purge script run by hand deletes nothing unless --confirm is given',
    () => {
      const host = createHost()
      host.seed([SUBSCRIBERS])

      // No option at all: counts, and says the request was not carried out.
      expect(host.purge().code).toBe(2)
      for (const args of [['--dry-run'], ['--', '--dry-run'], ['--confirm', '--dry-run']]) {
        expect(host.purge(...args).code, args.join(' ')).toBe(0)
      }
      expect(host.counts([SUBSCRIBERS])).toEqual({ [SUBSCRIBERS]: 3 })

      expect(host.purge('--confirm').code).toBe(0)
      expect(host.counts([SUBSCRIBERS])).toEqual({ [SUBSCRIBERS]: 0 })
    },
    TIMEOUT,
  )

  it(
    'refuses an unknown option before touching anything',
    () => {
      const host = createHost()
      host.seed([SUBSCRIBERS])

      for (const args of [['--dryrun'], ['--help-me'], ['--slugs'], ['--slugs', '--dry-run']]) {
        expect(host.uninstall(...args).code, args.join(' ')).not.toBe(0)
      }
      expect(host.counts([SUBSCRIBERS])).toEqual({ [SUBSCRIBERS]: 3 })
      expect(host.packageManagerCalls()).toEqual([])
    },
    TIMEOUT,
  )
})

describe('uninstall — real run through node_modules/.bin', () => {
  it(
    'prints its banner, deletes the documents and removes the package',
    () => {
      const host = createHost({ lockDocuments: false })
      host.seed([SUBSCRIBERS, HISTORY, 'posts'])

      const run = host.uninstall()

      expect(run.output).toContain('@consilioweb/payload-maintenance')
      expect(run.output).toContain('[1/4]')
      expect(run.code).toBe(0)
      expect(host.counts([SUBSCRIBERS, HISTORY, 'posts'])).toEqual({
        [SUBSCRIBERS]: 0,
        [HISTORY]: 0,
        posts: 3,
      })
      expect(host.packageManagerCalls()).toContain('uninstall @consilioweb/payload-maintenance')
    },
    TIMEOUT,
  )

  it(
    'passes --slugs down: only the named, renamed collections are emptied',
    () => {
      const renamed = {
        subscribersSlug: 'newsletter-people',
        historySlug: 'upkeep-log',
        lockDocuments: false,
      }
      const host = createHost(renamed)
      const all = ['newsletter-people', 'upkeep-log', 'posts']
      host.seed(all)

      const run = host.uninstall('--slugs', 'newsletter-people')

      expect(run.code).toBe(0)
      expect(host.counts(all)).toEqual({ 'newsletter-people': 0, 'upkeep-log': 3, posts: 3 })
    },
    TIMEOUT,
  )
})

describe('uninstall — a SQLite database still linked to the plugin', () => {
  it(
    'purges, keeps the package and says what to do first',
    () => {
      const host = createHost()
      host.seed([SUBSCRIBERS])

      const run = host.uninstall()

      expect(run.code).not.toBe(0)
      expect(run.output).toContain('lockDocuments: false')
      expect(host.counts([SUBSCRIBERS])).toEqual({ [SUBSCRIBERS]: 0 })
      expect(host.packageManagerCalls()).toEqual([])
    },
    TIMEOUT,
  )
})

describe('uninstall — a purge that did not happen keeps the package', () => {
  it(
    'stops when none of the collections is in the config',
    () => {
      const host = createHost(null)
      host.seed(['posts'])

      const run = host.uninstall()

      expect(run.code).not.toBe(0)
      expect(run.output).toContain('no plugin collection')
      expect(host.packageManagerCalls()).toEqual([])
    },
    TIMEOUT,
  )

  it(
    'stops, deleting nothing, when a name given to --slugs does not exist',
    () => {
      const host = createHost()
      host.seed([SUBSCRIBERS])

      const run = host.uninstall(`--slugs=${SUBSCRIBERS},typo`)

      expect(run.code).not.toBe(0)
      expect(host.counts([SUBSCRIBERS])).toEqual({ [SUBSCRIBERS]: 3 })
      expect(host.packageManagerCalls()).toEqual([])
    },
    TIMEOUT,
  )

  it(
    'stops when the delete itself fails',
    () => {
      const host = createHost()
      host.seed([SUBSCRIBERS])
      host.evaluate(`
await payload.db.client.execute(
  "CREATE TRIGGER keep BEFORE DELETE ON maintenance_subscribers BEGIN SELECT RAISE(ABORT, 'kept'); END",
)
`)

      const run = host.uninstall()

      expect(run.code).not.toBe(0)
      expect(host.packageManagerCalls()).toEqual([])
    },
    TIMEOUT,
  )
})
