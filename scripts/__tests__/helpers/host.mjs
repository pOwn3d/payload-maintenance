/**
 * Throwaway host application: a real Payload config on a real SQLite file, with
 * the package installed the way a package manager would lay it out
 * (`node_modules/<name>` plus a `.bin` symlink).
 *
 * It lives under `node_modules/.cache` so that `payload` resolves from the
 * repository's own dependencies, with no install and no network.
 */
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = fileURLToPath(new URL('../../..', import.meta.url))
const PACKAGE_NAME = '@consilioweb/payload-maintenance'
const PAYLOAD_BIN = path.join(REPO, 'node_modules/payload/bin.js')

const hosts = []

function write(dir, relative, content, mode) {
  const full = path.join(dir, relative)
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, content, mode ? { mode } : undefined)
  return full
}

function configSource(dir, pluginOptions) {
  const plugin =
    pluginOptions === null
      ? null
      : path.relative(path.join(dir, 'src'), path.join(REPO, 'src/plugin.ts'))

  return `
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { buildConfig } from 'payload'
${plugin ? `import { maintenancePlugin } from '${plugin}'` : ''}

const dirname = path.dirname(fileURLToPath(import.meta.url))

export default buildConfig({
  secret: 'throwaway-secret',
  telemetry: false,
  typescript: { autoGenerate: false },
  db: sqliteAdapter({
    client: { url: 'file:' + path.resolve(dirname, '../host.db') },
    migrationDir: path.resolve(dirname, 'migrations'),
  }),
  collections: [
    { slug: 'users', auth: true, fields: [] },
    { slug: 'media', upload: { staticDir: path.resolve(dirname, '../media') }, fields: [] },
    { slug: 'posts', fields: [{ name: 'title', type: 'text' }] },
  ],
  plugins: [${plugin ? `maintenancePlugin(${JSON.stringify(pluginOptions)})` : ''}],
})
`
}

/**
 * @param {object | null} pluginOptions `null` builds a host without the plugin.
 */
