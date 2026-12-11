/**
 * Data half of the uninstall, executed through `payload run`.
 *
 * It is a separate file because it needs Payload's own loader: `payload run`
 * resolves the host's `payload.config.ts`, applies its env and TypeScript
 * pipeline, then imports this module. A plain `node scripts/uninstall.mjs`
 * cannot do that.
 *
 * It uses the LOCAL API rather than a `sqlite3` shell, deliberately:
 *  - it works on SQLite, PostgreSQL and MongoDB alike, whereas a hardcoded
 *    `sqlite3` binary silently succeeds-by-doing-nothing on the other two;
 *  - it honours CUSTOM SLUGS. Every collection of this plugin is configurable
 *    (`subscribersSlug`, `historySlug`, `analyticsSlug`, `webhookLogsSlug`), so
 *    a script assuming the defaults would leave a renamed install untouched
 *    while reporting success.
 *
 * It deletes ROWS, not tables. Payload owns the DDL: dropping a table from
 * under it is how a database drifts from the migration ledger. For the same
 * reason the schema is never pushed from here, and the host's `onInit` is not
 * run.
 *
 * Nothing is deleted without `--confirm`; `--dry-run` wins over it.
 *
 * Usage (called by scripts/uninstall.mjs; runnable by hand too):
 *   pnpm payload run node_modules/@consilioweb/payload-maintenance/scripts/purge-data.mjs --dry-run
 *   ... --confirm
 *   ... --confirm --slugs my-subscribers,my-analytics
 *
 * `--slugs` replaces the default list. Exit code: 0 when the requested action
 * was carried out, 1 when it was not (unknown option or slug, no plugin
 * collection in the config, failed delete), 2 when neither `--confirm` nor
 * `--dry-run` was given. With `--for-removal` (passed by the uninstaller): 3 when
 * the documents were deleted but the SQLite database would break if the plugin
 * were removed now (see `lockDocuments`).
 */

import fs from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { getPayload } from 'payload'
import { findConfig } from 'payload/node'
import { EXIT_STILL_LINKED, parseOptions, tableName } from './options.mjs'

const DEFAULT_SLUGS = [
  'maintenance-subscribers',
  'maintenance-history',
  'maintenance-analytics',
  'maintenance-webhook-logs',
]

/**
 * The arguments typed after this script's path.
 *
 * `process.argv` cannot be used: `payload run` parses the command line itself
 * and hands the script the positional arguments only, so every `--option` is
 * gone from it. The diagnostic report keeps the command line of the process.
 * If the script cannot be located there, no option is seen and nothing is
 * deleted.
 */
function commandLineArgs() {
  const self = fs.realpathSync(fileURLToPath(import.meta.url))
  process.report.excludeNetwork = true
  const commandLine = process.report.getReport().header.commandLine
  const index = commandLine.findIndex((arg) => {
    try {
      return fs.realpathSync(arg) === self
    } catch {
      return false
    }
  })
  return index === -1 ? [] : commandLine.slice(index + 1)
}

let options
try {
  options = parseOptions(commandLineArgs(), ['--confirm', '--dry-run', '--for-removal'])
} catch (error) {
  console.error(`  !! ${error.message}. Nothing was deleted.`)
  process.exit(1)
}

const dryRun = options.flags.has('--dry-run')
const confirmed = options.flags.has('--confirm') && !dryRun
const slugs = options.slugs ?? DEFAULT_SLUGS

// Read by the database adapters: no schema push, no migration on connect.
process.env.PAYLOAD_MIGRATING = 'true'

const configPath = findConfig()
const imported = await import(pathToFileURL(configPath).toString())
const config = await (imported.default ?? imported)
const payload = await getPayload({ config, disableOnInit: true })

async function finish(code) {
  await payload.destroy?.()
  process.exit(code)
}

const present = slugs.filter((slug) => payload.collections?.[slug])
const missing = slugs.filter((slug) => !payload.collections?.[slug])

for (const slug of missing) {
  // A default slug the host disabled (`enableAnalytics: false`) simply is not
  // in the config. A slug named explicitly and not found is a mistake.
  console.log(`  -  ${slug}: not in this Payload config`)
}

if (present.length === 0 || (options.slugs && missing.length > 0)) {
  console.error(
    present.length === 0
      ? '  !! no plugin collection found in this Payload config. Keep maintenancePlugin()\n' +
          '     in the config until the purge has run, and pass --slugs if you renamed them.'
      : '  !! --slugs names a collection that does not exist.',
  )
  console.error('     Nothing was deleted.')
  await finish(1)
}

let failures = 0

for (const slug of present) {
  try {
    const { totalDocs } = await payload.count({ collection: slug, overrideAccess: true })

    if (!confirmed) {
      console.log(`  ?  ${slug}: ${totalDocs} document(s) would be deleted`)
      continue
    }

    if (totalDocs === 0) {
      console.log(`  OK ${slug}: already empty`)
      continue
    }

    // `id: { exists: true }` matches every row on all three adapters. A bulk
    // delete does not throw on a failing document: it reports it in `errors`.
    const { errors } = await payload.delete({
      collection: slug,
      where: { id: { exists: true } },
      overrideAccess: true,
    })
    const left = (await payload.count({ collection: slug, overrideAccess: true })).totalDocs
    if (errors.length > 0 || left > 0) {
      throw new Error(`${left} document(s) still there: ${errors[0]?.message ?? 'delete failed'}`)
    }
    console.log(`  OK ${slug}: ${totalDocs} document(s) deleted`)
  } catch (error) {
    failures++
    console.error(`  !! ${slug}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

if (!confirmed && !dryRun) {
  console.error('  Nothing was deleted: pass --confirm to delete, or --dry-run to only count.')
  await finish(2)
}

/**
 * SQLite only: does `payload_locked_documents_rels` still hold a foreign key on
 * a plugin table? Read from the database, not from the config: setting
 * `lockDocuments: false` without applying the schema changes nothing there.
 */
async function stillLinked() {
  if (!payload.db.name?.includes('sqlite') || !payload.db.client?.execute) return false
  const { rows } = await payload.db.client.execute(
    `SELECT "table" AS name FROM pragma_foreign_key_list('payload_locked_documents_rels')`,
  )
  const ours = new Set([...DEFAULT_SLUGS, ...slugs].map(tableName))
  return rows.some((row) => ours.has(row.name))
}

const linked = failures === 0 && (await stillLinked())
if (linked) {
  console.log('')
  console.log('  !! Do not remove the plugin yet: on SQLite your database would break.')
  console.log('     1. add lockDocuments: false to maintenancePlugin({ ... })')
  console.log('     2. apply the schema: payload migrate:create then payload migrate,')
  console.log('        or restart the dev server if you rely on schema push (if it stops on')
  console.log('        "index ... already exists", the change is applied: start it again)')
  console.log('     3. run the uninstaller again')
}

// The global cannot be deleted through the local API — Payload has no
// `deleteGlobal`. Its row goes with the table, which the uninstaller explains.
// Blanking it here would leave a half-erased singleton behind.
console.log('')
console.log('  Note: the "maintenance" global keeps its content until its tables are dropped.')

if (failures > 0) await finish(1)
const removing = confirmed && options.flags.has('--for-removal')
await finish(linked && removing ? EXIT_STILL_LINKED : 0)
