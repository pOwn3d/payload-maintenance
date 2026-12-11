#!/usr/bin/env node

/**
 * Uninstaller for @consilioweb/payload-maintenance.
 *
 * Why this script exists at all: removing the plugin by hand KEEPS the IP
 * addresses stored in `maintenance-analytics` — indefinitely, since the plugin
 * never had a retention — while deleting the only UI able to read or erase
 * them. That is the worst of both worlds, and it is silent.
 *
 * Contract, same as the other uninstallers in this family:
 *  - a DETECTION GATE: nothing destructive runs unless the plugin is really
 *    installed here (a source reference, or the dependency in package.json).
 *    `--force-data` overrides it;
 *  - `--keep-data` skips the data step entirely;
 *  - `--dry-run` counts without deleting;
 *  - an unknown option stops the run before anything happens;
 *  - the package is removed only if the purge succeeded and removing it is
 *    safe: otherwise the exit code is not zero and the tool stays installed;
 *  - the data step goes through the PAYLOAD LOCAL API (scripts/purge-data.mjs,
 *    run by `payload run`), not a `sqlite3` shell: it works on all three
 *    adapters and honours custom slugs, which a hardcoded binary does not.
 *
 * It never drops a table. Payload owns the schema: the operator removes the
 * plugin from the config and lets Payload apply the change. On SQLite that
 * breaks the database unless `lockDocuments: false` was applied first, so the
 * package is kept as long as the database still has those links.
 *
 * Usage: npx maintenance-uninstall [--keep-data] [--dry-run] [--force-data]
 *                                  [--slugs a,b,c]
 *
 * Run it while `maintenancePlugin()` is still in your Payload config: the purge
 * finds the collections there.
 */

import fs from 'node:fs'
import path from 'node:path'
import { execFileSync, execSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { EXIT_STILL_LINKED, parseOptions, tableName } from './options.mjs'

/**
 * Read our own name instead of hardcoding it: a literal that drifts from
 * package.json makes every `includes(PACKAGE_NAME)` check match nothing, so the
 * detection gate opens on an empty result while the destructive step still runs.
 */
function readOwnPackageName() {
  try {
    const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf-8'))
    if (typeof pkg.name === 'string' && pkg.name) return pkg.name
  } catch {
    /* fall through */
  }
  return '@consilioweb/payload-maintenance'
}

const PACKAGE_NAME = readOwnPackageName()

/** Default slugs — every one of them is configurable, hence `--slugs`. */
const DEFAULT_SLUGS = [
  'maintenance-subscribers',
  'maintenance-history',
  'maintenance-analytics',
  'maintenance-webhook-logs',
]
const GLOBAL_SLUG = 'maintenance'

const C = {
  reset: '\x1b[0m',
  dim: '\x1b[90m',
  cyan: '\x1b[36m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  red: '\x1b[31m',
}

function detectPackageManager(dir) {
  if (fs.existsSync(path.join(dir, 'pnpm-lock.yaml'))) return 'pnpm'
  if (fs.existsSync(path.join(dir, 'yarn.lock'))) return 'yarn'
  if (fs.existsSync(path.join(dir, 'bun.lockb')) || fs.existsSync(path.join(dir, 'bun.lock'))) {
    return 'bun'
  }
  return 'npm'
}

const payloadCommand = (pm) => [pm === 'npm' ? 'npx' : pm, 'payload']

/** Characters a Windows shell reads literally: nothing else may reach it. */
const SHELL_LITERAL = /^[\w@./,=:-]+$/

function run(command, cwd) {
  const line = command.join(' ')
  console.log(`  ${C.dim}$ ${line}${C.reset}`)
  const [file, ...args] = command
  const options = { cwd, stdio: 'inherit' }
  try {
    if (process.platform !== 'win32') {
      execFileSync(file, args, options)
    } else {
      // Package managers are .cmd files there, which Node only starts through a shell.
      if (!command.every((part) => SHELL_LITERAL.test(part))) {
        throw new Error(`Refusing to run: ${line}`)
      }
      execSync(line, options)
    }
    return 0
  } catch (error) {
    if (typeof error.status !== 'number') console.log(`  ${C.red}${error.message}${C.reset}`)
    return error.status ?? 1
  }
}

const USAGE =
  'Usage: maintenance-uninstall [--keep-data] [--dry-run] [--force-data] [--slugs a,b,c]'

/** Source files that mention the package — evidence the plugin lives here. */
export function findReferencingFiles(dir, packageName = PACKAGE_NAME, found = []) {
  if (!fs.existsSync(dir)) return found
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
      findReferencingFiles(full, packageName, found)
    } else if (/\.(ts|tsx|js|mjs)$/.test(entry.name)) {
      try {
        if (fs.readFileSync(full, 'utf-8').includes(packageName)) found.push(full)
      } catch {
        /* unreadable file: not evidence either way */
      }
    }
  }
  return found
}

