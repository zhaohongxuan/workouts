import { useState, useRef, useEffect } from 'react'
import { LogOut, Footprints, Bike, Mountain, Waves, LayoutGrid, Dumbbell, Filter, House, Route, Medal } from 'lucide-react'
import type { SportFilter, Activity } from '../types'
import { WORKOUT_TYPES } from '../types'
import { useLocale } from '../hooks/useLocale'
import { useGitHubAuthContext } from '../hooks/useGitHubAuthContext'

type Page = 'home' | 'tracks' | 'marathon' | 'share'

interface HeaderProps {
  typeFilters: SportFilter[]
  setTypeFilters: (f: SportFilter[]) => void
  dark: boolean
  toggleTheme: () => void
  activities: Activity[]
  page: Page
  onNavigate: (p: Page) => void
}

function GitHubAuthDropdown() {
  const { locale } = useLocale()
  const { user, loading, showPATInput, setShowPATInput, submitPAT, logout } = useGitHubAuthContext()
  const [open, setOpen] = useState(false)
  const [patValue, setPatValue] = useState('')
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false)
        setShowPATInput(false)
      }
    }
    document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [setShowPATInput])

  const handleSubmit = async () => {
    await submitPAT(patValue)
    setPatValue('')
  }

  if (user) {
    return (
      <div ref={ref} className="relative">
        <button
          onClick={() => setOpen((o) => !o)}
          className="flex items-center gap-2 rounded-full hover:ring-2 hover:ring-[var(--color-accent)]/40 transition-all"
        >
          <img src={user.avatar_url} alt={user.login} className="w-7 h-7 rounded-full" />
        </button>
        {open && (
          <div className="absolute right-0 top-10 w-48 rounded-xl border border-[var(--color-border)] bg-[var(--color-card)] shadow-lg py-1 z-50">
            <div className="px-3 py-2 border-b border-[var(--color-border)]">
              <p className="text-xs font-semibold text-[var(--color-text)]">{user.name ?? user.login}</p>
              <p className="text-xs text-[var(--color-muted)]">@{user.login}</p>
            </div>
            <button
              onClick={() => { logout(); setOpen(false) }}
              className="w-full flex items-center gap-2 px-3 py-2 text-xs text-[var(--color-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-border)] transition-colors"
            >
              <LogOut className="w-3.5 h-3.5" />
              {locale === 'zh' ? '退出登录' : 'Logout'}
            </button>
          </div>
        )}
      </div>
    )
  }

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => { setOpen((o) => !o); setShowPATInput(true) }}
        disabled={loading}
        className="flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-[var(--color-accent)] text-white hover:opacity-90 disabled:opacity-60 transition-opacity"
        title={locale === 'zh' ? '登录 GitHub' : 'Login with GitHub'}
      >
        <svg className="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 24 24">
          <path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.531 1.032 1.531 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z" />
        </svg>
        {loading ? '...' : (locale === 'zh' ? '登录' : 'Login')}
      </button>

      {(open || showPATInput) && !user && (
        <div className="absolute right-0 top-10 w-72 max-w-[calc(100vw-2rem)] rounded-xl border border-[var(--color-border)] bg-[var(--color-card)] shadow-lg p-4 z-50 space-y-3">
          <p className="text-xs font-semibold text-[var(--color-text)]">
            {locale === 'zh' ? 'GitHub Personal Access Token' : 'GitHub Personal Access Token'}
          </p>
          <p className="text-xs text-[var(--color-muted)]">
            {locale === 'zh'
              ? '需要对本 repo 有 Contents 读写权限'
              : 'Needs Contents read/write access on this repo'}
          </p>
          <a href="https://github.com/settings/tokens?type=beta" target="_blank" rel="noopener noreferrer"
            className="text-xs text-[var(--color-accent)] underline inline-block">
            github.com/settings/tokens?type=beta ↗
          </a>
          <input
            type="password"
            value={patValue}
            onChange={(e) => setPatValue(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void handleSubmit()}
            placeholder="github_pat_..."
            className="w-full px-3 py-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] text-xs text-[var(--color-text)] placeholder-[var(--color-muted)] outline-none focus:border-[var(--color-accent)] transition-colors font-mono"
          />
          <div className="flex gap-2">
            <button onClick={() => void handleSubmit()} disabled={!patValue.trim() || loading}
              className="flex-1 py-1.5 rounded-lg bg-[var(--color-accent)] text-white text-xs font-medium hover:opacity-90 disabled:opacity-50 transition-opacity">
              {loading ? (locale === 'zh' ? '验证中...' : 'Verifying...') : (locale === 'zh' ? '确认' : 'Confirm')}
            </button>
            <button onClick={() => { setOpen(false); setShowPATInput(false) }}
              className="px-3 py-1.5 rounded-lg border border-[var(--color-border)] text-xs text-[var(--color-muted)] hover:text-[var(--color-text)] transition-colors">
              {locale === 'zh' ? '取消' : 'Cancel'}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

function SportFilterDropdown({ typeFilters, setTypeFilters, tabs }: {
  typeFilters: SportFilter[]
  setTypeFilters: (f: SportFilter[]) => void
  tabs: { label: string; value: SportFilter; icon: typeof Footprints; color: string }[]
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [])

  const active = (v: SportFilter) => typeFilters.includes(v)
  const allActive = typeFilters.filter(v => v !== 'all').length === 0
  const selectedTabs = tabs.filter(t => t.value !== 'all' && active(t.value))
  const triggerLabel = allActive
    ? tabs.find(t => t.value === 'all')?.label ?? 'All'
    : selectedTabs.map(t => t.label).join(', ')
  // All → ALL icon; single type → that type's icon; multiple → funnel.
  const allTab = tabs.find(t => t.value === 'all')
  const singleTab = !allActive && selectedTabs.length === 1 ? selectedTabs[0] : null
  const TriggerIcon = allActive ? (allTab?.icon ?? Filter) : singleTab ? singleTab.icon : Filter
  const triggerColor = allActive ? 'var(--color-accent)' : singleTab ? singleTab.color : undefined

  const toggle = (v: SportFilter) => {
    if (v === 'all') {
      setTypeFilters(['all'])
      return
    }
    const concrete = typeFilters.filter(x => x !== 'all')
    const next = concrete.includes(v) ? concrete.filter(x => x !== v) : [...concrete, v]
    // Empty selection falls back to "all".
    setTypeFilters(next.length === 0 ? ['all'] : next)
  }

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        className={`w-8 h-8 flex items-center justify-center rounded-lg transition-colors ${
          open ? 'text-[var(--color-accent)]' : 'text-[var(--color-muted)] hover:text-[var(--color-text)]'
        }`}
        title={triggerLabel}
        aria-label={triggerLabel}
      >
        <TriggerIcon
          className="w-4 h-4"
          strokeWidth={2}
          style={{ color: triggerColor }}
        />
      </button>
      {open && (
        <div className="absolute right-0 top-10 w-40 rounded-xl border border-[var(--color-border)] bg-[var(--color-card)] shadow-lg py-1 z-50">
          {tabs.map((tab) => {
            const checked = tab.value === 'all' ? allActive : active(tab.value)
            const Icon = tab.icon
            return (
              <button
                key={tab.value}
                onClick={() => toggle(tab.value)}
                className={`w-full flex items-center justify-between gap-2 px-3 py-2 text-sm transition-colors ${
                  checked ? 'font-medium' : 'text-[var(--color-text)] hover:bg-[var(--color-border)]/40'
                }`}
                style={checked ? { color: tab.color } : undefined}
              >
                <span className="flex items-center gap-2">
                  <Icon className="w-4 h-4 shrink-0" style={{ color: tab.color }} />
                  {tab.label}
                </span>
                {checked && (
                  <svg className="w-3.5 h-3.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                  </svg>
                )}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

export function Header({ typeFilters, setTypeFilters, dark, toggleTheme, activities, page, onNavigate }: HeaderProps) {
  const { locale, setLocale, t } = useLocale()

  const existingTypes = new Set(activities.map((a) => a.type))
  const hasGym = WORKOUT_TYPES.some((wt) => existingTypes.has(wt))

  const allTabs: { label: string; value: SportFilter; icon: typeof Footprints; color: string }[] = [
    { label: t('all'), value: 'all', icon: LayoutGrid, color: 'var(--color-accent)' },
    { label: t('run'), value: 'Run', icon: Footprints, color: '#f97316' },
    { label: t('ride'), value: 'Ride', icon: Bike, color: '#3b82f6' },
    { label: t('hike'), value: 'Hike', icon: Mountain, color: '#22c55e' },
    { label: t('swim'), value: 'Swim', icon: Waves, color: '#06b6d4' },
    { label: t('gym'), value: 'Gym', icon: Dumbbell, color: '#c026d3' },
  ]
  const tabs = allTabs.filter((tab) => {
    if (tab.value === 'all') return true
    if (tab.value === 'Gym') return hasGym
    return existingTypes.has(tab.value)
  })

  const navItems: { label: string; page: Page; Icon: typeof House }[] = [
    { label: t('tracks'), page: 'tracks', Icon: Route },
    { label: 'Memory', page: 'marathon', Icon: Medal },
  ]
  const mobileNavItems = [{ label: t('home'), page: 'home' as Page, Icon: House }, ...navItems]

  return (
    <>
    <header className="sticky top-0 z-50 border-b border-[var(--color-border)] bg-[var(--color-bg)]/70 backdrop-blur-md">
      <div className="max-w-[1400px] mx-auto px-4 sm:px-6 py-3 lg:py-4 flex items-center justify-between">
        {/* Logo — click to go home */}
        <button
          onClick={() => onNavigate('home')}
          className="flex items-center gap-2 shrink-0 cursor-pointer transition-opacity hover:opacity-80"
          aria-label={t('home')}
        >
          <span className="text-lg sm:text-xl font-bold text-[var(--color-text)]">
            WORKOUT<span className="text-[var(--color-run)]">.</span>LOG
          </span>
        </button>

        {/* Spacer to keep right cluster aligned */}
        <div className="flex-1" />

        {/* Right nav */}
        <div className="flex items-center gap-1 sm:gap-4">
          {/* Page nav (desktop; mobile uses the bottom tab bar) */}
          {navItems.map((item) => (
            <span
              key={item.label}
              onClick={() => onNavigate(item.page)}
              className={`hidden lg:inline text-sm cursor-pointer transition-colors ${
                item.page === page
                  ? 'text-[var(--color-accent)] font-medium'
                  : 'text-[var(--color-muted)] hover:text-[var(--color-text)]'
              }`}
            >
              {item.label}
            </span>
          ))}

          {/* Sport filter dropdown */}
          <SportFilterDropdown
            typeFilters={typeFilters}
            setTypeFilters={setTypeFilters}
            tabs={tabs}
          />

          {/* Theme toggle */}
          <button
            onClick={toggleTheme}
            className="w-8 h-8 flex items-center justify-center rounded-lg hover:bg-[var(--color-card)] transition-colors"
          >
            {dark ? (
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 3v1m0 16v1m9-9h-1M4 12H3m15.364 6.364l-.707-.707M6.343 6.343l-.707-.707m12.728 0l-.707.707M6.343 17.657l-.707.707M16 12a4 4 0 11-8 0 4 4 0 018 0z" />
              </svg>
            ) : (
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M20.354 15.354A9 9 0 018.646 3.646 9.003 9.003 0 0012 21a9.003 9.003 0 008.354-5.646z" />
              </svg>
            )}
          </button>

          {/* Locale toggle */}
          <button
            onClick={() => setLocale(locale === 'zh' ? 'en' : 'zh')}
            className="w-8 h-8 flex items-center justify-center rounded-lg hover:bg-[var(--color-card)] transition-colors text-[var(--color-muted)] hover:text-[var(--color-text)] text-xs font-bold"
          >
            {locale === 'zh' ? 'EN' : '中'}
          </button>

          {/* GitHub Auth */}
          <GitHubAuthDropdown />
        </div>
      </div>
    </header>

    {/* Page nav (mobile bottom tab bar) */}
    <nav className="lg:hidden fixed bottom-0 inset-x-0 z-50 border-t border-[var(--color-border)] bg-[var(--color-bg)]/85 backdrop-blur-md pb-[env(safe-area-inset-bottom)]">
      <div className="grid grid-cols-3">
        {mobileNavItems.map(({ label, page: p, Icon }) => (
          <button
            key={p}
            onClick={() => { onNavigate(p); window.scrollTo({ top: 0 }) }}
            className={`flex flex-col items-center justify-center gap-0.5 py-2 text-[11px] transition-colors ${
              p === page ? 'text-[var(--color-accent)] font-medium' : 'text-[var(--color-muted)]'
            }`}
          >
            <Icon className="w-5 h-5" />
            {label}
          </button>
        ))}
      </div>
    </nav>
    </>
  )
}
