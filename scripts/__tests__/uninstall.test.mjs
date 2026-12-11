import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  eraseGlobalStatements,
  findReferencingFiles,
  isDeclaredDependency,
  pluginTables,
  shouldTouchData,
} from '../uninstall.mjs'

const PACKAGE_NAME = '@consilioweb/payload-maintenance'

const tempDirs = []
function makeProject(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maint-uninstall-'))
  tempDirs.push(dir)
  for (const [relative, content] of Object.entries(files)) {
    const full = path.join(dir, relative)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, content, 'utf-8')
  }
  return dir
}

afterEach(() => {
  while (tempDirs.length) fs.rmSync(tempDirs.pop(), { recursive: true, force: true })
})

describe('uninstall — garde de detection', () => {
  it('ne touche a rien quand le plugin est introuvable dans le projet', () => {
    // La suppression des documents est irreversible : elle ne doit pas partir
    // sur un projet qui n a jamais eu le plugin (un `npx` lance dans le mauvais
    // repertoire, par exemple).
    const gate = shouldTouchData({
      keepData: false,
      forceData: false,
      referencingFiles: 0,
      declaredDependency: false,
    })
    expect(gate).toEqual({ proceed: false, reason: 'not-detected' })
  })

  it('part quand une source reference le paquet', () => {
    expect(
      shouldTouchData({
        keepData: false,
        forceData: false,
        referencingFiles: 1,
        declaredDependency: false,
      }).proceed,
    ).toBe(true)
  })

  it('part quand la dependance est declaree, meme sans reference en source', () => {
    expect(
      shouldTouchData({
        keepData: false,
        forceData: false,
        referencingFiles: 0,
        declaredDependency: true,
      }).proceed,
    ).toBe(true)
  })

  it('--keep-data l emporte sur tout, y compris --force-data', () => {
    expect(
      shouldTouchData({
        keepData: true,
        forceData: true,
        referencingFiles: 3,
        declaredDependency: true,
      }),
    ).toEqual({ proceed: false, reason: 'keep-data' })
  })

  it('--force-data ouvre la garde quand rien n est detecte', () => {
    expect(
      shouldTouchData({
        keepData: false,
        forceData: true,
        referencingFiles: 0,
        declaredDependency: false,
      }),
    ).toEqual({ proceed: true, reason: 'forced' })
  })
})

describe('uninstall — detection sur un vrai arborescence', () => {
  it('trouve les fichiers qui importent le paquet et ignore node_modules', () => {
    const dir = makeProject({
      'src/payload.config.ts': `import { maintenancePlugin } from '${PACKAGE_NAME}'`,
      'src/other.ts': 'export const x = 1',
      'src/node_modules/dep/index.ts': `require('${PACKAGE_NAME}')`,
      'src/.next/cache.ts': `import '${PACKAGE_NAME}'`,
    })

    const found = findReferencingFiles(path.join(dir, 'src'), PACKAGE_NAME).map((f) =>
      path.relative(dir, f),
    )
    expect(found).toEqual(['src/payload.config.ts'])
  })

  it('lit la dependance dans package.json, quel que soit le champ', () => {
    const declared = makeProject({
      'package.json': JSON.stringify({ dependencies: { [PACKAGE_NAME]: '^0.8.0' } }),
    })
    expect(isDeclaredDependency(declared, PACKAGE_NAME)).toBe(true)

    const dev = makeProject({
      'package.json': JSON.stringify({ devDependencies: { [PACKAGE_NAME]: '^0.8.0' } }),
    })
    expect(isDeclaredDependency(dev, PACKAGE_NAME)).toBe(true)

    const absent = makeProject({ 'package.json': JSON.stringify({ dependencies: {} }) })
    expect(isDeclaredDependency(absent, PACKAGE_NAME)).toBe(false)

    // Pas de package.json du tout : absence de preuve, pas preuve de presence.
    expect(isDeclaredDependency(makeProject({}), PACKAGE_NAME)).toBe(false)
  })
})

describe('uninstall — tables du plugin', () => {
  it('couvre les quatre collections, le global ET ses tableaux', () => {
    // Le point qui coute cher si on l oublie : les URL de webhooks vivent dans
    // la table du tableau, pas dans celle du global.
    expect(
      pluginTables([
        'maintenance-subscribers',
        'maintenance-history',
        'maintenance-analytics',
        'maintenance-webhook-logs',
      ]),
    ).toEqual([
      'maintenance_subscribers',
      'maintenance_history',
      'maintenance_analytics',
      'maintenance_webhook_logs',
      'maintenance_messages',
      'maintenance_social_links',
      'maintenance_webhooks',
      'maintenance',
    ])
  })

  it('suit les slugs personnalises au lieu de supposer les defauts', () => {
    // Les slugs sont configurables : une liste en dur laisserait une
    // installation renommee intacte tout en annoncant un succes.
    expect(pluginTables(['abonnes', 'journalMaintenance'], 'mode-maintenance')).toEqual([
      'abonnes',
      'journal_maintenance',
      'mode_maintenance_messages',
      'mode_maintenance_social_links',
      'mode_maintenance_webhooks',
      'mode_maintenance',
    ])
    expect(eraseGlobalStatements('mode-maintenance')).toContain(
      'DELETE FROM mode_maintenance_webhooks;',
    )
  })
})