export function createHost(pluginOptions = {}) {
  const cache = path.join(REPO, 'node_modules/.cache')
  fs.mkdirSync(cache, { recursive: true })
  const dir = fs.mkdtempSync(path.join(cache, 'maint-host-'))
  hosts.push(dir)

  write(
    dir,
    'package.json',
    JSON.stringify({ name: 'host', type: 'module', dependencies: { [PACKAGE_NAME]: '*' } }),
  )
  write(dir, 'tsconfig.json', JSON.stringify({ compilerOptions: { rootDir: 'src' } }))
  write(dir, 'src/payload.config.ts', configSource(dir, pluginOptions))

  const installed = path.join(dir, 'node_modules', PACKAGE_NAME)
  fs.mkdirSync(path.join(installed, 'scripts'), { recursive: true })
  fs.copyFileSync(path.join(REPO, 'package.json'), path.join(installed, 'package.json'))
  for (const entry of fs.readdirSync(path.join(REPO, 'scripts'), { withFileTypes: true })) {
    if (!entry.isFile()) continue
    const target = path.join(installed, 'scripts', entry.name)
    fs.copyFileSync(path.join(REPO, 'scripts', entry.name), target)
    fs.chmodSync(target, 0o755)
  }

  fs.mkdirSync(path.join(dir, 'node_modules/.bin'), { recursive: true })
  fs.symlinkSync(
    path.join('..', PACKAGE_NAME, 'scripts/uninstall.mjs'),
    path.join(dir, 'node_modules/.bin/maintenance-uninstall'),
  )

  // Package-manager stand-ins: `npx payload` reaches the real Payload CLI, and
  // `npm` only records what it was asked to do (no registry, no side effect).
  write(
    dir,
    'shims/npx',
    `#!/bin/sh\nshift\nexec "${process.execPath}" "${PAYLOAD_BIN}" "$@"\n`,
    0o755,
  )
  write(dir, 'shims/npm', `#!/bin/sh\necho "$@" >> "${path.join(dir, 'npm.log')}"\n`, 0o755)

  const env = {
    ...process.env,
    NODE_ENV: 'development',
    INIT_CWD: dir,
    PATH: `${path.join(dir, 'shims')}${path.delimiter}${process.env.PATH}`,
  }
  delete env.VITEST
  delete env.PAYLOAD_CONFIG_PATH
  delete env.PAYLOAD_MIGRATING

  const exec = (command, args) => {
    const result = spawnSync(command, args, { cwd: dir, env, encoding: 'utf-8', timeout: 90_000 })
    return { code: result.status, output: `${result.stdout ?? ''}${result.stderr ?? ''}` }
  }

  const payload = (...args) => exec(process.execPath, [PAYLOAD_BIN, ...args])

  /** Runs `body` inside `payload run` and returns what it assigns to `result`. */
  const evaluate = (body) => {
    const script = write(
      dir,
      'probe.mjs',
      `
import fs from 'node:fs'
import { getPayload } from 'payload'
const config = (await import('${path.join(dir, 'src/payload.config.ts')}')).default
const payload = await getPayload({ config: await config })
let result
${body}
fs.writeFileSync('${path.join(dir, 'probe.json')}', JSON.stringify(result ?? null))
await payload.destroy?.()
process.exit(0)
`,
    )
    fs.rmSync(path.join(dir, 'probe.json'), { force: true })
    const run = payload('run', script)
    if (run.code !== 0 || !fs.existsSync(path.join(dir, 'probe.json'))) {
      throw new Error(`probe failed (${run.code}):\n${run.output}`)
    }
    return JSON.parse(fs.readFileSync(path.join(dir, 'probe.json'), 'utf-8'))
  }

  /**
   * Boots Payload in dev mode, which pushes the schema, and accepts the data-loss
   * question the way the operator would.
   */
  const pushSchema = () => {
    write(
      dir,
      'push.mjs',
      `
import { getPayload } from 'payload'
const config = (await import('${path.join(dir, 'src/payload.config.ts')}')).default
const payload = await getPayload({ config: await config })
await payload.destroy?.()
process.exit(0)
`,
    )
    return new Promise((resolve) => {
      const child = spawn(process.execPath, [PAYLOAD_BIN, 'run', 'push.mjs'], { cwd: dir, env })
      let output = ''
      let answered = false
      const read = (chunk) => {
        output += chunk
        if (!answered && output.includes('Accept warnings')) {
          answered = true
          child.stdin.write('y')
        }
      }
      child.stdout.on('data', read)
      child.stderr.on('data', read)
      const timer = setTimeout(() => child.kill(), 90_000)
      child.on('close', (code) => {
        clearTimeout(timer)
        resolve({ code, output })
      })
    })
  }

  return {
    dir,
    pushSchema,
    env,
    payload,
    evaluate,
    /** Rewrites the config as the operator does: `null` removes the plugin. */
    setPlugin: (options) => write(dir, 'src/payload.config.ts', configSource(dir, options)),
    /** The binary as npm links it: through the `node_modules/.bin` symlink. */
    uninstall: (...args) => exec(path.join(dir, 'node_modules/.bin/maintenance-uninstall'), args),
    purge: (...args) =>
      payload('run', `node_modules/${PACKAGE_NAME}/scripts/purge-data.mjs`, ...args),
    packageManagerCalls: () => {
      const log = path.join(dir, 'npm.log')
      return fs.existsSync(log) ? fs.readFileSync(log, 'utf-8').trim().split('\n') : []
    },
    /** What the host does every day, and what a dangling foreign key breaks. */
    editHostDocuments: () =>
      evaluate(`
const post = await payload.create({ collection: 'posts', data: { title: 'a' } })
await payload.update({ collection: 'posts', id: post.id, data: { title: 'b' } })
await payload.delete({ collection: 'posts', id: post.id })
result = 'ok'
`),
    /** Runs raw statements; returns the error of each one that failed. */
    sql: (statements) =>
      evaluate(`
result = []
for (const statement of ${JSON.stringify(statements)}) {
  try {
    await payload.db.client.execute(statement)
  } catch (error) {
    result.push(statement + ' -> ' + error.message)
  }
}
`),
    tables: () =>
      evaluate(`
const rows = await payload.db.client.execute("SELECT name FROM sqlite_master WHERE type = 'table'")
result = rows.rows.map((row) => row.name).sort()
`),
    /** A saved global: one message, one social link, one webhook. */
    saveGlobal: () =>
      evaluate(`
await payload.updateGlobal({
  slug: 'maintenance',
  data: {
    messages: [{ language: 'en', title: 'Back soon', description: 'Working on it' }],
    socialLinks: [{ platform: 'linkedin', url: 'https://example.test/page' }],
    webhooks: [{ type: 'custom', url: 'https://example.test/hook' }],
  },
  overrideAccess: true,
})
`),
    /** Three rows in each of the given collections. */
    seed: (slugs) =>
      evaluate(`
for (const slug of ${JSON.stringify(slugs)}) {
  for (let i = 0; i < 3; i++) {
    const data = {}
    for (const field of payload.collections[slug].config.flattenedFields) {
      if (!field.required) continue
      if (field.type === 'email') data[field.name] = 'reader' + i + '@example.test'
      else if (field.type === 'date') data[field.name] = new Date().toISOString()
      else if (field.type === 'select') data[field.name] = field.options[0].value ?? field.options[0]
      else if (field.type === 'text') data[field.name] = slug + '-' + i
      else if (field.type === 'number') data[field.name] = i
      else if (field.type === 'checkbox') data[field.name] = true
    }
    await payload.create({ collection: slug, data, overrideAccess: true })
  }
}
`),
    counts: (slugs) =>
      evaluate(`
result = {}
for (const slug of ${JSON.stringify(slugs)}) {
  result[slug] = (await payload.count({ collection: slug, overrideAccess: true })).totalDocs
}
`),
  }
}

export function removeHosts() {
  while (hosts.length) fs.rmSync(hosts.pop(), { recursive: true, force: true })
}
