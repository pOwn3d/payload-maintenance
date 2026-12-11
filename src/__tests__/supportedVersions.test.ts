/**
 * The version ranges this package declares. Hosts rely on them to know what is
 * supported, so a range must not accept a release with a published critical or
 * high advisory, and the README must state the same ranges.
 */
import fs from 'node:fs'
import path from 'node:path'
import semver from 'semver'
import { describe, expect, it } from 'vitest'

const root = path.join(import.meta.dirname, '../..')
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as {
  peerDependencies: Record<string, string>
  devDependencies: Record<string, string>
  engines: { node: string }
}
const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8')
const accepts = (name: string, version: string) =>
  semver.satisfies(version, manifest.peerDependencies[name]!)

const PAYLOAD_PACKAGES = [
  'payload',
  '@payloadcms/next',
  '@payloadcms/ui',
  '@payloadcms/translations',
]

describe('declared versions', () => {
  it('refuses the Payload releases with published advisories', () => {
    for (const name of PAYLOAD_PACKAGES) {
      expect(accepts(name, '3.89.1'), name).toBe(false)
      expect(accepts(name, '3.90.0'), name).toBe(true)
    }
  })

  it('refuses the Next.js releases with published advisories', () => {
    for (const version of ['15.4.11', '15.5.27', '16.0.0', '16.4.0']) {
      expect(accepts('next', version), version).toBe(false)
    }
    for (const version of ['15.5.28', '16.4.5', '16.5.1']) {
      expect(accepts('next', version), version).toBe(true)
    }
  })

  it('does not declare end-of-life Node.js releases as supported', () => {
    for (const version of ['18.20.0', '20.19.0']) {
      expect(semver.satisfies(version, manifest.engines.node), version).toBe(false)
    }
    expect(semver.satisfies('22.23.5', manifest.engines.node)).toBe(true)
  })

  it('is developed against versions it accepts', () => {
    for (const [name, range] of Object.entries(manifest.devDependencies)) {
      if (!manifest.peerDependencies[name]) continue
      expect(accepts(name, semver.minVersion(range)!.version), `${name}@${range}`).toBe(true)
    }
  })

  it('states the same ranges in the README', () => {
    for (const [name, range] of Object.entries(manifest.peerDependencies)) {
      expect(readme, name).toContain(`| \`${name}\` | \`${range.replaceAll('|', '\\|')}\` |`)
    }
    expect(readme).toContain(`| Node.js | \`${manifest.engines.node}\` |`)
  })
})
