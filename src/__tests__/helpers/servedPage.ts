/**
 * The page visitors get, run as a browser would: its inline script executes in a
 * jsdom window whose network is replaced by `respond`.
 */
import type { PayloadHandler } from 'payload'
import { JSDOM, VirtualConsole } from 'jsdom'
import { vi } from 'vitest'
import { createMaintenancePageHandler } from '../../endpoints/page.js'

export interface SentRequest {
  url: string
  body: Record<string, unknown> | undefined
}

export async function openServedPage(opts: {
  status: Record<string, unknown>
  respond?: (url: string) => Response | undefined
  basePath?: string
  url?: string
  language?: string
  prefersDark?: boolean
}) {
  const handler = createMaintenancePageHandler(opts.basePath ?? '/maintenance') as PayloadHandler
  const res = await (handler as unknown as (req: unknown) => Promise<Response>)({
    payload: { config: { routes: { api: '/api' } } },
  })
  const html = await res.text()
  const sent: SentRequest[] = []
  const alerts: string[] = []

  const dom = new JSDOM(html, {
    url: opts.url ?? 'https://site.test/',
    runScripts: 'dangerously',
    virtualConsole: new VirtualConsole(),
    beforeParse(window) {
      Object.defineProperty(window.navigator, 'language', { value: opts.language ?? 'fr-FR' })
      window.matchMedia = ((query: string) => ({
        matches: query.includes('dark') && Boolean(opts.prefersDark),
      })) as typeof window.matchMedia
      window.alert = (message: string) => void alerts.push(message)
      window.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input)
        sent.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined })
        const answer = opts.respond?.(url)
        if (answer) return answer
        return Response.json(url.endsWith('/status') ? opts.status : { success: true })
      }) as typeof window.fetch
    },
  })

  const document = dom.window.document
  await vi.waitFor(() => {
    if (document.querySelector('.m-loading')) throw new Error('not rendered yet')
  })
  return { dom, window: dom.window, document, sent, alerts }
}
