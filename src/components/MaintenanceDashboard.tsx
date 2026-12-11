'use client'

import React, { useCallback, useEffect, useState } from 'react'

interface MaintenanceStatus {
  enabled: boolean
  template: string
  messages: Array<{ language: string; title: string; description: string }>
  estimatedEnd?: string | null
  scheduledStart?: string | null
  scheduledEnd?: string | null
}

interface HistoryEvent {
  action: string
  triggeredBy: string
  timestamp: string
  duration?: string
}

interface Stats {
  subscribersCount: number
  recentHistory: HistoryEvent[]
}

interface PresetInfo {
  id: string
  name: { fr: string; en: string }
  description: { fr: string; en: string }
  preview: string
  template: string
}

// ─── i18n ───
const dashboardTranslations: Record<string, Record<string, string>> = {
  fr: {
    title: 'Mode Maintenance',
    subtitle: 'Gerez le mode maintenance de votre site',
    hidePresets: 'Masquer presets',
    showPresets: 'Templates presets',
    hidePreview: 'Masquer preview',
    showPreview: 'Preview',
    disable: 'Desactiver',
    enable: 'Activer',
    presetsTitle: 'Templates pre-configures — Cliquez pour appliquer',
    confirmPreset: 'Appliquer le préréglage « {name} » ? Le modèle, les couleurs et la police de la page seront remplacés. Vos messages sont conservés.',
    apply: 'Appliquer',
    cancel: 'Annuler',
    presetFailed: 'Le préréglage n’a pas été appliqué',
    status: 'Statut',
    maintenanceActive: 'Maintenance ACTIVE',
    siteOnline: 'Site en ligne',
    template: 'Template',
    subscribers: 'Abonnes',
    scheduling: 'Planification',
    schedStart: 'Debut',
    schedEnd: 'Fin',
    messages: 'Messages',
    history: 'Historique',
    by: 'par',
    advancedConfig: 'Pour les parametres avances,',
    editGlobal: 'editez la configuration globale',
    loading: 'Chargement...',
    statusUnavailable: 'Statut de maintenance indisponible — la configuration n\'a pas pu etre lue.',
    retry: 'Reessayer',
    toggleFailed: 'Echec du basculement — etat inchange',
    activated: 'Active',
    deactivated: 'Desactive',
    scheduledStart: 'Debut planifie',
    scheduledEnd: 'Fin planifiee',
    configUpdated: 'Config modifiee',
  },
  en: {
    title: 'Maintenance Mode',
    subtitle: 'Manage your site maintenance mode',
    hidePresets: 'Hide presets',
    showPresets: 'Template presets',
    hidePreview: 'Hide preview',
    showPreview: 'Preview',
    disable: 'Disable',
    enable: 'Enable',
    presetsTitle: 'Pre-configured templates — Click to apply',
    confirmPreset: 'Apply the “{name}” preset? The template, colours and font of the page are replaced. Your messages are kept.',
    apply: 'Apply',
    cancel: 'Cancel',
    presetFailed: 'The preset was not applied',
    status: 'Status',
    maintenanceActive: 'Maintenance ACTIVE',
    siteOnline: 'Site online',
    template: 'Template',
    subscribers: 'Subscribers',
    scheduling: 'Scheduling',
    schedStart: 'Start',
    schedEnd: 'End',
    messages: 'Messages',
    history: 'History',
    by: 'by',
    advancedConfig: 'For advanced settings,',
    editGlobal: 'edit the global configuration',
    loading: 'Loading...',
    statusUnavailable: 'Maintenance status unavailable — the configuration could not be read.',
    retry: 'Retry',
    toggleFailed: 'Toggle failed — state unchanged',
    activated: 'Activated',
    deactivated: 'Deactivated',
    scheduledStart: 'Scheduled start',
    scheduledEnd: 'Scheduled end',
    configUpdated: 'Config updated',
  },
}

/**
 * Same hydration trap as MaintenanceNavLink, and worse here: the server falls
 * back to 'fr' while the client reads the browser language, so an English user
 * gets the mismatch instead. Detect after hydration, never during render.
 */
