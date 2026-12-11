// @vitest-environment jsdom
/** The admin dashboard asks before a preset replaces the look of the page. */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MaintenanceDashboard } from '../components/MaintenanceDashboard.js'

let root: Root | undefined
let container: HTMLElement

async function open(apply: () => Response) {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  Object.defineProperty(window.navigator, 'language', { value: 'fr-FR', configurable: true })
  const applied: unknown[] = []
  vi.stubGlobal('fetch', async (input: unknown, init?: RequestInit) => {
    const url = String(input)
    if (url.endsWith('/presets/apply')) {
      applied.push(JSON.parse(String(init!.body)))
      return apply()
    }
    if (url.endsWith('/presets')) {
      const preset = (id: string, name: string) => ({
        id,
        name: { fr: name, en: name },
        description: { fr: '', en: '' },
        preview: '',
        template: 'minimal',
      })
      return Response.json({ presets: [preset('one', 'Premier'), preset('two', 'Second')] })
    }
    if (url.endsWith('/status')) return Response.json({ enabled: false, messages: [] })
    return Response.json({})
  })
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  await act(async () => root!.render(React.createElement(MaintenanceDashboard)))
  const button = (label: string) =>
    [...container.querySelectorAll('button')].find((b) => b.textContent!.includes(label))
  const click = (label: string) => act(async () => button(label)!.click())
  await vi.waitFor(() => expect(button('Templates presets')).toBeTruthy())
  await click('Templates presets')
  await vi.waitFor(() => expect(button('Premier')).toBeTruthy())
  const dialog = () => container.querySelector('[role=alertdialog]')
  return { applied, click, dialog }
}

afterEach(async () => {
  await act(async () => root?.unmount())
  container?.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('preset gallery', () => {
  it('applies nothing before the confirmation, which names the preset and what stays', async () => {
    const { applied, click, dialog } = await open(() => Response.json({ success: true }))
    await click('Premier')
    expect(applied).toHaveLength(0)
    expect(dialog()!.textContent).toContain('Premier')
    expect(dialog()!.textContent).toContain('messages')

    await click('Annuler')
    expect(dialog()).toBeNull()
    expect(applied).toHaveLength(0)

    await click('Second')
    await click('Appliquer')
    expect(applied).toEqual([{ presetId: 'two' }])
    expect(dialog()).toBeNull()
  })

  it.each([
    ['a refusal', () => Response.json({ error: 'x' }, { status: 500 })],
    [
      'a network failure',
      (): Response => {
        throw new Error('offline')
      },
    ],
  ])('says so when applying fails on %s', async (_label, apply) => {
    const { click } = await open(apply)
    await click('Premier')
    await click('Appliquer')
    expect(container.querySelector('[role=alert]')!.textContent).toContain('préréglage')
  })
})