export function isDeclaredDependency(projectDir, packageName = PACKAGE_NAME) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(projectDir, 'package.json'), 'utf-8'))
    return Boolean(
      pkg.dependencies?.[packageName] ||
        pkg.devDependencies?.[packageName] ||
        pkg.peerDependencies?.[packageName] ||
        pkg.optionalDependencies?.[packageName],
    )
  } catch {
    return false
  }
}

/**
 * The gate. Data is only touched when the plugin is demonstrably installed
 * here, or when the operator forces it. Kept as a pure function so the decision
 * is testable on its own.
 */
export function shouldTouchData({ keepData, forceData, referencingFiles, declaredDependency }) {
  if (keepData) return { proceed: false, reason: 'keep-data' }
  if (forceData) return { proceed: true, reason: 'forced' }
  if (referencingFiles > 0) return { proceed: true, reason: 'source-reference' }
  if (declaredDependency) return { proceed: true, reason: 'declared-dependency' }
  return { proceed: false, reason: 'not-detected' }
}

/** Every table of the plugin on SQL adapters, arrays of the global included. */
export function pluginTables(slugs, globalSlug = GLOBAL_SLUG) {
  const global = tableName(globalSlug)
  return [
    ...slugs.map(tableName),
    `${global}_messages`,
    `${global}_social_links`,
    `${global}_webhooks`,
    global,
  ]
}

/** Erases the global's content without touching the schema: safe on SQL adapters. */
export function eraseGlobalStatements(globalSlug = GLOBAL_SLUG) {
  const global = tableName(globalSlug)
  return [`${global}_webhooks`, `${global}_social_links`, `${global}_messages`, global].map(
    (table) => `DELETE FROM ${table};`,
  )
}

