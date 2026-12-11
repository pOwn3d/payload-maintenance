# @consilioweb/payload-maintenance

> Maintenance mode for Payload CMS 3 + Next.js: a configurable public page, an admin toggle, scheduling, audit history and webhooks.

[![npm](https://img.shields.io/npm/v/@consilioweb/payload-maintenance.svg)](https://www.npmjs.com/package/@consilioweb/payload-maintenance)
[![license](https://img.shields.io/npm/l/@consilioweb/payload-maintenance.svg)](LICENSE)
[![Payload](https://img.shields.io/badge/Payload-3.x-0F172A.svg)](https://payloadcms.com)

## About

Taking a Payload site offline usually means hand-rolling a Next.js middleware, a static page and a way to turn it back on. This plugin ships all three: a maintenance global in the admin panel, a standalone HTML page served by the plugin itself (no route to create), and a middleware helper that returns HTTP 503 with `Retry-After` so crawlers do not de-index the site.

Around that core it adds what an incident actually needs: an audit trail of who took the site down and for how long, Slack/Discord webhooks with retry, a notification signup form with consent and unsubscribe links, page-view analytics, and scheduled windows.

Since 0.6.0 the plugin is admin-only and fails closed: the configuration global is no longer world-readable, the admin endpoints reject users from non-admin auth collections, and a running instance keeps the last state it read when the database goes down, instead of silently reopening a site in maintenance. An instance that has never read the status serves the site by default; set [`failClosed`](#when-the-status-cannot-be-read) to serve the maintenance page instead.

## Table of Contents

- [Features](#features)
- [Installation](#installation)
- [Quick Start](#quick-start)
- [Plugin Options](#plugin-options)
- [Middleware Options](#middleware-options)
- [Templates](#templates)
- [Presets](#presets)
- [Scheduled maintenance](#scheduled-maintenance)
- [API Endpoints](#api-endpoints)
- [Collections](#collections)
- [Bypass Maintenance](#bypass-maintenance)
- [Package Exports](#package-exports)
- [Upgrading](#upgrading)
- [Personal data and retention](#personal-data-and-retention)
- [Database and updates](#database-and-updates)
- [Uninstall](#uninstall)
- [Requirements](#requirements)
- [Support](#support)
- [License](#license)

## Features

- **Self-contained maintenance page** — served as standalone HTML by `GET /api/maintenance/page`. No `/maintenance` route to create in your app.
- **12 page templates** — from `minimal` to canvas-based `particles`, plus a `custom` HTML template with `{{variables}}`.
- **12 presets** — template + colors + font, with starter messages, applied from the admin dashboard.
- **Multi-language page** — per-language title, description and CTA configured in the admin, with browser-language auto-detection and a switcher. The page chrome (countdown labels, contact and newsletter strings) ships in 10 languages: `fr`, `en`, `de`, `es`, `it`, `pt`, `nl`, `ja`, `ar`, `zh`.
- **Scheduled maintenance** — start/end dates with auto-enable and auto-disable, applied to the public status as time passes and saved by `POST /api/maintenance/schedule-check` ([wire it to a cron](#scheduled-maintenance)). A switch made by hand outranks the window.
- **Audit history** — every activation and deactivation is logged with who triggered it and how long the site was down, plus every webhook that exhausted its retries.
- **Webhooks** — Slack, Discord or custom JSON, fired on every toggle, with exponential backoff (3 attempts: 1s, 2s, 4s) and a log collection.
- **Signup form with consent** — an unticked box and its wording on the page and on the `MaintenancePage` component, nothing sent without it; `consentAt` / `consentSource` stored, one row per address (case ignored), CSV export with the proof of consent and an unsubscribe link per address. **The plugin sends no e-mail**: to tell people the site is back, export the CSV, send from your own mail tool and put each `unsubscribeUrl` in its message. Set `serverURL` in your Payload config so that the links carry your public address.
- **Page-view analytics, anonymised by default** — path, referer, user agent and a truncated IP (/24 or /48) recorded while maintenance is on, with top-paths and top-referers aggregation. `analyticsIpMode` opts into the full address or into no address at all.
- **Retention purge** — analytics dropped after 13 months by default, on demand through `DELETE /api/maintenance/analytics/purge` and daily through a Payload Jobs task when your app runs the job system. No `setInterval`, so nothing duplicates behind several instances.
- **Uninstaller** — `npx maintenance-uninstall` deletes the plugin's documents through the Payload Local API (renamed collections via `--slugs`) instead of leaving visitor IPs behind with no UI to erase them.
- **SEO** — HTTP 503 (configurable), `Retry-After` computed from the estimated end date, `X-Robots-Tag: noindex` and `<meta name="robots" content="noindex,nofollow">`.
- **Admin dashboard** at `/admin/maintenance` — toggle, live preview, subscriber count with CSV export, history timeline, preset gallery. Plus a toggle widget on the main dashboard and a sidebar nav link.
- **Design customization** — Google Fonts by name, Lottie animation by URL, dark/light/auto mode, custom CSS and HTML, logo, favicon, background image, background video, split image, social links (8 platforms), contact email.

### Security

- **Admin-only authorization** — the maintenance global and the seven admin endpoints require a user of the Payload admin collection (`config.admin.user`) who also passes that collection's `access.admin` when it defines one, not merely `req.user`. Override with `adminCollectionSlug`, or plug your own RBAC with `adminAccess`.
- **The `/admin/maintenance` view is gated too** — Payload deliberately skips its own `canAccessAdmin` redirect for *custom* admin views and delegates the decision to the view, so `/admin/maintenance` enforces it itself: it requires both Payload's `canAccessAdmin` and the same `isMaintenanceAdmin` gate as the endpoints, and redirects to `/admin/unauthorized` otherwise. Without it, a member of any other auth collection of your app (a `customers` account created by public sign-up) reached the admin panel through this route.
- **Field-level guards** — `webhooks[].url`, `bypassSecret`, `allowedIPs` and `notifyEmail` carry their own `access.read`, so they stay hidden even if a host re-opens the global.
- **Rate limiting per IP** on the public endpoints: status 60/min, newsletter 5/min, track 30/min, unsubscribe 10/min. Newsletter and track also have a cap for all callers together (200 and 600 per minute). See [Client IP and proxies](#client-ip-and-proxies).
- **Fail-closed status** — `GET /status` answers `503` instead of a fabricated `{ enabled: false }` when the global cannot be read, and the middleware keeps the last known state when `/status` fails (see [`failClosed`](#when-the-status-cannot-be-read) for an instance that has none yet).
- **Auth cookie validation** — the middleware validates the Payload token against `/api/<usersCollectionSlug>/me` (positive and negative answers cached 15s; transient failures are not cached).
- **Input validation** — email regex on signup, IANA timezone, schedule cross-field (end after start), custom CSS rejecting `script`/`iframe`, preset ID whitelist, UUID check on unsubscribe.
- **CSV export hardening** — every cell quoted, and formula-injection prefixes (`=`, `+`, `-`, `@`, tab, CR) neutralised.
- **`trustProxy` / `trustedProxyHops`** — control whether `x-forwarded-for` / `x-real-ip` is trusted, and which entry of the chain is the real client. The plugin option now reaches every rate-limited endpoint (`/status`, `/newsletter`, `/track`, `/unsubscribe`); the middleware has its own pair, which governs the `allowedIPs` check.
- **SSRF guard on webhooks** — a webhook URL that resolves to a loopback, RFC1918, CGNAT or link-local address (including its IPv4-mapped IPv6 form, `::ffff:10.0.0.1`) is refused before the request leaves, redirects are never followed, and `allowedWebhookHosts` narrows the destinations further. The target is **re-resolved before every retry**, and **webhook URLs must be `https://`**: the guard resolves the name itself and `fetch` then resolves it again, so a record with a 0s TTL can swap in an internal address between the two. Over TLS the certificate is the pin — an internal service cannot present one valid for the configured hostname — which plaintext `http://` does not offer. `allowedWebhookHosts` remains the only control that does not depend on that reasoning: set it (`['hooks.slack.com', 'discord.com']`) whenever you can.
- **Signed bypass cookie** — the cookie carries `<expiry>.<HMAC-SHA256>` instead of the string `true`, is only accepted when a `bypassSecret` is configured, and both it and `?bypass=` are compared in constant time.
- **Throttles keyed by caller, never globally** — wrong `?bypass=` values and unknown auth cookies are counted per resolved client IP (10/min and 30/min). There is deliberately no global bucket and no shared `unknown` bucket: one would let any anonymous visitor exhaust it and lock the operator out of their own bypass. A caller whose IP cannot be resolved is therefore not throttled on these two paths — configure `trustProxy` / `trustedProxyHops`, and use a high-entropy `bypassSecret`.
- **Auth cache split in two zones** — validated sessions and rejected tokens are capped separately (500 each), so a flood of unknown cookies cannot evict the entries of signed-in admins.
- **Sandboxed custom HTML** — `customHTML` / `customCSS` are rendered inside an `iframe sandbox=""` (opaque origin, scripting disabled), so a stored payload cannot execute on the site's origin.
- **Admin-only collections** — the four plugin collections (`subscribers`, `history`, `analytics`, `webhook-logs`) answer `read` / `create` / `update` / `delete` only for the admin collection (or your `adminAccess`), never for any authenticated user of another auth collection.
- **Segment-boundary path matching** — `excludedPaths: ['/admin']` no longer leaves `/administration-des-ventes` online.
- **Isolated admin components** — the sidebar nav link (rendered on *every* admin page) and the dashboard toggle each sit behind their own error boundary with a silent fallback, so an exception in a maintenance widget cannot take down the whole Payload panel. The `/admin/maintenance` view has one too, with a visible fallback and a retry that actually remounts the subtree.

## Installation

```bash
pnpm add @consilioweb/payload-maintenance
```

Or with npm / yarn:

```bash
npm install @consilioweb/payload-maintenance
yarn add @consilioweb/payload-maintenance
```

### Peer Dependencies

| Package | Version | Required |
|---------|---------|----------|
| `payload` | `^3.90.0` | **Yes** |
| `@payloadcms/next` | `^3.90.0` | Optional (admin view) |
| `@payloadcms/ui` | `^3.90.0` | Optional (admin UI) |
| `@payloadcms/translations` | `^3.90.0` | Optional (i18n) |
| `next` | `>=15.5.28 <16.0.0 \|\| >=16.4.5 <17.0.0` | Optional (middleware, admin view) |
| `react` | `^19.0.0` | Optional (client components) |
| `react-dom` | `^19.0.0` | Optional (client components) |

> [!IMPORTANT]
> **The floors are security floors.** Payload below `3.90.0` and Next.js below `15.5.28`
> (or `16.4.5` on the 16 line) have published critical advisories. Nothing in this plugin needs
> a newer API. The `@payloadcms/*` packages ship in lockstep with `payload`, so keep them all on
> the same version. `@payloadcms/next` has its own Next.js range, which does not list the `15.5`
> line: check it before choosing a version, Next.js 16 satisfies both.

> [!IMPORTANT]
> **Next.js 16 + Turbopack — known issue.** With Next.js 16 and Turbopack (the default bundler) you may hit a `createContext is not a function` error during `next build`. This is a Payload CMS issue ([#15429](https://github.com/payloadcms/payload/issues/15429), [#14330](https://github.com/payloadcms/payload/discussions/14330)), not specific to this plugin.
>
> Workaround — add this to your admin page (`src/app/(payload)/admin/[[...segments]]/page.tsx`):
> ```ts
> export const dynamic = 'force-dynamic'
> ```
>
> And list the plugin in `transpilePackages` in `next.config.ts`:
> ```ts
> transpilePackages: ['@consilioweb/payload-maintenance'],
> ```
>
> Next.js 15 works without any workaround.

## Quick Start

### 1. Add the plugin

```ts
// payload.config.ts
import { buildConfig } from 'payload'
import { maintenancePlugin } from '@consilioweb/payload-maintenance'

export default buildConfig({
  plugins: [
    maintenancePlugin({
      languages: [
        { label: 'Francais', value: 'fr' },
        { label: 'English', value: 'en' },
      ],
    }),
  ],
  // ...rest of your config
})
```

### 2. Add the middleware

```ts
// src/middleware.ts
import { NextResponse, type NextRequest } from 'next/server'
import { createMaintenanceMiddleware } from '@consilioweb/payload-maintenance/middleware'

const maintenanceMiddleware = createMaintenanceMiddleware()

export async function middleware(request: NextRequest) {
  const maintenanceResponse = await maintenanceMiddleware(request)
  if (maintenanceResponse) return maintenanceResponse
  return NextResponse.next()
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)'],
}
```

On **Next.js 16**, the `middleware` file convention is deprecated in favour of `proxy`. Use `src/proxy.ts` instead (keep only one of the two files):

```ts
// src/proxy.ts
import { NextResponse, type NextRequest } from 'next/server'
import { createMaintenanceMiddleware } from '@consilioweb/payload-maintenance/middleware'

const maintenanceMiddleware = createMaintenanceMiddleware()

export async function proxy(request: NextRequest) {
  const maintenanceResponse = await maintenanceMiddleware(request)
  if (maintenanceResponse) return maintenanceResponse
  return NextResponse.next()
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)'],
}
```

### 3. Regenerate the importmap

```bash
pnpm generate:importmap
```

The plugin then adds:

- a **Maintenance** global (`maintenance`)
- up to **4 collections** — subscribers, history and analytics follow their `enable*` flags, webhook logs is always added
- **13 API endpoints**, including the standalone HTML page
- an admin **dashboard view** at `/admin/maintenance`
- a **toggle widget** on the main admin dashboard and a **sidebar nav link**

> The maintenance page is self-contained: the plugin serves it via `GET /api/maintenance/page`. You do not need to create a `/maintenance` route in your Next.js app.

## Plugin Options

Everything passed to `maintenancePlugin()`. The deprecated options below still compile and log a warning at boot: they are middleware concerns and the plugin never reads them. They are **not removed in this release** — dropping them would break the build of every consumer that passes one. Planned removal: **v1.0.0, not before 2027-03-08**.

Each was re-examined rather than assumed dead. Four cannot be wired at all without either publishing a secret (`bypassSecret`) or adding an endpoint the middleware would have to call before it decides anything (`allowedIPs`, `bypassCookieName`, `usersCollectionSlug`); one was never implemented and honouring it now would be a new feature, not a fix (`maintenancePageComponent`). `authBypass` was the exception, and it is wired — see its row below.

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `globalSlug` | `string` | `'maintenance'` | Slug of the configuration global |
| `endpointBasePath` | `string` | `'/maintenance'` | Prefix for every API endpoint |
| `languages` | `{ label: string; value: string }[]` | `[{ Francais, fr }, { English, en }]` | Languages offered for the maintenance page messages |
| `excludedPaths` | `string[]` | `[routes.admin, routes.api]` | Paths reported as always accessible by `GET /status`. The Next.js middleware has its own `excludedPaths` and does not read this one — keep both in sync |
| `addDashboardView` | `boolean` | `true` | Register the admin view at `/admin/maintenance` |
| `showDashboardToggle` | `boolean` | `true` | Show the toggle widget on the main admin dashboard |
| `mediaCollectionSlug` | `string` | `'media'` | Collection used for logo, favicon, background and split image uploads |
| `enableSubscribers` | `boolean` | `true` | Add the newsletter subscribers collection and its endpoints |
| `subscribersSlug` | `string` | `'maintenance-subscribers'` | Slug of the subscribers collection |
| `enableHistory` | `boolean` | `true` | Add the history / audit collection |
| `historySlug` | `string` | `'maintenance-history'` | Slug of the history collection |
| `enableAnalytics` | `boolean` | `true` | Add the analytics collection and its endpoints |
| `analyticsSlug` | `string` | `'maintenance-analytics'` | Slug of the analytics collection |
| `analyticsIpMode` | `'anonymized' \| 'full' \| 'none'` | `'anonymized'` | How the visitor's IP is **stored**. `anonymized` truncates IPv4 to /24 and IPv6 to /48; `full` keeps the whole address (you then need your own lawful basis); `none` writes no `ip` field at all. Rate limiting always uses the full address, which never leaves the process |
| `analyticsRetentionDays` | `number` | `395` | Days of analytics kept by the purge — 13 months, the CNIL ceiling for audience measurement. A value below `1` disables the purge instead of deleting everything |
| `subscribersRetentionDays` | `number` | `undefined` | Days of subscribers kept by the purge. Off by default: a subscriber row is also the proof of their consent |
| `webhookLogsSlug` | `string` | `'maintenance-webhook-logs'` | Slug of the webhook logs collection (always added) |
| `lockDocuments` | `boolean` | `true` | Set to `false`, then apply the schema, before removing the plugin (see "Uninstall") |
| `enableScheduling` | `boolean` | `true` | Add scheduled maintenance and the `schedule-check` endpoint |
| `adminCollectionSlug` | `string` | Payload's admin collection (`config.admin.user`) | Collection whose users may administer maintenance mode: toggle, stats, export, analytics, presets, and read/update the global. When that collection defines `access.admin`, the user must pass it too |
| `adminAccess` | `({ req }) => boolean \| Promise<boolean>` | `undefined` | Custom authorization check for the admin endpoints, the global and the `/admin/maintenance` view. Overrides `adminCollectionSlug` and the collection's `access.admin` — plug your own RBAC here. Note: the admin **view** additionally requires Payload's own `canAccessAdmin`, so granting maintenance to a collection outside `config.admin.user` opens the endpoints, not that page (Payload refuses that account everywhere else in `/admin` anyway) |
| `trustProxy` | `boolean` | `true` | Trust `x-forwarded-for` / `x-real-ip` when resolving the client IP, on every rate-limited endpoint (`/status`, `/newsletter`, `/track`, `/unsubscribe`). Set `false` when not behind a trusted reverse proxy, see [Client IP and proxies](#client-ip-and-proxies) |
| `trustedProxyHops` | `number` | `1` | How many reverse proxies append to `x-forwarded-for`. The client IP is read as `parts[length - trustedProxyHops]`, because a conforming proxy **appends** the peer address — the first element of the header is whatever the caller sent. Use `2` for CDN + load balancer |
| `allowedWebhookHosts` | `string[]` | `undefined` | Allow-list of hostnames the webhook sender may contact (sub-domains match). **Recommended** — it is the only SSRF control that does not depend on DNS timing. Private, loopback, link-local and plaintext `http://` targets are refused regardless of this option |
| ~~`allowedIPs`~~ | `string[]` | `[]` | **Deprecated — no effect.** The IP check runs in the Next.js middleware: pass it to `createMaintenanceMiddleware({ allowedIPs })` |
| ~~`bypassSecret`~~ | `string` | `undefined` | **Deprecated — no effect.** Pass it to `createMaintenanceMiddleware({ bypassSecret })` |
| ~~`bypassCookieName`~~ | `string` | `'maintenance-bypass'` | **Deprecated — no effect.** The cookie is set and read by the middleware: `createMaintenanceMiddleware({ bypassCookieName })` |
| `authBypass` | `boolean` | `true` | Seeds the **default value** of the `authBypass` checkbox on the global, which `/status` publishes and the middleware honours. Was a no-op before; it is now the only one of these middleware-shaped options that could be wired without exposing a secret. `defaultValue` applies to a global that has never been saved, so an existing install keeps its stored value — change it in the admin, or override it for everyone with `createMaintenanceMiddleware({ authBypass: false })` |
| ~~`usersCollectionSlug`~~ | `string` | `undefined` | **Deprecated — no effect.** It only ever configured the middleware auth bypass: `createMaintenanceMiddleware({ usersCollectionSlug })`. It does **not** drive the admin authorization gate — `adminCollectionSlug` does |
| ~~`maintenancePageComponent`~~ | `string` | `undefined` | **Deprecated — never implemented.** The page is served by `GET /api/maintenance/page`; override it with the middleware option `maintenancePagePath` |

## Middleware Options

Everything passed to `createMaintenanceMiddleware()`.

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `apiUrl` | `string` | Request origin | Base URL of the Payload API |
| `excludedPaths` | `string[]` | `['/admin', '/api']` | Never-blocked paths, matched on segment boundaries |
| `cacheDuration` | `number` | `10` | Status cache, in seconds |
| `apiRoute` | `string` | `'/api'` | Payload `routes.api` of the host. The defaults of `statusEndpoint`, `maintenancePagePath` and `excludedPaths` follow it, as do the auth-bypass calls |
| `statusEndpoint` | `string` | `'/api/maintenance/status'` | Status endpoint to poll. The auth bypass also asks it whether an account may pass (`canBypass`) |
| `maintenancePagePath` | `string` | `'/api/maintenance/page'` | Standalone HTML page endpoint to serve |
| `return503` | `boolean` | `true` | Answer HTTP 503 instead of 200 |
| `authBypass` | `boolean` | `true` | Let signed-in administrators through, see [Bypass Maintenance](#bypass-maintenance) |
| `authCookieName` | `string` | `'payload-token'` | Payload auth cookie name |
| `usersCollectionSlug` | `string` | `'users'` | Collection queried to validate the auth cookie — must be the Payload admin collection |
| `bypassCookieName` | `string` | `'maintenance-bypass'` | Bypass cookie name |
| `bypassSecret` | `string` | `undefined` | Enables `?bypass=SECRET`, which sets a 24h **signed** cookie (HMAC-SHA256 over the expiry). Without it, no bypass cookie is ever honoured. Compared in constant time; failed attempts are throttled. Server-side only, never exposed by the API |
| `allowedIPs` | `string[]` | `[]` | IPs that bypass maintenance. Only meaningful behind a proxy that rewrites `x-forwarded-for` — see `trustedProxyHops`. Server-side only, never exposed by the API |
| `trustProxy` | `boolean` | `true` | Trust `x-forwarded-for` / `x-real-ip` when resolving the client IP for the `allowedIPs` check. Distinct from the plugin option of the same name |
| `trustedProxyHops` | `number` | `1` | Number of reverse proxies appending to `x-forwarded-for`. The trusted value is the entry the closest proxy added, not the first element of the header |
| `bypassCookieMaxAge` | `number` | `86400` | Lifetime of the bypass cookie, in seconds. The cookie carries a signed, expiring proof — never a boolean |
| `failClosed` | `boolean` | `false` | Serve the maintenance page while the status has never been read, see below |

### Paths left open

Whatever the options say, these are never blocked: `/_next`, static files (`.ico .png .jpg .jpeg .gif .svg .webp .css .woff .woff2 .ttf .eot .mp4 .webm .webmanifest .lottie`), `/robots.txt` and XML sitemaps (`sitemap*.xml`, `*-sitemap.xml`, `sitemap/<name>.xml`), so crawlers keep reading them during maintenance.

Scripts of your own in `public/` (`/sw.js`, a widget…) are blocked like any page. To keep one open, list it in `excludedPaths`.

`/maintenance` shows the maintenance page only while maintenance is on. When it is off, the path belongs to your site. To look at the page while the site is open, use the preview on `/admin/maintenance`.

If the page endpoint fails or answers something else than HTML, the middleware serves a short built-in page, still with `503`.

**If your Payload config changes `routes.admin`**, the middleware does not know it: without this, the login page of your admin answers `503`. Give it the same path. The list replaces the default one, so keep `/api`:

```ts
createMaintenanceMiddleware({ excludedPaths: ['/backoffice', '/api'] }) // routes: { admin: '/backoffice' }
```

Set the plugin option `excludedPaths` to the same list.

### Custom `routes` or `endpointBasePath`

The plugin's admin screens and its HTML page follow `routes.admin`, `routes.api` and `endpointBasePath` on their own. The middleware runs apart from the Payload config: tell it.

```ts
// routes: { admin: '/backoffice', api: '/backend' }, endpointBasePath: '/maint'
createMaintenanceMiddleware({
  apiRoute: '/backend',
  excludedPaths: ['/backoffice', '/backend'],
  statusEndpoint: '/backend/maint/status',
  maintenancePagePath: '/backend/maint/page',
})
```

`apiRoute` alone is enough when only `routes.api` changes (add `excludedPaths` for a renamed admin). With the React component, pass `<MaintenancePage statusEndpoint="/backend/maint/status" />`. The `/api/...` paths in this README read accordingly.

### When the status cannot be read

The middleware asks `GET /status` at most once per `cacheDuration`; requests arriving while that call is pending wait for it. When it fails (database down, error, no answer within 30 seconds):

- an instance that has already read a status keeps it;
- an instance that never has (just started or redeployed) **serves the site** by default. With `failClosed: true` it serves the maintenance page until the status answers, which also takes the site offline if `/status` is simply misconfigured.

The status call is exempt from the rate limit when the middleware can read `PAYLOAD_SECRET` from its environment and it is the secret of your Payload config. With a secret from another source, that call counts like a visitor's.

On an admin login, the middleware checks the session cookie with Payload by sending the token in an `Authorization: JWT` header, which works with `serverURL` and `csrf` set. If you change `auth.jwtOrder`, keep `JWT` in it.

### Client IP and proxies

Next.js and Payload do not tell the plugin the address of the connection. The only source is the `x-forwarded-for` / `x-real-ip` header, and **with no reverse proxy in front of your app, the visitor writes that header**.

- **Behind a proxy** (Vercel, Nginx, Caddy, a CDN…): keep `trustProxy: true` and set `trustedProxyHops` to the number of proxies.
- **Without a proxy**: set `trustProxy: false` in both the plugin and the middleware, and do not use `allowedIPs`: anyone could send an allowed address. With `trustProxy: false` no caller can be told apart: status and unsubscribe are not limited, newsletter keeps its cap of 200 per minute for everyone together, and track records at most 30 views per minute in total. Subscribers and analytics rows get `unknown` as their IP.

## Templates

Chosen from the `template` select on the maintenance global. All 12 are rendered by the standalone page endpoint, which is what visitors see.

| Template | Description |
|----------|-------------|
| `minimal` | Clean icon + message layout (default) |
| `countdown` | SVG circular ring countdown |
| `coming-soon` | Flip card countdown with separators |
| `glassmorphism` | Frosted glass card with floating orbs |
| `gradient` | Multi-color animated gradient background |
| `split-screen` | Content left, image right (responsive) |
| `video-background` | MP4 video with overlay |
| `aurora` | Northern lights: animated gradient layers, floating particles, SVG waves |
| `neon` | Cyberpunk: pulsing neon glow, grid background, scanline, corner brackets |
| `mesh` | Animated blobs with `mix-blend-mode` and noise texture |
| `particles` | Canvas particle system with mouse interaction |
| `custom` | Full custom HTML with `{{variables}}` |

> The exported React `MaintenancePage` component implements the first seven plus `custom`; `aurora`, `neon`, `mesh` and `particles` fall back to its default layout there. Use the served page (`/api/maintenance/page`, which the middleware fetches) for the full set.

## Presets

A look (template, colors, font), applied from the admin dashboard after a confirmation. Your messages and the signup-form setting are kept; the preset's own starter messages are written only on a page that has none, in the configured languages it speaks (French, English). Listed by `GET /api/maintenance/presets`, applied by `POST /api/maintenance/presets/apply`.

| Preset | Template | Style |
|--------|----------|-------|
| `corporate-blue` | countdown | Professional dark blue (Inter) |
| `startup-launch` | gradient | Purple/pink dynamic (Space Grotesk) |
| `minimal-elegant` | minimal | Clean dark (DM Sans) |
| `glass-premium` | glassmorphism | Luxurious purple (Outfit) |
| `coming-soon-creative` | coming-soon | Teal creative (Sora) |
| `light-clean` | minimal | Light mode (Plus Jakarta Sans) |
| `warm-gradient` | gradient | Warm orange tones (Poppins) |
| `tech-dark` | countdown | Cyan tech (JetBrains Mono) |
| `aurora-borealis` | aurora | Teal/violet northern lights (Space Grotesk) |
| `cyberpunk-neon` | neon | Magenta/cyan cyberpunk (Orbitron) |
| `mesh-modern` | mesh | Indigo/rose modern blobs (Geist) |
| `particles-cosmic` | particles | Deep space constellation (Inter) |

**Light mode** (`darkMode: light`, or `auto` on a light system): on the page served at `/api/maintenance/page`, colors that are already light are kept, others become dark text on white. The `gradient` template keeps its colors. The `MaintenancePage` component does not adapt the colors yet.

**Lottie**: the player (`@dotlottie/player-component` 2.7.12, loaded from unpkg with an integrity check) is fetched only when an animation URL is set; a strict Content-Security-Policy must allow `https://unpkg.com`. A `.json` animation served from your own `public/` folder needs its path in `excludedPaths`.

## Scheduled maintenance

Set the dates in the **Scheduling** tab and tick auto-enable, auto-disable or both. `GET /status`, and therefore the site, follows the window on its own. Dates are exact instants entered in your browser's local time; the `timezone` field is informative and does not move them.

### The switch outranks the window

If you switch maintenance by hand against a window, the automation that would undo your choice is unticked:

| You switch | When | What is unticked |
|------------|------|------------------|
| off | during the window | auto-enable |
| on | after the end | auto-disable |

A window that has not started, or that you do not contradict, stays armed. Tick the box again when you plan the next window. When no cron runs, use the switch (dashboard or `/admin/maintenance`) to reopen the site during a window: the checkbox in the settings form still shows the stored value.

### Cron

Without a cron, a window opens and closes the site but **leaves no history entry and fires no webhook**. Have a scheduler call `POST /api/maintenance/schedule-check`, authenticated with an [API key](https://payloadcms.com/docs/authentication/api-keys):

1. Enable keys on your admin collection: `auth: { useAPIKey: true }`. This adds columns to that collection: create and run a migration if your project uses them.
2. Create a user for the scheduler that the maintenance [admin check](#api-endpoints) accepts (`access.admin`, or your `adminAccess`), tick **Enable API Key** and keep the key in your secret manager.
3. Put the header in a file only the cron user can read, for example `/etc/maintenance-cron.header`, containing `Authorization: users API-Key <key>` (`users` is the collection slug), then:

```cron
* * * * * curl -fsS -X POST -H @/etc/maintenance-cron.header https://example.com/api/maintenance/schedule-check
```

That account holds every right the admin check grants, so give it a key nothing else uses.

## API Endpoints

Paths are relative to `endpointBasePath` (default `/maintenance`) under Payload's `/api`. **Admin** means a user of the admin collection who passes its `access.admin` when it defines one — see `adminCollectionSlug` and `adminAccess`; anything else answers `401`.

| Method | Path | Access | Description |
|--------|------|--------|-------------|
| `GET` | `/api/maintenance/status` | Public | Public status subset. Outside maintenance, only an admin gets the page settings; anyone else gets `enabled`, `isAuthenticated` and `showDashboardToggle`. Answers `503` with `Retry-After: 10` if the global cannot be read |
| `POST` | `/api/maintenance/toggle` | Admin | Turn maintenance on or off |
| `POST` | `/api/maintenance/newsletter` | Public | Signup — requires `{ email, consent: true }`. Answers `403` while maintenance is off, the form is hidden or `enableSubscribers` is `false` |
| `GET` | `/api/maintenance/stats` | Admin | Subscriber count and recent history |
| `GET` | `/api/maintenance/subscribers/export` | Admin | CSV export (only when `enableSubscribers`) |
| `GET` | `/api/maintenance/unsubscribe` | Public | Page asking to confirm, by token (only when `enableSubscribers`). Changes nothing |
| `POST` | `/api/maintenance/unsubscribe` | Public | Removes the address of that token |
| `POST` | `/api/maintenance/track` | Public | Record a page view (only when `enableAnalytics`). Records nothing while maintenance is off |
| `GET` | `/api/maintenance/analytics` | Admin | Analytics data (only when `enableAnalytics`) |
| `DELETE` | `/api/maintenance/analytics/purge` | Admin | Run the retention purge now. Always registered, including when analytics are off, because `subscribersRetentionDays` may still be set |
| `POST` | `/api/maintenance/schedule-check` | Admin | Apply the scheduled window (only when `enableScheduling`) |
| `GET` | `/api/maintenance/config` | Public | Slugs and base path |
| `GET` | `/api/maintenance/page` | Public | Standalone HTML maintenance page |
| `GET` | `/api/maintenance/presets` | Public | List the available presets |
| `POST` | `/api/maintenance/presets/apply` | Admin | Apply a preset to the global |

## Collections

**Admin** below means the same gate as the endpoints: a user of the admin collection (`adminCollectionSlug`, defaulting to `config.admin.user`) who passes its `access.admin` when it defines one, or your `adminAccess`. It is *not* "any authenticated user" — a member of another auth collection of your app (a `customers` account) is refused, which is what closed the hole where a customer could read the subscriber emails and IPs over `/api/<slug>`.

| Slug | Role | Read | Create | Update | Delete |
|------|------|------|--------|--------|--------|
| `maintenance-subscribers` | Newsletter signups | Admin | Admin | Admin | Admin |
| `maintenance-history` | Audit trail of every toggle | Admin | Admin | Never | Admin |
| `maintenance-analytics` | Page views during maintenance | Admin | Admin | Never | Admin |
| `maintenance-webhook-logs` | Webhook delivery attempts | Admin | Admin | Never | Admin |

Subscribers, history and analytics are only added when their `enable*` option is left on; webhook logs is always added. The plugin's own writes go through the Local API and are not subject to these rules — a public signup must call `POST /api/maintenance/newsletter`, which enforces the rate limit, the consent check and email validation.

### `maintenance-subscribers`

| Field | Type | Description |
|-------|------|-------------|
| `email` | email (unique) | Subscriber email |
| `language` | text | Browser language, normalised to `xx` / `xx-XX` or `unknown` |
| `subscribedAt` | date | Registration date |
| `ip` | text | IP address |
| `userAgent` | text | Browser user agent |
| `consentAt` | date | GDPR consent timestamp |
| `consentSource` | text | Consent origin (`maintenance-page`) |
| `unsubscribeToken` | text (unique) | Token for the unsubscribe link |

### `maintenance-history`

| Field | Type | Description |
|-------|------|-------------|
| `action` | select | `activated` / `deactivated` / `webhook-failed`. The schema also accepts `scheduled-start`, `scheduled-end` and `config-updated`, which nothing writes today — a window saved by `schedule-check` flips `enabled`, so it is logged as `activated` / `deactivated` |
| `triggeredBy` | text | User email, or `system` |
| `timestamp` | date | When it happened |
| `duration` | text | How long maintenance lasted (on deactivation) |
| `details` | json | Template and message count |

## Bypass Maintenance

| Method | How |
|--------|-----|
| **Bypass cookie** | Visit `?bypass=YOUR_SECRET`, which sets a 24h signed cookie. Requires `createMaintenanceMiddleware({ bypassSecret })` — the admin field alone is **not** read by the middleware. Without a configured secret, no bypass cookie is accepted |
| **IP whitelist** | Requires `createMaintenanceMiddleware({ allowedIPs })` — the admin field alone is **not** read by the middleware |
| **Auth bypass** | Signed-in accounts that may administer maintenance mode see the real site: an account of the admin collection that passes its `access.admin`, or, if you set the plugin's `adminAccess`, one it accepts. Every other account gets the maintenance page. The middleware's `usersCollectionSlug` must name the admin collection. Enabled by the `authBypass` checkbox on the global and the middleware's `authBypass` option |
| **Route exclusion** | List routes (`/pricing`, `/legal/*`) in the global's "Excluded routes" field |
| **Path exclusion** | The middleware's `excludedPaths` (default `/admin`, `/api`), matched on segment boundaries |

## Package Exports

| Sub-path | Exposes | Environment |
|----------|---------|-------------|
| `.` | Plugin, global, collection factories, endpoint handlers, presets, access helper, types | Server |
| `./client` | `MaintenancePage`, `MaintenanceToggle`, `MaintenanceViewClient`, `MaintenanceNavLink` | Client (`'use client'`) |
| `./views` | `MaintenanceView` — the admin view server component | Server (RSC) |
| `./middleware` | `createMaintenanceMiddleware`, `MaintenanceMiddlewareConfig` | Next.js middleware (edge) |

```ts
// Server
import {
  maintenancePlugin,
  createMaintenanceGlobal,
  createSubscribersCollection,
  createHistoryCollection,
  createAnalyticsCollection,
  createWebhookLogsCollection,
  createStatusHandler,
  createToggleHandler,
  createNewsletterHandler,
  createSubscribersExportHandler,
  createStatsHandler,
  createScheduleCheckHandler,
  createTrackViewHandler,
  createAnalyticsHandler,
  createUnsubscribeHandler,
  createPresetsListHandler,
  createApplyPresetHandler,
  createMaintenancePageHandler,
  isMaintenanceAdmin,
  rateLimit,
  rateLimitResponse,
  getNowInTimezone, // deprecated — display formatting only
  presets,
  getPreset,
  presetToPayloadData,
} from '@consilioweb/payload-maintenance'

import type {
  MaintenancePluginConfig,
  MaintenanceMessage,
  MaintenanceStatus,
  MaintenanceTemplate,
  MaintenanceType,
  ScheduleConfig,
  SocialLink,
  WebhookConfig,
  MaintenancePreset,
  AdminAccessCheck,
  AdminAccessOptions,
} from '@consilioweb/payload-maintenance'

// Client — React components
import {
  MaintenancePage,
  MaintenanceToggle,
  MaintenanceViewClient,
  MaintenanceNavLink,
} from '@consilioweb/payload-maintenance/client'

// Views — admin server component
import { MaintenanceView } from '@consilioweb/payload-maintenance/views'

// Middleware — Next.js helper
import { createMaintenanceMiddleware } from '@consilioweb/payload-maintenance/middleware'
import type { MaintenanceMiddlewareConfig } from '@consilioweb/payload-maintenance/middleware'
```

`isMaintenanceAdmin(req, { adminCollectionSlug, adminAccess })` is exported so you can gate endpoints of your own with the same rule the plugin uses.

`getNowInTimezone` is deprecated since 0.6.0 and kept only because it is part of the published API surface. It reparses a wall-clock string as server-local time, so never compare its result against a Payload date field — schedule comparisons use plain UTC instants. Safe for display formatting only.

## Upgrading

### 0.10.0 -> 0.10.1

**No schema change.** Only maintenance administrators now pass the maintenance page. If your `statusEndpoint` points to a route of your own, it must forward the request headers and the `canBypass` field.

### 0.9.1 -> 0.10.0

**No schema change** when you come from 0.9.x. Coming from 0.8.x or older, read the next section first.

The supported versions are higher, which can break an installation:

- `payload` and `@payloadcms/*`: `3.90.0` or later;
- `next`: `15.5.28` or later on the 15 line, `16.4.5` or later on the 16 line;
- Node.js 22 or later.

npm refuses to install over an older version (`ERESOLVE`); pnpm and yarn warn. Upgrade Payload and Next.js first.

### 0.8.x -> 0.9.0

**If your Payload config has a `jobs` key, this upgrade changes your schema and needs a migration.** The plugin registers a scheduled task (the retention purge), and Payload stores scheduling data for it: a `meta` column on `payload_jobs` and a `payload-jobs-stats` global. Without the migration, queueing **any** job fails, including your own (`table payload_jobs has no column named meta` on SQLite):

```bash
pnpm payload migrate:create maintenance_jobs
pnpm payload migrate
```

With schema push (development), restarting the dev server is enough. If your config already had a scheduled task of its own, these columns exist and the migration is empty. The task is not registered when both `enableAnalytics` and `enableSubscribers` are `false`.

**Without a `jobs` key: no schema change, no migration to generate.** The collections and the global have the same columns as in 0.8.0.

What changes for you:

- **Visitor IPs in `maintenance-analytics` are now truncated before they are written** (IPv4 to /24, IPv6 to /48). Rows already stored keep their full address: the change applies to new writes only. Set `analyticsIpMode: 'full'` to restore the previous behaviour, and read the "Personal data and retention" section below before you do. Rate limiting is unaffected — it always used, and still uses, the full address in memory.
- **Analytics are purged after 395 days** by `DELETE /api/maintenance/analytics/purge`, and automatically by a Payload Jobs task **only if your config already has a `jobs` key**. Nothing runs on its own otherwise. On a long-lived install this first run may delete a lot: check the count with the endpoint before wiring a schedule, or raise `analyticsRetentionDays`.
- **`authBypass` stopped being a no-op.** It now seeds the default value of the checkbox on the global. An install whose global has already been saved is unaffected; a fresh install with `authBypass: false` now starts with the checkbox off.
- **A `maintenance-uninstall` binary ships with the package.** See "Uninstall".
- The newsletter email field gained an `aria-label` and got its focus indicator back on both renderers.

### 0.6.x -> 0.7.0 -> 0.8.0

**No schema change. No migration to generate.** Verified on the diff of `src/collections` and `src/globals` between v0.6.0 and 0.8.0: only `access`, `hooks` and `admin.description` moved.

Two changes need an action from you.

**1. Webhooks must be `https://`.** An existing `http://` webhook **stops firing**. It is not rejected in the admin panel — the field validation still accepts `http://` on purpose, so that saving the global does not become impossible for an install that already has one — but `fireWebhook` refuses it at send time and records the refusal in `maintenance-webhook-logs` with `status: failed`, `statusCode: 0` and `Refused before sending: ...`.

The consequence is worth stating plainly: **you will see nothing in the admin, only deliveries that stop.** Check it now:

```
# Any refused delivery, most recent first
GET /api/maintenance-webhook-logs?where[status][equals]=failed&sort=-timestamp
```

Then edit each `http://` URL on the maintenance global to `https://`. While you are there, set `allowedWebhookHosts: ['hooks.slack.com', 'discord.com']` — it is the only SSRF control here that does not depend on DNS timing.

**2. Admin-only authorization.** The global and the six admin endpoints now require a user of the Payload admin collection, not merely `req.user`. If your app has other auth-enabled collections and someone relied on that, point `adminCollectionSlug` at the right collection or plug `adminAccess`.

## Personal data and retention

The plugin stores personal data in two of its four collections. This section is written to be copied into your record of processing activities; **you** are the controller, the plugin is the tool.

| Collection | Personal data | Written by | Possible lawful basis | Default retention |
|------------|---------------|-----------|----------------------|-------------------|
| `maintenance-analytics` | IP (truncated by default), user agent, referer, path | Every visitor of the maintenance page, automatically | Legitimate interest, **only** while the IP is truncated and the retention is bounded (CNIL audience-measurement exemption). With `analyticsIpMode: 'full'`, consent is the realistic basis | **395 days** (13 months) |
| `maintenance-subscribers` | Email, IP, user agent, `consentAt`, `consentSource` | The visitor, by submitting the newsletter form with `consent: true` | Consent. The IP and user agent are the *proof* of that consent, which is why they are kept | **None by default** — set `subscribersRetentionDays` |
| `maintenance-history` | The email of the admin who toggled maintenance | The plugin, on each toggle | Legitimate interest (audit trail) | None |
| `maintenance-webhook-logs` | Delivery URL, status, up to 2000 bytes of the response | The plugin, on each webhook | Legitimate interest (operations) | None |

Three things to know before you ship:

**`enableAnalytics` is ON by default.** Installing the plugin is enough to start collecting. Turn it off with `enableAnalytics: false` if you do not want it; there is no consent banner on the maintenance page, and adding one would not help — a visitor with no alternative screen cannot give a free consent anyway. Truncation is what makes the collection defensible, not a banner.

**The IP is anonymised by default.** `203.0.113.42` is stored as `203.0.113.0`, `2001:db8:85a3:8d3::1` as `2001:db8:85a3::`. `analyticsIpMode: 'full'` turns that off, and it is a real decision, not a tuning knob: a full IP is personal data that identifies a household, the visitor cannot opt out, and you take on the lawful basis, the information duty and the access/erasure requests that come with it. Choose it for abuse investigation, and shorten `analyticsRetentionDays` when you do.

**Nothing purges itself unless you wire it.** `DELETE /api/maintenance/analytics/purge` runs the sweep on demand. If your Payload config has a `jobs` key, the plugin also registers a `maintenance-retention-purge` task scheduled daily at 03:00 — but Payload only runs scheduled tasks when the host has autorun or a cron calling `/api/payload-jobs/run` configured. Check that yours does; otherwise the endpoint is your only mechanism.

```ts
// Retention tuned for a short maintenance window
maintenancePlugin({
  analyticsIpMode: 'anonymized', // the default
  analyticsRetentionDays: 90,
  subscribersRetentionDays: 365, // once the site is back, the list is spent
})
```

**Scope.** One Payload instance = one installation. The settings live in a single global; these plugins are not compatible with `@payloadcms/plugin-multi-tenant`, and on a multi-tenant install the maintenance toggle takes **every** tenant offline.

## Database and updates

- This plugin **adds collections and a global to your Payload config**; it does not own your schema. Your app does.
- Payload does not let a plugin ship migrations: `payload migrate` reads exactly one directory, the host app's (`payload.db.migrationDir`, resolved against your `cwd`). A migration file inside an npm package is never discovered.
- **In development**, `push` syncs the schema for you — nothing to do after installing.
- **In production**, run `payload migrate:create` then `payload migrate`. Never `push`: it is skipped as soon as `NODE_ENV=production`, and mixing it with migrations triggers Payload's data-loss warning.
- Every release of this plugin states in its **Upgrading** section whether it changes the schema. The only one since 0.6.0 is 0.9.0, and only for configs with a `jobs` key.

## Uninstall

```bash
npx maintenance-uninstall            # delete the plugin's documents, remove the package
npx maintenance-uninstall --dry-run  # count what would be deleted, change nothing
npx maintenance-uninstall --keep-data
npx maintenance-uninstall --slugs my-subscribers,my-history,my-analytics,my-webhook-logs
```

> **Versions 0.9.0 and 0.9.1:** do not run their uninstaller. `--dry-run` deleted the documents and `--slugs` was ignored. Update the package first.

Run it while `maintenancePlugin()` is still in your Payload config: that is where the collections are found. Back up your database first, the deletion cannot be undone. **On SQLite, read "Removing the plugin and its tables" below before you start.**

**Read this before removing the plugin by hand.** Deleting the dependency and the `maintenancePlugin()` call leaves `maintenance-analytics` in your database — IP addresses, user agents and referers — and at the same time removes the interface able to read or erase them. That is what this script exists to prevent.

What it does:

1. Reports every source file referencing the package. It does **not** rewrite them: `maintenancePlugin()` sits inside your `plugins` array with your own options around it, and a regex edit there is how a `payload.config.ts` gets silently corrupted.
2. Deletes the documents of the four collections through the **Payload Local API** (`payload run`). A destructive step only runs when the plugin is actually detected here — a source reference or the dependency in `package.json` — or with `--force-data`.
3. Removes the package and regenerates the import map.

It stops with a non-zero exit code, and **keeps the package installed**, when the purge fails, when none of the collections is in your config, when `--slugs` names a collection that does not exist, or when your SQLite database is still linked to the plugin (see below). An unknown option stops it before anything happens.

`--slugs` **replaces** the default list: name every collection you want emptied. Without it, a default collection that is not in your config (feature disabled, or renamed) is reported and skipped.

The data step can also be run on its own. It deletes nothing without `--confirm`:

```bash
pnpm payload run node_modules/@consilioweb/payload-maintenance/scripts/purge-data.mjs --dry-run
pnpm payload run node_modules/@consilioweb/payload-maintenance/scripts/purge-data.mjs --confirm
```

### Removing the plugin and its tables

Payload links every collection to its document locks (`payload_locked_documents_rels`). On SQLite, removing a plugin while those links exist fails half-way (`no such table`) and leaves your own documents impossible to update or delete. So the removal takes two schema changes:

1. **Unlink.** Keep the plugin, add `lockDocuments: false`, and apply the schema.

   ```ts
   maintenancePlugin({ lockDocuments: false /* …your options */ })
   ```

2. **Run the uninstaller** (`npx maintenance-uninstall`): it purges the documents and removes the package.
3. **Remove** `maintenancePlugin()` and its import from your config, and apply the schema again. Payload drops the tables.

"Apply the schema" means, depending on how your project works:

- with migrations: `payload migrate:create`, then `payload migrate`;
- with schema push (development): restart the dev server, and accept the data-loss question if it asks. On SQLite, the first start after step 1 can stop with `index payload_locked_documents_rels_… already exists`: the change is applied, start it once more.

Back up your database first. Do not drop the tables by hand.

The tables of the plugin, with the default slugs: `maintenance_subscribers`, `maintenance_history`, `maintenance_analytics`, `maintenance_webhook_logs`, `maintenance`, and the lists of the global, `maintenance_messages`, `maintenance_social_links` and `maintenance_webhooks` (your webhook URLs).

If you remove the code but keep the tables (no schema change at all), your application keeps working. To erase the settings left in them, on SQLite or PostgreSQL:

```sql
DELETE FROM maintenance_webhooks;
DELETE FROM maintenance_social_links;
DELETE FROM maintenance_messages;
DELETE FROM maintenance;
```

On MongoDB: `db.globals.deleteOne({ globalType: 'maintenance' })`.

## Requirements

| Requirement | Version |
|-------------|---------|
| Node.js | `>=22.0.0` |
| Payload CMS | `^3.90.0` (security floor — see [Peer Dependencies](#peer-dependencies)) |
| Next.js | `>=15.5.28 <16.0.0 \|\| >=16.4.5 <17.0.0` |
| React / React DOM | `^19.0.0` |
| Database | any Payload-supported adapter (SQLite, PostgreSQL, MongoDB) |

## Support

- Issues and feature requests: [github.com/pOwn3d/payload-maintenance/issues](https://github.com/pOwn3d/payload-maintenance/issues)
- Changelog: [CHANGELOG.md](CHANGELOG.md)
- If this plugin saves you time: [buy me a coffee](https://buymeacoffee.com/pown3d)

Made by [ConsilioWEB](https://consilioweb.fr/services/developpement-web/payload-cms).

## License

[MIT](LICENSE)
