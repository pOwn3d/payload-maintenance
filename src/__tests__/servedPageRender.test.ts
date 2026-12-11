// @vitest-environment jsdom
/**
 * Defects of the served page, played in a window: its links, its language
 * switcher, the Lottie player, the light palette and the contrast of its two
 * dark templates.
 */
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import { MaintenancePage } from '../components/MaintenancePage.js'
import { openServedPage } from './helpers/servedPage.js'

const PLAYER =
  'https://unpkg.com/@dotlottie/player-component@2.7.12/dist/dotlottie-player.js'

const status = (extra: Record<string, unknown> = {}) => ({
  enabled: true,
  template: 'minimal',
  messages: [
    { language: 'fr', title: 'Bonjour', description: 'Retour bientôt' },
    { language: 'en', title: 'Hello', description: 'Back soon' },
  ],
  backgroundColor: '#0f172a',
  textColor: '#f8fafc',
  accentColor: '#3b82f6',
  darkMode: 'dark',
  ...extra,
})

describe('call to action', () => {
  it.each(['mailto:equipe@exemple.fr', 'tel:+33123456789', 'https://exemple.fr/x'])(
    'keeps %s',
    async (buttonUrl) => {
      const { document } = await openServedPage({
        status: status({
          messages: [{ language: 'fr', title: 't', description: '', buttonLabel: 'Go', buttonUrl }],
        }),
      })
      expect(document.querySelector('.m-cta')!.getAttribute('href')).toBe(buttonUrl)
    },
  )

  it('still refuses a script URL', async () => {
    const { document } = await openServedPage({
      status: status({
        messages: [
          { language: 'fr', title: 't', description: '', buttonLabel: 'Go', buttonUrl: 'javascript:x' },
        ],
      }),
    })
    expect(document.querySelector('.m-cta')!.getAttribute('href')).toBe('#')
  })
})

describe('language switcher', () => {
  it('shows the language clicked, whatever the browser asks for', async () => {
    const { document } = await openServedPage({ status: status(), language: 'fr-FR' })
    const title = () => document.querySelector('.m-title')!.textContent
    const click = (lang: string) =>
      document.querySelector<HTMLButtonElement>(`.m-lang-btn[data-lang=${lang}]`)!.click()
    expect(title()).toBe('Bonjour')
    click('en')
    expect(title()).toBe('Hello')
    click('fr')
    expect(title()).toBe('Bonjour')
  })
})

describe('title', () => {
  it('keeps its text clipped gradient: no `background` shorthand resets the clip', async () => {
    const { document } = await openServedPage({ status: status() })
    const style = document.querySelector('.m-title')!.getAttribute('style')!
    expect(style).toContain('background-image:linear-gradient')
    expect(style).not.toMatch(/(^|;)\s*background\s*:/)
  })
})

describe('Lottie', () => {
  const players = (document: Document) =>
    [...document.querySelectorAll('script')].filter((s) => s.src.includes('dotlottie'))

  it('loads one exact version of the player, with its integrity, outside the rendered HTML', async () => {
    const { document } = await openServedPage({
      status: status({ lottieUrl: 'https://exemple.fr/a.lottie' }),
    })
    document.querySelector<HTMLButtonElement>('.m-lang-btn[data-lang=en]')!.click()
    const [script, ...others] = players(document)
    expect(others).toHaveLength(0)
    expect(script!.src).toBe(PLAYER)
    expect(script!.integrity).toMatch(/^sha384-[A-Za-z0-9+/]{64}$/)
    expect(script!.crossOrigin).toBe('anonymous')
    expect(script!.closest('#app')).toBeNull()
  })

  it('loads nothing without an animation', async () => {
    const { document } = await openServedPage({ status: status() })
    expect(players(document)).toHaveLength(0)
  })

  it('loads it from the React component too', async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.stubGlobal('fetch', async (input: unknown) =>
      Response.json(
        String(input).endsWith('/status') ? status({ lottieUrl: 'https://exemple.fr/a.lottie' }) : {},
      ),
    )
    window.matchMedia ??= (() => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    })) as unknown as typeof window.matchMedia
    const root = createRoot(document.body.appendChild(document.createElement('div')))
    await act(async () => root.render(React.createElement(MaintenancePage)))
    await vi.waitFor(() => expect(players(document)).toHaveLength(1))
    expect(players(document)[0]!.src).toBe(PLAYER)
    expect(players(document)[0]!.integrity).toMatch(/^sha384-/)
    await act(async () => root.unmount())
    vi.unstubAllGlobals()
  })
})

// ─── Colours ───

type Rgb = [number, number, number]

/** The inline style as written: jsdom's CSSOM drops some declarations. */
const styleOf = (element: Element): Record<string, string> =>
  Object.fromEntries(
    element
      .getAttribute('style')!
      .split(';')
      .filter(Boolean)
      .map((rule) => [rule.slice(0, rule.indexOf(':')).trim(), rule.slice(rule.indexOf(':') + 1)]),
  )

