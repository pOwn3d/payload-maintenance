// @vitest-environment jsdom
/**
 * The signup form of both renderers: the served page (what the middleware
 * shows) and the exported React component. Nothing is sent without a ticked box.
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MaintenancePage } from '../components/MaintenancePage.js'
import { createMaintenanceGlobal } from '../globals/Maintenance.js'
import { openServedPage } from './helpers/servedPage.js'

const STATUS = {
  enabled: true,
  template: 'minimal',
  messages: [{ language: 'fr', title: 'Retour bientôt', description: '' }],
  showNewsletterForm: true,
}

const newsletterCalls = (sent: Array<{ url: string }>) =>
  sent.filter((request) => request.url.endsWith('/newsletter'))

describe('settings of the form', () => {
  it('are hidden when there is no subscribers collection to keep a signup', () => {
    const hidden = (enableSubscribers: boolean) => {
      const found: unknown[] = []
      const walk = (fields: any[]) => {
        for (const field of fields) {
          if (/newsletter/i.test(field.name ?? '')) found.push(Boolean(field.admin?.hidden))
          walk(field.fields ?? [])
          walk(field.tabs ?? [])
        }
      }
      walk(createMaintenanceGlobal({ enableSubscribers }).fields)
      return found
    }
    expect(hidden(false)).toEqual([true, true, true])
    expect(hidden(true)).toEqual([false, false, false])
  })
})

describe('served page — admin preview', () => {
  it('is not counted as a visit', async () => {
    const tracked = async (url: string) =>
      (await openServedPage({ status: STATUS, url })).sent.filter((r) => r.url.endsWith('/track'))
    expect(await tracked('https://site.test/api/maintenance/page?preview=true')).toHaveLength(0)
    expect(await tracked('https://site.test/blog')).toHaveLength(1)
  })
})

describe('served page — signup form', () => {
  const open = async (answer?: Response) => {
    const page = await openServedPage({
      status: STATUS,
      respond: (url) => (url.endsWith('/newsletter') ? answer?.clone() : undefined),
    })
    const form = page.document.querySelector<HTMLFormElement>('#m-nl-form')!
    const email = form.querySelector<HTMLInputElement>('input[type=email]')!
    const box = form.querySelector<HTMLInputElement>('input[type=checkbox]')
    const submit = () =>
      form.dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }))
    return { ...page, form, email, box, submit }
  }

  it('shows an unticked, required box with its wording, and sends nothing without it', async () => {
    const { form, email, box, submit, sent } = await open()
    expect(box).not.toBeNull()
    expect(box!.checked).toBe(false)
    expect(box!.required).toBe(true)
    expect(box!.closest('label')!.textContent).toContain('J’accepte')

    email.value = 'a@exemple.fr'
    submit()
    expect(newsletterCalls(sent)).toHaveLength(0)
    expect(form.isConnected).toBe(true)
  })

  it('sends the consent once ticked, and promises no automatic e-mail', async () => {
    const { email, box, submit, sent, document } = await open()
    email.value = 'a@exemple.fr'
    box!.checked = true
    submit()

    await vi.waitFor(() => {
      expect(document.querySelector('.m-newsletter-success')).not.toBeNull()
    })
    expect(newsletterCalls(sent)).toEqual([
      expect.objectContaining({
        body: { email: 'a@exemple.fr', language: 'fr', consent: true },
      }),
    ])
    const success = document.querySelector('.m-newsletter-success')!.textContent
    expect(success).toContain('enregistrée')
    expect(success).not.toContain('notifié')
  })

  it('words the box in the ten languages of the page', async () => {
    for (const language of ['fr', 'en', 'de', 'es', 'it', 'pt', 'nl', 'ja', 'ar', 'zh']) {
      const page = await openServedPage({
        status: { ...STATUS, messages: [{ language, title: 't', description: '' }] },
        language,
      })
      const wording = page.document.querySelector('#m-nl-form label')!.textContent!
      expect(wording.length, language).toBeGreaterThan(10)
      expect(wording, language).not.toBe('consent')
      if (language !== 'en') expect(wording, language).not.toContain('I agree')
    }
  })
})

describe('MaintenancePage component — signup form', () => {
  let root: Root | undefined
  let container: HTMLElement

  const render = async (answer: () => Response) => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const sent: Array<{ url: string; body?: Record<string, unknown> }> = []
    vi.stubGlobal('fetch', async (input: unknown, init?: RequestInit) => {
      const url = String(input)
      sent.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined })
      if (url.endsWith('/status')) return Response.json(STATUS)
      if (url.endsWith('/newsletter')) return answer()
      return Response.json({ tracked: true })
    })
    window.matchMedia ??= (() => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    })) as unknown as typeof window.matchMedia
    container = document.body.appendChild(document.createElement('div'))
    root = createRoot(container)
    await act(async () => root!.render(React.createElement(MaintenancePage, { forceLang: 'fr' })))
    await vi.waitFor(() => expect(container.querySelector('form')).not.toBeNull())

    const form = container.querySelector('form')!
    const email = form.querySelector<HTMLInputElement>('input[type=email]')!
    await act(async () => {
      // React tracks the value through the native setter.
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        email,
        'a@exemple.fr',
      )
      email.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const submit = () =>
      act(async () => {
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      })
    const tick = () =>
      act(async () => form.querySelector<HTMLInputElement>('input[type=checkbox]')!.click())
    return { sent, form, submit, tick }
  }

  afterEach(async () => {
    await act(async () => root?.unmount())
    container?.remove()
    vi.unstubAllGlobals()
  })

  it('sends nothing without the box', async () => {
    const { sent, form, submit } = await render(() => Response.json({ success: true }))
    const box = form.querySelector<HTMLInputElement>('input[type=checkbox]')
    expect(box).not.toBeNull()
    expect(box!.required).toBe(true)
    await submit()
    expect(newsletterCalls(sent)).toHaveLength(0)
  })

  it('signs up and says so', async () => {
    const { sent, submit, tick } = await render(() => Response.json({ success: true }))
    await tick()
    await submit()
    expect(newsletterCalls(sent)).toEqual([
      expect.objectContaining({ body: { email: 'a@exemple.fr', language: 'fr', consent: true } }),
    ])
    expect(container.textContent).toContain('enregistrée')
  })

  it.each([
    ['a refusal', () => Response.json({ error: 'nope' }, { status: 403 })],
    [
      'a network failure',
      (): Response => {
        throw new Error('offline')
      },
    ],
  ])('displays an error on %s, and lets the visitor try again', async (_label, answer) => {
    const { submit, tick } = await render(answer)
    await tick()
    await submit()
    expect(container.querySelector('[role=alert]')!.textContent).toContain('erreur')
    expect(container.querySelector('form button')!.hasAttribute('disabled')).toBe(false)
  })
})
