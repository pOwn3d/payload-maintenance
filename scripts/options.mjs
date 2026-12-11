/**
 * What the uninstaller and the purge script share.
 *
 * Both scripts delete data, so command-line parsing is strict: an option that is not
 * understood stops the run. A mistyped `--dryrun` must never be read as
 * "no option, go ahead".
 */

/** Exit code of purge-data.mjs: purged, but removing the plugin is not safe yet. */
export const EXIT_STILL_LINKED = 3

/** The table Payload creates for a collection or global slug on SQL adapters. */
export const tableName = (slug) =>
  slug
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/-/g, '_')
    .toLowerCase()

/** Characters a Payload collection slug can safely carry onto a command line. */
const SLUG = /^[a-z0-9][a-z0-9_-]*$/i

/**
 * @param {string[]} args
 * @param {string[]} flags Boolean options accepted, e.g. `['--dry-run']`.
 * @returns {{ flags: Set<string>, slugs: string[] | null }} `slugs` is `null`
 *   when `--slugs` was not given.
 */
export function parseOptions(args, flags) {
  const found = new Set()
  let slugs = null

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--') continue

    if (flags.includes(arg)) {
      found.add(arg)
      continue
    }

    if (arg === '--slugs' || arg.startsWith('--slugs=')) {
      const value = arg === '--slugs' ? (args[++i] ?? '') : arg.slice('--slugs='.length)
      slugs = value
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
      const invalid = slugs.find((s) => !SLUG.test(s))
      if (slugs.length === 0 || invalid) {
        throw new Error(`--slugs needs a comma-separated list of collection slugs`)
      }
      continue
    }

    throw new Error(`Unknown option: ${arg}`)
  }

  return { flags: found, slugs }
}