const parse = (colour: string): { rgb: Rgb; alpha: number } => {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(colour.trim())
  if (hex) {
    const full = hex[1]!.length === 3 ? [...hex[1]!].map((c) => c + c).join('') : hex[1]!
    return { rgb: [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as Rgb, alpha: 1 }
  }
  const parts = /rgba?\(([^)]+)\)/.exec(colour)![1]!.split(',').map(Number)
  return { rgb: parts.slice(0, 3) as Rgb, alpha: parts[3] ?? 1 }
}

const over = (top: string, below: Rgb, opacity = 1): Rgb => {
  const { rgb, alpha } = parse(top)
  return rgb.map((c, i) => c * alpha * opacity + below[i]! * (1 - alpha * opacity)) as Rgb
}

const luminance = (rgb: Rgb) => {
  const [r, g, b] = rgb.map((c) => {
    const v = c / 255
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}

const contrast = (a: Rgb, b: Rgb) => {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (high! + 0.05) / (low! + 0.05)
}

describe('light mode', () => {
  const rootStyle = async (extra: Record<string, unknown>, prefersDark = false) => {
    const { document } = await openServedPage({ status: status(extra), prefersDark })
    const style = styleOf(document.querySelector('.m-root')!)
    return { text: style.color, background: style.background }
  }

  it.each(['light', 'auto'])('turns the default dark colours light (%s)', async (darkMode) => {
    const { background, text } = await rootStyle({ darkMode })
    expect(background).toBe('#ffffff')
    expect(text).toBe('#1e293b')
  })

  it('keeps colours that are already light', async () => {
    const { background, text } = await rootStyle({
      darkMode: 'light',
      backgroundColor: '#fef3c7',
      textColor: '#422006',
    })
    expect(background).toBe('#fef3c7')
    expect(text).toBe('#422006')
  })

  it('changes nothing in dark mode', async () => {
    const { background } = await rootStyle({ darkMode: 'auto' }, true)
    expect(background).toBe('#0f172a')
  })

  it('keeps light text on the gradient template, whose surface stays coloured', async () => {
    const { text } = await rootStyle({ darkMode: 'light', template: 'gradient' })
    expect(text).toBe('#f8fafc')
  })
})

describe('aurora and neon in auto', () => {
  const cases = ['aurora', 'neon'].flatMap((template) =>
    [false, true].map((prefersDark) => ({ template, prefersDark })),
  )

  it.each(cases)(
    'every text reaches 4.5 on $template (dark preference: $prefersDark)',
    async ({ template, prefersDark }) => {
      const { document } = await openServedPage({
        prefersDark,
        status: status({
          template,
          darkMode: 'auto',
          showNewsletterForm: true,
          contactEmail: 'equipe@exemple.fr',
          estimatedEnd: new Date(Date.now() + 86_400_000).toISOString(),
          messages: [
            {
              language: 'fr',
              title: 'Bonjour',
              description: 'd',
              buttonLabel: 'Go',
              buttonUrl: 'https://exemple.fr',
            },
            { language: 'en', title: 'Hello', description: 'd' },
          ],
        }),
      })
      const $ = (selector: string) => document.querySelector<HTMLElement>(selector)!
      const style = (selector: string) => styleOf($(selector))
      const card = $('.m-title').parentElement!
      const backdrop = over(
        styleOf(card).background ?? 'rgba(255,255,255,.08)',
        parse(style('.m-root').background!).rgb,
      )
      /** Opacity the stylesheet gives the element, as the cascade resolves it. */
      const opacity = (selector: string) =>
        Number(document.defaultView!.getComputedStyle($(selector)).opacity || 1)
      const check = (what: string, colour: string, below: Rgb = backdrop, alpha = 1) =>
        expect(
          contrast(over(colour, below, alpha), below),
          `${what} (${colour})`,
        ).toBeGreaterThanOrEqual(4.5)

      const title = style('.m-title')
      const gradient = /linear-gradient\(135deg,(.+)\)/.exec(title['background-image'] ?? '')
      if (gradient && !title.color) {
        for (const stop of gradient[1]!.match(/rgba?\([^)]+\)|#[0-9a-f]+/gi)!) check('title', stop)
      } else {
        check('title', $('.m-title').style.color || title.color!)
      }
      check('description', style('.m-desc').color!, backdrop, opacity('.m-desc'))
      check('contact', style('.m-contact').color!, backdrop, opacity('.m-contact'))
      check('countdown', style('.m-flip-val').color!)
      check('countdown label', style('.m-flip-label').color!, backdrop, opacity('.m-flip-label'))
      check('consent', style('.m-consent').color!)
      for (const selector of ['.m-newsletter button', '.m-cta']) {
        const button = style(selector)
        check(selector, button.color!, parse(button.background!).rgb)
      }
      for (const button of document.querySelectorAll('.m-lang-btn')) {
        const own = styleOf(button)
        check('language button', own.color!, over(own.background!, backdrop))
      }
    },
  )
})