function main() {
  const args = process.argv.slice(2)
  if (args.includes('--help') || args.includes('-h')) {
    console.log(USAGE)
    return
  }

  let options
  try {
    options = parseOptions(args, ['--keep-data', '--force-data', '--dry-run'])
  } catch (error) {
    console.error(`${error.message}. Nothing was changed.\n${USAGE}`)
    process.exitCode = 1
    return
  }

  const projectDir = process.env.INIT_CWD || process.cwd()
  const srcDir = path.join(projectDir, 'src')
  const pm = detectPackageManager(projectDir)

  const keepData = options.flags.has('--keep-data')
  const forceData = options.flags.has('--force-data')
  const dryRun = options.flags.has('--dry-run')
  const slugs = options.slugs ?? DEFAULT_SLUGS

  console.log('')
  console.log(`  ${C.cyan}${PACKAGE_NAME}${C.reset} — uninstall`)
  console.log('  ─────────────────────────────────────────────')
  console.log(`  Project: ${C.yellow}${projectDir}${C.reset}`)
  console.log(`  Package manager: ${C.yellow}${pm}${C.reset}`)
  if (keepData) console.log(`  ${C.yellow}--keep-data: no document will be deleted${C.reset}`)
  if (dryRun) console.log(`  ${C.yellow}--dry-run: counting only${C.reset}`)
  console.log('')

  // ── 1. Where the plugin is referenced ─────────────────────────────
  console.log(`  ${C.cyan}[1/4]${C.reset} Looking for the plugin in this project...`)
  const referencing = findReferencingFiles(srcDir)
  const declared = isDeclaredDependency(projectDir)

  for (const file of referencing) {
    console.log(`  ${C.green}found${C.reset} ${path.relative(projectDir, file)}`)
  }
  if (referencing.length === 0) {
    console.log(`  ${C.yellow}no source file references ${PACKAGE_NAME}${C.reset}`)
  }
  console.log(
    `  ${declared ? C.green + 'declared' : C.yellow + 'not declared'}${C.reset} in package.json`,
  )
  // Deliberately NOT rewritten automatically: `maintenancePlugin()` sits inside
  // the host's `plugins` array with their own options and comments around it.
  // A regex edit there is how a payload.config.ts gets silently corrupted.
  console.log(`  ${C.dim}Remove the maintenancePlugin() call yourself once the data is purged.${C.reset}`)
  console.log('')

  // ── 2. Data ───────────────────────────────────────────────────────
  console.log(`  ${C.cyan}[2/4]${C.reset} Plugin data...`)
  const gate = shouldTouchData({
    keepData,
    forceData,
    referencingFiles: referencing.length,
    declaredDependency: declared,
  })

  if (!gate.proceed && gate.reason === 'not-detected') {
    console.log(`  ${C.yellow}${PACKAGE_NAME} was not found in this project.${C.reset}`)
    console.log(`  ${C.yellow}Skipping the irreversible delete step.${C.reset}`)
    console.log(`  ${C.dim}Force it with --force-data if you know the rows are there.${C.reset}`)
  } else if (!gate.proceed) {
    console.log(`  ${C.yellow}Skipped (--keep-data).${C.reset}`)
    console.log(`  ${C.yellow}The IP addresses in maintenance-analytics stay in your`)
    console.log(`  database, and the admin UI that could read them is going away.${C.reset}`)
  } else {
    const script = `node_modules/${PACKAGE_NAME}/scripts/purge-data.mjs`
    const mode = dryRun ? ['--dry-run'] : ['--confirm', '--for-removal']
    const slugsFlag = options.slugs ? [`--slugs=${options.slugs.join(',')}`] : []
    // `payload run` is what gives the script the host's config, env and TS
    // pipeline. Without it, importing payload.config.ts from plain node fails.
    const status = run([...payloadCommand(pm), 'run', script, ...mode, ...slugsFlag], projectDir)
    if (status === EXIT_STILL_LINKED) {
      console.log(`  ${C.yellow}The package was NOT removed: follow the three steps above.${C.reset}`)
      console.log('')
      process.exitCode = 1
      return
    }
    if (status !== 0) {
      console.log(`  ${C.red}The purge did not complete. The package was NOT removed.${C.reset}`)
      console.log(`  ${C.dim}Fix the cause above and run the uninstaller again, or pass`)
      console.log(`  --keep-data to remove the package and leave the data in place.${C.reset}`)
      console.log('')
      process.exitCode = 1
      return
    }
  }
  console.log('')

  // ── 3. Remove the package ─────────────────────────────────────────
  console.log(`  ${C.cyan}[3/4]${C.reset} Removing the package...`)
  if (dryRun) {
    console.log(`  ${C.dim}skipped (--dry-run)${C.reset}`)
  } else {
    const remove = pm === 'npm' ? ['npm', 'uninstall'] : [pm, 'remove']
    if (run([...remove, PACKAGE_NAME], projectDir) !== 0) {
      console.log(`  ${C.red}The package could not be removed.${C.reset}`)
      process.exitCode = 1
      return
    }
  }
  console.log('')

  // ── 4. Import map ─────────────────────────────────────────────────
  console.log(`  ${C.cyan}[4/4]${C.reset} Regenerating the import map...`)
  if (dryRun) {
    console.log(`  ${C.dim}skipped (--dry-run)${C.reset}`)
  } else {
    if (run([...payloadCommand(pm), 'generate:importmap'], projectDir) !== 0) {
      console.log(`  ${C.yellow}Remove the maintenancePlugin() call and its import from your`)
      console.log(`  config, then run payload generate:importmap.${C.reset}`)
    }
  }
  console.log('')

  // ── What is left, and how to finish ───────────────────────────────
  console.log(`  ${C.green}${dryRun ? 'Dry run finished: nothing was changed.' : 'Done.'}${C.reset}`)
  console.log('')
  console.log('  The tables of the plugin are still in your database:')
  console.log(`  ${C.dim}${pluginTables(slugs).join(', ')}${C.reset}`)
  console.log('')
  console.log('  Never drop them by hand: on SQLite, editing or deleting your own')
  console.log('  documents would then fail. Let Payload do it, in this order:')
  console.log('    1. before removing the package: add lockDocuments: false to')
  console.log('       maintenancePlugin() and apply the schema')
  console.log('    2. remove maintenancePlugin() and its import, apply the schema again')
  console.log(`  ${C.dim}"Apply the schema": payload migrate:create then payload migrate, or`)
  console.log('  restart the dev server and accept the data-loss question (schema push).')
  console.log('  SQLite push may stop once on "index ... already exists": start it again.' + C.reset)
  console.log('')
  console.log('  If you keep the tables, this erases the settings, webhook URLs included')
  console.log('  (SQLite and PostgreSQL):')
  for (const statement of eraseGlobalStatements()) console.log(`  ${C.dim}${statement}${C.reset}`)
  console.log(`  ${C.dim}MongoDB: db.globals.deleteOne({ globalType: 'maintenance' })${C.reset}`)
  console.log('')
}

// Only run when invoked as a binary, so the helpers above stay importable by
// the test suite. npm links the binary with a symlink: compare real paths.
function invokedDirectly() {
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (invokedDirectly()) main()