function useDashboardLang(): string {
  const [lang, setLang] = useState('fr')

  useEffect(() => {
    if (typeof navigator === 'undefined') return
    const detected = navigator.language.split('-')[0]
    // hasOwnProperty rather than `in`: 'constructor' is `in` every object.
    if (Object.prototype.hasOwnProperty.call(dashboardTranslations, detected)) {
      setLang(detected)
    }
  }, [])

  return lang
}

function dt(lang: string, key: string): string {
  return dashboardTranslations[lang]?.[key] || dashboardTranslations.en?.[key] || key
}

/** Default API base path — updated dynamically from /api/maintenance/config */
const DEFAULT_BASE_PATH = '/api/maintenance'

export const MaintenanceDashboard: React.FC = () => {
  const [status, setStatus] = useState<MaintenanceStatus | null>(null)
  /** Why the last /status call failed — `null` while it succeeds. Kept apart
   *  from `status` so the view can tell "not loaded yet" from "unavailable". */
  const [statusError, setStatusError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [stats, setStats] = useState<Stats | null>(null)
  const [presets, setPresets] = useState<PresetInfo[]>([])
  const [loading, setLoading] = useState(false)
  const [applyingPreset, setApplyingPreset] = useState<string | null>(null)
  const [showPreview, setShowPreview] = useState(false)
  const [showPresets, setShowPresets] = useState(false)
  const [presetSuccess, setPresetSuccess] = useState<string | null>(null)
  /** Preset clicked and waiting for the confirmation. */
  const [pendingPreset, setPendingPreset] = useState<PresetInfo | null>(null)
  const [presetError, setPresetError] = useState<string | null>(null)
  const [basePath, setBasePath] = useState(DEFAULT_BASE_PATH)
  const [globalSlug, setGlobalSlug] = useState('maintenance')
  const lang = useDashboardLang()

  // Fetch plugin config once to get the actual basePath
  useEffect(() => {
    fetch(`${DEFAULT_BASE_PATH}/config`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.basePath) setBasePath(`/api${data.basePath}`)
        if (data?.globalSlug) setGlobalSlug(data.globalSlug)
      })
      .catch((err) => console.warn('[maintenance] Failed to fetch config', err))
  }, [])

  const fetchAll = useCallback(async () => {
    try {
      const [statusResult, statsResult, presetsResult] = await Promise.allSettled([
        fetch(`${basePath}/status`),
        fetch(`${basePath}/stats`),
        fetch(`${basePath}/presets`),
      ])
      if (statusResult.status === 'fulfilled' && statusResult.value.ok) {
        setStatus(await statusResult.value.json())
        setStatusError(null)
      } else {
        // /status now answers 503 when the global cannot be read. Leaving
        // `status` null on that branch froze this view on "Loading..." forever,
        // with no message and no button — exactly during the incident.
        const reason =
          statusResult.status === 'fulfilled'
            ? `HTTP ${statusResult.value.status}`
            : 'network error'
        console.warn(`[maintenance] Status unavailable (${reason})`)
        setStatusError(reason)
      }
      if (statsResult.status === 'fulfilled' && statsResult.value.ok) {
        setStats(await statsResult.value.json())
      }
      if (presetsResult.status === 'fulfilled' && presetsResult.value.ok) {
        const data = await presetsResult.value.json()
        setPresets(data.presets || [])
      }
    } catch (err) { console.warn('[maintenance] Failed to fetch dashboard data', err) }
  }, [basePath])

  useEffect(() => { fetchAll() }, [fetchAll])

  const toggle = useCallback(async () => {
    setLoading(true)
    setActionError(null)
    try {
      const res = await fetch(`${basePath}/toggle`, { method: 'POST' })
      // A 401 (caller is not a maintenance admin) or the handler's 500 still
      // carries a JSON body, whose `enabled` is undefined: deriving the switch
      // from it flipped the UI to a green "site online" while nothing had
      // changed server-side. Never take state from a failed write.
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = await res.json()
      if (typeof data?.enabled !== 'boolean') throw new Error('malformed toggle response')
      setStatus((prev) => (prev ? { ...prev, enabled: data.enabled } : prev))
      setTimeout(fetchAll, 500)
    } catch (err) {
      console.warn('[maintenance] Toggle failed', err)
      setActionError(err instanceof Error ? err.message : String(err))
    } finally { setLoading(false) }
  }, [basePath, fetchAll])

  const applyPreset = useCallback(async (presetId: string) => {
    setPendingPreset(null)
    setPresetError(null)
    setApplyingPreset(presetId)
    try {
      const res = await fetch(`${basePath}/presets/apply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ presetId }),
      })
      if (res.ok) {
        setPresetSuccess(presetId)
        setTimeout(() => setPresetSuccess(null), 3000)
        fetchAll()
      } else {
        setPresetError(`HTTP ${res.status}`)
      }
    } catch (err) {
      console.warn('[maintenance] Preset apply failed', err)
      setPresetError(err instanceof Error ? err.message : String(err))
    } finally { setApplyingPreset(null) }
  }, [basePath, fetchAll])

  if (!status) {
    if (!statusError) return <p>{dt(lang, 'loading')}</p>
    // Degraded view: say what happened and offer a retry, rather than a spinner
    // that never resolves.
    return (
      <div className="maintenance-dashboard" style={{ padding: 'var(--gutter-h, 2rem)' }}>
        <h1 style={{ fontSize: '1.25rem', fontWeight: 700, margin: '0 0 0.75rem' }}>
          {dt(lang, 'title')}
        </h1>
        <p style={{ color: '#ef4444', margin: '0 0 0.25rem' }}>{dt(lang, 'statusUnavailable')}</p>
        <p style={{ opacity: 0.7, fontSize: '0.8rem', margin: '0 0 1rem' }}>{statusError}</p>
        <button
          onClick={() => { setStatusError(null); fetchAll() }}
          style={{
            padding: '0.5rem 1rem',
            borderRadius: '0.375rem',
            border: '1px solid var(--theme-elevation-150, rgba(128,128,128,0.2))',
            background: 'transparent',
            cursor: 'pointer',
            fontSize: '0.8rem',
            fontWeight: 500,
            color: 'var(--theme-text, inherit)',
          }}
        >
          {dt(lang, 'retry')}
        </button>
      </div>
    )
  }

  const actionLabels: Record<string, string> = {
    'activated': dt(lang, 'activated'),
    'deactivated': dt(lang, 'deactivated'),
    'scheduled-start': dt(lang, 'scheduledStart'),
    'scheduled-end': dt(lang, 'scheduledEnd'),
    'config-updated': dt(lang, 'configUpdated'),
  }

  return (
    <div className="maintenance-dashboard" style={{ width: '100%', maxWidth: '100%', boxSizing: 'border-box' as const }}>
      <style>{`
        .template-default__wrap { max-width: 100% !important; width: 100% !important; }
        .maintenance-dashboard { padding: var(--gutter-h, 2rem); }
        .maint-switch { position: relative; width: 44px; height: 24px; border-radius: 12px; border: none; cursor: pointer; transition: background 0.25s ease; flex-shrink: 0; }
        .maint-switch::after { content: ''; position: absolute; top: 2px; left: 2px; width: 20px; height: 20px; border-radius: 50%; background: #fff; box-shadow: 0 1px 3px rgba(0,0,0,0.2); transition: transform 0.25s ease; }
        .maint-switch[data-on="true"] { background: #ef4444; }
        .maint-switch[data-on="false"] { background: #22c55e; }
        .maint-switch[data-on="true"]::after { transform: translateX(20px); }
        .maint-switch:disabled { opacity: 0.5; cursor: wait; }
        .maint-header-btn { padding: 0.5rem 1rem; border-radius: 0.375rem; border: 1px solid var(--theme-elevation-150, rgba(128,128,128,0.2)); background: transparent; cursor: pointer; font-size: 0.8rem; font-weight: 500; color: var(--theme-text, inherit); transition: background 0.15s; }
        .maint-header-btn:hover { background: var(--theme-elevation-50, rgba(128,128,128,0.06)); }
        .maint-header-btn[data-active="true"] { background: var(--theme-elevation-100, rgba(128,128,128,0.1)); border-color: var(--theme-elevation-250, rgba(128,128,128,0.3)); }
      `}</style>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '1.5rem', flexWrap: 'wrap', gap: '0.75rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
          <h1 style={{ fontSize: '1.25rem', fontWeight: 700, margin: 0 }}>{dt(lang, 'title')}</h1>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <button className="maint-switch" data-on={String(status.enabled)} onClick={toggle} disabled={loading} title={status.enabled ? dt(lang, 'disable') : dt(lang, 'enable')} />
            <span style={{ fontSize: '0.8rem', fontWeight: 500, color: status.enabled ? '#ef4444' : '#16a34a' }}>
              {status.enabled ? dt(lang, 'maintenanceActive') : dt(lang, 'siteOnline')}
            </span>
            {actionError && (
              <span style={{ fontSize: '0.75rem', color: '#ef4444' }} title={actionError}>
                {dt(lang, 'toggleFailed')}
              </span>
            )}
          </div>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
          <button className="maint-header-btn" data-active={String(showPresets)} onClick={() => { setShowPresets(!showPresets); setShowPreview(false) }}>
            {showPresets ? dt(lang, 'hidePresets') : dt(lang, 'showPresets')}
          </button>
          <button className="maint-header-btn" data-active={String(showPreview)} onClick={() => { setShowPreview(!showPreview); setShowPresets(false) }}>
            {showPreview ? dt(lang, 'hidePreview') : dt(lang, 'showPreview')}
          </button>
        </div>
      </div>

      {/* Presets gallery */}
      {showPresets && (
        <div style={{ marginBottom: '2rem' }}>
          <h2 style={{ fontSize: '1.1rem', fontWeight: 600, marginBottom: '1rem' }}>
            {dt(lang, 'presetsTitle')}
          </h2>
          {pendingPreset && (
            <div
              role="alertdialog"
              aria-labelledby="maint-confirm-text"
              style={{ position: 'sticky', top: 'calc(var(--app-header-height, 0px) + 0.5rem)', zIndex: 5, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.75rem', padding: '0.75rem 1rem', marginBottom: '1rem', borderRadius: '0.5rem', border: '1px solid #d97706', background: 'var(--theme-elevation-50, #fffbeb)' }}
            >
              <p id="maint-confirm-text" style={{ margin: 0, flex: '1 1 16rem', fontSize: '0.85rem', lineHeight: 1.5 }}>
                {dt(lang, 'confirmPreset').replace('{name}', pendingPreset.name[lang as 'fr' | 'en'] || pendingPreset.name.en)}
              </p>
              <div style={{ display: 'flex', gap: '0.5rem' }}>
                <button type="button" className="maint-header-btn" onClick={() => applyPreset(pendingPreset.id)}>{dt(lang, 'apply')}</button>
                <button type="button" className="maint-header-btn" autoFocus onClick={() => setPendingPreset(null)}>{dt(lang, 'cancel')}</button>
              </div>
            </div>
          )}
          {presetError && (
            <p role="alert" title={presetError} style={{ color: '#ef4444', fontSize: '0.85rem', margin: '0 0 1rem' }}>
              {dt(lang, 'presetFailed')} ({presetError})
            </p>
          )}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: '1rem' }}>
            {presets.map((preset) => (
              <button
                key={preset.id}
                onClick={() => { setPresetError(null); setPendingPreset(preset) }}
                disabled={applyingPreset === preset.id}
                style={{
                  padding: 0, borderRadius: '0.75rem', overflow: 'hidden',
                  border: presetSuccess === preset.id ? '2px solid #22c55e' : '1px solid rgba(128,128,128,0.2)',
                  background: 'transparent', cursor: applyingPreset ? 'wait' : 'pointer',
                  textAlign: 'left', transition: 'all 0.2s',
                  transform: presetSuccess === preset.id ? 'scale(1.02)' : 'scale(1)',
                }}
              >
                {/* Preview gradient */}
                <div style={{
                  height: '100px', background: preset.preview,
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  position: 'relative',
                }}>
                  <span style={{ color: '#fff', fontSize: '0.75rem', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.1em', opacity: 0.8 }}>
                    {preset.template}
                  </span>
                  {presetSuccess === preset.id && (
                    <div style={{
                      position: 'absolute', inset: 0, background: 'rgba(34,197,94,0.3)',
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                    }}>
                      <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="3"><path d="M20 6L9 17l-5-5" /></svg>
                    </div>
                  )}
                  {applyingPreset === preset.id && (
                    <div style={{
                      position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.4)',
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                    }}>
                      <div style={{ width: 24, height: 24, border: '3px solid #fff', borderTopColor: 'transparent', borderRadius: '50%', animation: 'spin 1s linear infinite' }} />
                    </div>
                  )}
                </div>
                {/* Info */}
                <div style={{ padding: '0.75rem 1rem' }}>
                  <h3 style={{ fontSize: '0.95rem', fontWeight: 600, margin: '0 0 0.25rem' }}>{(preset.name as Record<string, string>)[lang] || preset.name.en}</h3>
                  <p style={{ fontSize: '0.8rem', opacity: 0.6, margin: 0, lineHeight: 1.4 }}>{(preset.description as Record<string, string>)[lang] || preset.description.en}</p>
                </div>
              </button>
            ))}
          </div>
          <style>{`@keyframes spin { to { transform: rotate(360deg) } }`}</style>
        </div>
      )}

      {/* Stats cards */}
      <div style={{ display: 'grid', gridTemplateColumns: `repeat(${(status.scheduledStart || status.scheduledEnd) ? 3 : 2}, 1fr)`, gap: '1rem', marginBottom: '1.5rem' }}>
        <div style={{ padding: '1rem 1.25rem', borderRadius: '0.5rem', background: 'var(--theme-elevation-50, rgba(128,128,128,0.04))', border: '1px solid var(--theme-elevation-150, rgba(128,128,128,0.15))' }}>
          <span style={{ fontSize: '0.7rem', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.05em', opacity: 0.5, display: 'block', marginBottom: '0.25rem' }}>{dt(lang, 'template')}</span>
          <span style={{ fontSize: '1rem', fontWeight: 600, textTransform: 'capitalize' }}>{status.template}</span>
        </div>
        <div style={{ padding: '1rem 1.25rem', borderRadius: '0.5rem', background: 'var(--theme-elevation-50, rgba(128,128,128,0.04))', border: '1px solid var(--theme-elevation-150, rgba(128,128,128,0.15))' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.25rem' }}>
            <span style={{ fontSize: '0.7rem', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.05em', opacity: 0.5 }}>{dt(lang, 'subscribers')}</span>
            {stats && stats.subscribersCount > 0 && <a href={`${basePath}/subscribers/export`} style={{ fontSize: '0.65rem', opacity: 0.6, textDecoration: 'underline' }}>CSV</a>}
          </div>
          <span style={{ fontSize: '1rem', fontWeight: 600 }}>{stats?.subscribersCount ?? 0}</span>
        </div>
        {(status.scheduledStart || status.scheduledEnd) && (
          <div style={{ padding: '1rem 1.25rem', borderRadius: '0.5rem', background: 'rgba(251,191,36,0.06)', border: '1px solid rgba(251,191,36,0.15)' }}>
            <span style={{ fontSize: '0.7rem', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.05em', opacity: 0.5, display: 'block', marginBottom: '0.25rem' }}>{dt(lang, 'scheduling')}</span>
            {status.scheduledStart && <div style={{ fontSize: '0.8rem' }}>{dt(lang, 'schedStart')}: {new Date(status.scheduledStart).toLocaleString(lang === 'fr' ? 'fr-FR' : 'en-US')}</div>}
            {status.scheduledEnd && <div style={{ fontSize: '0.8rem' }}>{dt(lang, 'schedEnd')}: {new Date(status.scheduledEnd).toLocaleString(lang === 'fr' ? 'fr-FR' : 'en-US')}</div>}
          </div>
        )}
      </div>

      {/* Preview */}
      {showPreview && (
        <div style={{ marginBottom: '1.5rem' }}>
          <h2 style={{ fontSize: '1rem', fontWeight: 600, marginBottom: '0.75rem' }}>{dt(lang, 'showPreview')}</h2>
          <div style={{ borderRadius: '0.75rem', overflow: 'hidden', border: '1px solid rgba(128,128,128,0.2)', height: '500px' }}>
            <iframe src={`${basePath}/page?preview=true`} style={{ width: '100%', height: '100%', border: 'none' }} title="Preview" />
          </div>
        </div>
      )}

      {/* Messages */}
      {status.messages?.length > 0 && (
        <div style={{ marginBottom: '1.5rem' }}>
          <h2 style={{ fontSize: '1.1rem', fontWeight: 600, marginBottom: '1rem' }}>{dt(lang, 'messages')} ({status.messages.length})</h2>
          <div style={{ display: 'grid', gap: '1rem', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))' }}>
            {status.messages.map((msg, i) => (
              <div key={i} style={{ padding: '1rem', borderRadius: '0.5rem', border: '1px solid rgba(128,128,128,0.2)', background: 'rgba(128,128,128,0.05)' }}>
                <strong style={{ textTransform: 'uppercase', fontSize: '0.8rem', opacity: 0.6 }}>{msg.language}</strong>
                <h3 style={{ fontSize: '1rem', fontWeight: 600, margin: '0.5rem 0 0.25rem' }}>{msg.title}</h3>
                <p style={{ fontSize: '0.85rem', opacity: 0.7, margin: 0, lineHeight: 1.5 }}>{msg.description}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* History */}
      {stats?.recentHistory && stats.recentHistory.length > 0 && (
        <div style={{ marginBottom: '1.5rem' }}>
          <h2 style={{ fontSize: '1.1rem', fontWeight: 600, marginBottom: '1rem' }}>{dt(lang, 'history')}</h2>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
            {stats.recentHistory.map((event, i) => (
              <div key={i} style={{ display: 'flex', alignItems: 'center', gap: '1rem', padding: '0.75rem 1rem', borderRadius: '0.5rem', background: 'rgba(128,128,128,0.05)', border: '1px solid rgba(128,128,128,0.1)', fontSize: '0.85rem' }}>
                <div style={{ width: 8, height: 8, borderRadius: '50%', flexShrink: 0, background: event.action === 'activated' ? '#ef4444' : event.action === 'deactivated' ? '#22c55e' : '#fbbf24' }} />
                <span style={{ fontWeight: 600 }}>{actionLabels[event.action] || event.action}</span>
                <span style={{ opacity: 0.6 }}>{dt(lang, 'by')} {event.triggeredBy}</span>
                {event.duration && <span style={{ opacity: 0.5 }}>({event.duration})</span>}
                <span style={{ marginLeft: 'auto', opacity: 0.5, fontSize: '0.8rem' }}>{new Date(event.timestamp).toLocaleString(lang === 'fr' ? 'fr-FR' : 'en-US')}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Config link */}
      <div style={{ padding: '1rem', borderRadius: '0.5rem', background: 'rgba(59,130,246,0.08)', border: '1px solid rgba(59,130,246,0.2)' }}>
        <p style={{ margin: 0, fontSize: '0.9rem' }}>
          {dt(lang, 'advancedConfig')}{' '}
          <a href={`/admin/globals/${globalSlug}`} style={{ color: '#3b82f6', fontWeight: 600 }}>{dt(lang, 'editGlobal')}</a>.
        </p>
      </div>
    </div>
  )
}
