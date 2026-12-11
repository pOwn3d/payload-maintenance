// @vitest-environment jsdom
/**
 * A host with its own `routes`, `endpointBasePath` and some features switched
 * off: the admin components and the public page follow.
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Config } from 'payload'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { maintenancePlugin } from '../plugin.js'
import { MaintenanceNavLink } from '../components/MaintenanceNavLink.js'
import { MaintenanceDashboard } from '../components/MaintenanceDashboard.js'
import { createMaintenancePageHandler } from '../endpoints/page.js'
import { createStatusHandler } from '../endpoints/status.js'
import type { MaintenancePluginConfig } from '../types.js'

vi.mock('next/navigation', () => ({ usePathname: () => '/panel', redirect: () => {} }))

type Injected = { path: string; clientProps: Record<string, unknown> }

async function build(options: MaintenancePluginConfig, routes?: Config['routes']) {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const config = await maintenancePlugin(options)({
    admin: { user: 'users' },
    routes,
    collections: [],
    globals: [],
    endpoints: [],
  } as unknown as Config)
  const components = config.admin!.components!
  return {
    config,
    toggle: components.beforeDashboard![0] as unknown as Injected,
    nav: components.afterNavLinks!.at(-1) as unknown as Injected,
    view: (components.views as unknown as Record<string, { Component: { serverProps: unknown } }>)
      ?.maintenance,
  }
}

const custom = { admin: '/panel', api: '/backend' }

let root: Root | undefined
async function mount(element: React.ReactElement) {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  await act(async () => root!.render(element))
  return container
}

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

const links = async (props: Record<string, unknown>) => {
  vi.stubGlobal('fetch', async () => Response.json({}, { status: 404 }))
  const container = await mount(React.createElement(MaintenanceNavLink, props))
  return [...container.querySelectorAll('a')].map((a) => a.getAttribute('href'))
}

describe('admin components of a host with its own paths', () => {
  it('keeps the import map identities', async () => {
    const { toggle, nav } = await build({})
    expect(toggle.path).toBe('@consilioweb/payload-maintenance/client#MaintenanceToggle')
    expect(nav.path).toBe('@consilioweb/payload-maintenance/client#MaintenanceNavLink')
  })

  it('gives the widget its API path', async () => {
    const { toggle } = await build({ endpointBasePath: '/maint' }, custom)
    expect(toggle.clientProps.basePath).toBe('/backend/maint')
  })

  it('links the navigation under the admin route and the configured slugs', async () => {
    const { nav } = await build(
      { globalSlug: 'travaux', subscribersSlug: 'inscrits', historySlug: 'journal' },
      custom,
    )
    expect(await links(nav.clientProps)).toEqual([
      '/panel/maintenance',
      '/panel/collections/inscrits',
      '/panel/collections/journal',
      '/panel/globals/travaux',
    ])
  })

  it('links nothing that is switched off', async () => {
    const { nav } = await build({
      addDashboardView: false,
      enableSubscribers: false,
      enableHistory: false,
    })
    expect(await links(nav.clientProps)).toEqual(['/admin/globals/maintenance'])
  })

  it('never writes a protocol-relative link for an admin served at the root', async () => {
    const { nav } = await build({}, { admin: '/', api: '/api' })
    for (const href of await links(nav.clientProps)) expect(href).toMatch(/^\/(?!\/)/)
  })

  it('makes the dashboard call the configured API and link the configured admin', async () => {
    const calls: string[] = []
    vi.stubGlobal('fetch', async (input: unknown) => {
      calls.push(String(input))
      if (String(input).endsWith('/status')) return Response.json({ enabled: false, messages: [] })
      return Response.json({}, { status: 404 })
    })
    const container = await mount(
      React.createElement(MaintenanceDashboard, {
        basePath: '/backend/maint',
        configHref: '/panel/globals/travaux',
      }),
    )
    await vi.waitFor(() => expect(container.querySelector('a')).toBeTruthy())
    expect(calls.length).toBeGreaterThan(0)
    expect(calls.filter((url) => !url.startsWith('/backend/maint/'))).toEqual([])
    expect(container.querySelector('a')!.getAttribute('href')).toBe('/panel/globals/travaux')
  })

  it('reports the host routes as excluded paths', async () => {
    const { config } = await build({}, custom)
    const status = config.endpoints!.find((e) => e.path === '/maintenance/status')!
    const res = await status.handler({
      headers: new Headers(),
      user: null,
      payload: {
        config: { admin: { user: 'users' } },
        findGlobal: async () => ({ enabled: true }),
        logger: { error() {} },
      },
    } as never)
    expect((await res.json()).excludedPaths).toEqual(['/panel', '/backend'])
  })
})

describe('public page of a host with its own API route', () => {
  const host = { config: { routes: { api: '/backend' }, admin: { user: 'users' } } }

  it('calls the configured API', async () => {
    const res = await createMaintenancePageHandler('/maint')({ payload: host } as never)
    const html = await res.text()
    for (const name of ['status', 'newsletter', 'track']) {
      expect(html).toContain(`/backend/maint/${name}`)
    }
    expect(html).not.toContain('/api/')
  })

  it('builds the address of a media that carries none', async () => {
    const res = await createStatusHandler('maintenance')({
      headers: new Headers(),
      user: null,
      payload: {
        ...host,
        findGlobal: async () => ({ enabled: true, logo: { filename: 'logo.png' } }),
        logger: { error() {} },
      },
    } as never)
    expect((await res.json()).logoUrl).toBe('/backend/media/file/logo.png')
  })
})
