import { useEffect, useMemo, useRef, useState } from 'react'
import { toPng } from 'html-to-image'
import type { Activity, SportFilter } from '../types'
import { WORKOUT_TYPES } from '../types'
import { getAvailableYears, formatDistance, parseMovingTime, formatPace } from '../hooks/useActivities'
import { useLocale } from '../hooks/useLocale'
import { BrandingBar } from './BrandingBar'

const MAX_VISIBLE_YEARS = 10
const MOBILE_VISIBLE_YEARS = 4
const mobileQuery = '(max-width: 639px)'

function useMaxVisibleYears() {
  const [max, setMax] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia(mobileQuery).matches ? MOBILE_VISIBLE_YEARS : MAX_VISIBLE_YEARS)
  useEffect(() => {
    const mq = window.matchMedia(mobileQuery)
    const onChange = () => setMax(mq.matches ? MOBILE_VISIBLE_YEARS : MAX_VISIBLE_YEARS)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])
  return max
}

interface HeatmapProps {
  activities: Activity[]
  year: number
  filter: SportFilter
  onSelectActivity?: (a: Activity | null) => void
}

// Map any activity type to the 5 display categories
function toDisplayType(type: string): 'Run' | 'Ride' | 'Hike' | 'Swim' | 'Training' {
  if (type === 'Run') return 'Run'
  if (type === 'Ride') return 'Ride'
  if (type === 'Hike') return 'Hike'
  if (type === 'Swim') return 'Swim'
  return 'Training'
}

const TYPE_PALETTES: Record<string, string[]> = {
  Run:      ['#fed7aa', '#fb923c', '#f97316', '#ea580c'],
  Ride:     ['#bfdbfe', '#60a5fa', '#3b82f6', '#2563eb'],
  Hike:     ['#bbf7d0', '#4ade80', '#22c55e', '#16a34a'],
  Swim:     ['#cffafe', '#22d3ee', '#06b6d4', '#0891b2'],
  Training: ['#fce7f3', '#f9a8d4', '#ec4899', '#db2777'],
}

// Color for single-filter modes (intensity by global max)
function getColor(distance: number, max: number, filter: SportFilter): string {
  if (distance === 0) return 'var(--color-border)'
  const level = Math.ceil(Math.min(distance / max, 1) * 4)
  const colors: Record<string, string[]> = {
    all:  ['#e9d5ff', '#c084fc', '#a855f7', '#7c3aed'],
    Run:  TYPE_PALETTES.Run,
    Ride: TYPE_PALETTES.Ride,
    Hike: TYPE_PALETTES.Hike,
    Swim: TYPE_PALETTES.Swim,
    Gym:  ['#f5d0fe', '#d946ef', '#c026d3', '#a21caf'],
  }
  const palette = colors[filter] ?? colors.all
  return palette[level - 1] ?? palette[0]
}

// Color for "all" mode: ratio is per-type (dayDist / typeMax)
function getColorAll(typeRatio: number, displayType: string): string {
  if (typeRatio === 0) return 'var(--color-border)'
  const level = Math.ceil(Math.min(typeRatio, 1) * 4)
  const palette = TYPE_PALETTES[displayType] ?? TYPE_PALETTES.Training
  return palette[level - 1] ?? palette[0]
}

function typeIcon(type: string): string {
  const icons: Record<string, string> = {
    Run: '🏃',
    Ride: '🚴',
    Hike: '🥾',
    Swim: '🏊',
  }
  return icons[type] ?? '📌'
}

function typeLabel(type: string, locale: string): string {
  const map: Record<string, { zh: string; en: string }> = {
    Run:      { zh: '跑步', en: 'Run' },
    Ride:     { zh: '骑行', en: 'Ride' },
    Hike:     { zh: '徒步', en: 'Hike' },
    Swim:     { zh: '游泳', en: 'Swim' },
    Training: { zh: '训练', en: 'Training' },
    WeightTraining: { zh: '力量训练', en: 'Weight Training' },
    Workout:        { zh: '综合训练', en: 'Workout' },
    StairStepper:   { zh: '楼梯机',   en: 'Stair Stepper' },
    WaterSport:     { zh: '水上运动', en: 'Water Sport' },
  }
  return map[type]?.[locale as 'zh' | 'en'] ?? type
}

// Dominant display type for a day (by distance; Training is fallback)
function dominantDisplayType(acts: Activity[]): 'Run' | 'Ride' | 'Hike' | 'Swim' | 'Training' {
  if (acts.length === 0) return 'Training'
  const sorted = [...acts].sort((a, b) => b.distance - a.distance)
  return toDisplayType(sorted[0].type)
}

export function ContributionHeatmap({ activities, year: defaultYear, filter, onSelectActivity }: HeatmapProps) {
  const { t, locale } = useLocale()
  const allYears = getAvailableYears(activities)
  const maxVisibleYears = useMaxVisibleYears()
  const [selectedYear, setSelectedYear] = useState<number | 'all'>(defaultYear)
  // yearWindowEnd: index into allYears of the last visible year (0-based, most-recent-first)
  const [yearWindowEnd, setYearWindowEnd] = useState(Math.min(maxVisibleYears - 1, allYears.length - 1))
  useEffect(() => {
    setYearWindowEnd(Math.min(maxVisibleYears - 1, allYears.length - 1))
  }, [maxVisibleYears, allYears.length])
  const captureRef = useRef<HTMLDivElement>(null)
  // Day selector popup for days with multiple activities.
  // Position is viewport-fixed (from getBoundingClientRect) so it can overflow the card.
  const [daySelector, setDaySelector] = useState<{ date: string; activities: Activity[]; x: number; y: number; openBy: 'hover' | 'click' } | null>(null)
  const closeTimer = useRef<number | null>(null)
  const [exporting, setExporting] = useState(false)
  // Export preview: generated PNG shown before the user downloads it.
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [previewName, setPreviewName] = useState('')
  const [copyState, setCopyState] = useState<'idle' | 'done' | 'failed'>('idle')

  const isGym = filter === 'Gym'
  const isAll = filter === 'all'

  const cancelClose = () => {
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current)
      closeTimer.current = null
    }
  }
  const scheduleClose = () => {
    cancelClose()
    closeTimer.current = window.setTimeout(() => setDaySelector(null), 160)
  }
  const openSelector = (el: HTMLElement, date: string, acts: Activity[], openBy: 'hover' | 'click') => {
    cancelClose()
    const rect = el.getBoundingClientRect()
    setDaySelector({ date, activities: acts, x: rect.left + rect.width / 2, y: rect.top, openBy })
  }
  const selectFromSelector = (a: Activity) => {
    onSelectActivity?.(a)
    setDaySelector(null)
  }

  // Close the popup on Escape.
  useEffect(() => {
    if (!daySelector) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setDaySelector(null) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [daySelector])

  function buildYearGrid(yr: number, acts: Activity[]) {
    const yearActivities = acts.filter((a) => new Date(a.start_date_local).getFullYear() === yr)

    const totalDist = yearActivities.reduce((s, a) => s + a.distance, 0)
    const totalTime = yearActivities.reduce((s, a) => s + parseMovingTime(a.moving_time), 0)
    const runs = yearActivities.filter((a) => a.type === 'Run')
    const avgPace = runs.length > 0 ? runs.reduce((s, a) => s + a.average_speed, 0) / runs.length : 0

    // Per-type stats
    const typeStats: Record<string, { distance: number; count: number }> = {}
    for (const a of yearActivities) {
      if (!typeStats[a.type]) typeStats[a.type] = { distance: 0, count: 0 }
      typeStats[a.type].distance += a.distance
      typeStats[a.type].count += 1
    }

    // Per-day totals
    const dayMap = new Map<string, number>()
    const dayTimeMap = new Map<string, number>() // date → total seconds (for Training)
    const dayActivitiesMap = new Map<string, Activity[]>()
    for (const a of yearActivities) {
      const day = a.start_date_local.slice(0, 10)
      dayMap.set(day, (dayMap.get(day) || 0) + (isGym ? 1 : (a.distance > 0 ? a.distance : 1)))
      dayTimeMap.set(day, (dayTimeMap.get(day) || 0) + parseMovingTime(a.moving_time))
      const arr = dayActivitiesMap.get(day) || []
      arr.push(a)
      dayActivitiesMap.set(day, arr)
    }

    // Per-type max (for "all" mode per-type intensity)
    // Training uses time (seconds), others use distance
    const typeMaxMap: Record<string, number> = { Run: 1, Ride: 1, Hike: 1, Swim: 1, Training: 1 }
    if (isAll) {
      dayActivitiesMap.forEach((dayActs, day) => {
        const domType = dominantDisplayType(dayActs)
        const value = domType === 'Training'
          ? (dayTimeMap.get(day) || 0)
          : dayActs.reduce((s, a) => s + (a.distance > 0 ? a.distance : 0), 0)
        if (value > typeMaxMap[domType]) typeMaxMap[domType] = value
      })
    }

    const maxVal = Math.max(...dayMap.values(), 1)

    const startDate = new Date(yr, 0, 1)
    const startDay = startDate.getDay()
    const grid: { date: string; distance: number; timeSecs: number; activities: Activity[]; domType: string; typeRatio: number }[][] = []
    const monthPositions: { label: string; weekIdx: number }[] = []
    let currentMonth = -1
    const totalDays = Math.round((new Date(yr, 11, 31).getTime() - startDate.getTime()) / 86400000) + 1

    for (let d = 0; d < totalDays; d++) {
      const date = new Date(yr, 0, 1 + d)
      const weekIdx = Math.floor((d + startDay) / 7)
      while (grid.length <= weekIdx) grid.push([])
      const key = `${yr}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
      const dayActs = dayActivitiesMap.get(key) || []
      const dist = dayMap.get(key) || 0
      const domType = dominantDisplayType(dayActs)
      const typeValue = domType === 'Training'
        ? (dayTimeMap.get(key) || 0)
        : dayActs.reduce((s, a) => s + (a.distance > 0 ? a.distance : 0), 0)
      const typeRatio = typeValue / (typeMaxMap[domType] ?? 1)
      grid[weekIdx].push({ date: key, distance: dist, timeSecs: dayTimeMap.get(key) || 0, activities: dayActs, domType, typeRatio })
      if (date.getMonth() !== currentMonth) {
        currentMonth = date.getMonth()
        monthPositions.push({ label: `${currentMonth + 1}`, weekIdx })
      }
    }

    return { grid, max: maxVal, monthPositions, stats: { count: yearActivities.length, distance: totalDist, time: totalTime, pace: avgPace, typeStats } }
  }

  const yearData = useMemo(() => {
    if (selectedYear === 'all') {
      return allYears.map(yr => ({ year: yr, ...buildYearGrid(yr, activities) }))
    }
    return [{ year: selectedYear, ...buildYearGrid(selectedYear, activities) }]
  }, [activities, selectedYear, filter])

  const dayLabels = locale === 'zh' ? ['', '一', '', '三', '', '五', ''] : ['', 'M', '', 'W', '', 'F', '']

  // Which display types are present this year
  const presentDisplayTypes = useMemo(() => {
    if (!isAll) return []
    const yearToCheck = selectedYear === 'all' ? null : selectedYear
    const types = new Set(
      activities
        .filter(a => yearToCheck === null || new Date(a.start_date_local).getFullYear() === yearToCheck)
        .map(a => toDisplayType(a.type))
    )
    return (['Run', 'Ride', 'Hike', 'Swim', 'Training'] as const).filter(t => types.has(t))
  }, [activities, selectedYear, isAll])

  // Gym: monthly session breakdown
  const gymMonthlyData = useMemo(() => {
    if (!isGym || selectedYear === 'all') return []
    return Array.from({ length: 12 }, (_, m) => {
      const monthActs = activities.filter(a => {
        const d = new Date(a.start_date_local)
        return d.getFullYear() === selectedYear && d.getMonth() === m
      })
      const byType = Object.fromEntries(
        WORKOUT_TYPES.map(t => [t, monthActs.filter(a => a.type === t).length])
      )
      return { month: m, total: monthActs.length, byType }
    })
  }, [activities, selectedYear, isGym])

  const gymTypeColors: Record<string, string> = {
    WeightTraining: '#f97316',
    Workout:        '#c026d3',
    StairStepper:   '#3b82f6',
    WaterSport:     '#06b6d4',
  }

  const heatmapTitle = filter === 'Run'  ? (locale === 'zh' ? '跑步热力图' : 'Run Heatmap')
    : filter === 'Ride' ? (locale === 'zh' ? '骑行热力图' : 'Ride Heatmap')
    : filter === 'Hike' ? (locale === 'zh' ? '徒步热力图' : 'Hike Heatmap')
    : filter === 'Swim' ? (locale === 'zh' ? '游泳热力图' : 'Swim Heatmap')
    : filter === 'Gym'  ? (locale === 'zh' ? '健身热力图' : 'Gym Heatmap')
    : t('heatmapTitle')

  const handleSelectYear = (yr: number | 'all') => {
    setSelectedYear(yr)
  }

  // Visible year window
  const yearWindowStart = Math.max(0, yearWindowEnd - maxVisibleYears + 1)
  const visibleYears = allYears.slice(yearWindowStart, yearWindowEnd + 1)
  const canScrollLeft = yearWindowStart > 0
  const canScrollRight = yearWindowEnd < allYears.length - 1

  const shiftWindow = (dir: -1 | 1) => {
    setYearWindowEnd(prev => Math.min(Math.max(prev + dir, maxVisibleYears - 1), allYears.length - 1))
  }

  const handleExport = async () => {
    if (!captureRef.current || exporting) return
    setExporting(true)
    try {
      const el = captureRef.current

      // Freeze animations
      el.classList.add('exporting')
      const prevOverflow = el.style.overflow
      el.style.overflow = 'visible'

      // Wait a frame for styles to settle
      await new Promise(resolve => requestAnimationFrame(resolve))

      const computedBg = getComputedStyle(el).backgroundColor
      const dataUrl = await toPng(el, {
        backgroundColor: computedBg === 'rgba(0, 0, 0, 0)' || computedBg === 'transparent'
          ? '#ffffff'
          : computedBg,
        pixelRatio: 2,
        filter: (node) => !(node instanceof HTMLElement && node.hasAttribute('data-export-hidden')),
        cacheBust: true,
      })

      // Restore
      el.classList.remove('exporting')
      el.style.overflow = prevOverflow

      // Show preview instead of downloading immediately
      setPreviewName(`heatmap-${selectedYear === 'all' ? 'all' : selectedYear}.png`)
      setCopyState('idle')
      setPreviewUrl(dataUrl)
    } catch (err) {
      console.error('Export failed:', err)
    } finally {
      setExporting(false)
    }
  }

  const handleDownload = () => {
    if (!previewUrl) return
    const link = document.createElement('a')
    link.download = previewName || 'heatmap.png'
    link.href = previewUrl
    link.click()
    setPreviewUrl(null)
  }

  // Copy the generated image to the clipboard.
  const handleCopy = async () => {
    if (!previewUrl) return
    try {
      if (!navigator.clipboard || typeof ClipboardItem === 'undefined') {
        throw new Error('clipboard image not supported')
      }
      const res = await fetch(previewUrl)
      const blob = await res.blob()
      await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })])
      setCopyState('done')
    } catch (err) {
      console.error('Copy failed:', err)
      setCopyState('failed')
    } finally {
      window.setTimeout(() => setCopyState('idle'), 2000)
    }
  }

  // Aggregate stats for "all" mode
  const allStats = useMemo(() => {
    if (selectedYear !== 'all') return null
    const count = yearData.reduce((s, d) => s + d.stats.count, 0)
    const distance = yearData.reduce((s, d) => s + d.stats.distance, 0)
    const time = yearData.reduce((s, d) => s + d.stats.time, 0)
    // Aggregate per-type stats across all years
    const typeStats: Record<string, { distance: number; count: number }> = {}
    for (const yd of yearData) {
      for (const [type, stat] of Object.entries(yd.stats.typeStats)) {
        if (!typeStats[type]) typeStats[type] = { distance: 0, count: 0 }
        typeStats[type].distance += stat.distance
        typeStats[type].count += stat.count
      }
    }
    return { count, distance, time, typeStats }
  }, [yearData, selectedYear])

  return (
    <div ref={captureRef} className="bg-[var(--color-card)] border border-[var(--color-border)] rounded-xl p-4 sm:p-5 overflow-x-auto">
      <style>{`
        @keyframes fadeSlideIn {
          from { opacity: 0; transform: translateY(8px); }
          to { opacity: 1; transform: translateY(0); }
        }
        @keyframes expandDown {
          from { opacity: 0; transform: scaleY(0.92) translateY(-8px); }
          to { opacity: 1; transform: scaleY(1) translateY(0); }
        }
        .heatmap-all-years {
          transform-origin: top center;
          animation: expandDown 0.38s cubic-bezier(0.16, 1, 0.3, 1) both;
        }
        .heatmap-year-row {
          animation: fadeSlideIn 0.32s ease-out both;
        }
        .heatmap-cell {
          width: 12px;
          height: 12px;
          position: relative;
          transition: transform 0.15s ease, z-index 0s;
          z-index: 0;
        }
        .heatmap-cell:hover {
          transform: scale(1.4);
          z-index: 20;
        }
        .exporting,
        .exporting *,
        .exporting *::before,
        .exporting *::after {
          animation: none !important;
          transition: none !important;
        }
      `}</style>

      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
        <h2 className="text-lg font-semibold">{heatmapTitle}</h2>
        <div className="flex items-center gap-1 sm:gap-1.5">
          {/* ALL button */}
          <button
            onClick={() => handleSelectYear('all')}
            className={`px-2 sm:px-2.5 py-1 rounded text-xs font-medium transition-all ${
              selectedYear === 'all' ? 'bg-[var(--color-accent)] text-white' : 'text-[var(--color-muted)] hover:text-[var(--color-text)]'
            }`}
          >
            {locale === 'zh' ? '全部' : 'ALL'}
          </button>

          <span className="w-px h-3 bg-[var(--color-border)]" />

          {/* Left arrow */}
          <button
            onClick={() => shiftWindow(-1)}
            disabled={!canScrollLeft}
            className="w-5 h-5 flex items-center justify-center rounded transition-all disabled:opacity-20 text-[var(--color-muted)] hover:text-[var(--color-text)] disabled:cursor-not-allowed"
          >
            <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
            </svg>
          </button>

          {/* Visible year buttons */}
          {visibleYears.map((y) => (
            <button key={y} onClick={() => handleSelectYear(y)}
              className={`px-2 sm:px-2.5 py-1 rounded text-xs font-medium transition-all ${
                selectedYear === y ? 'bg-[var(--color-accent)] text-white' : 'text-[var(--color-muted)] hover:text-[var(--color-text)]'
              }`}
            >{y}</button>
          ))}

          {/* Right arrow */}
          <button
            onClick={() => shiftWindow(1)}
            disabled={!canScrollRight}
            className="w-5 h-5 flex items-center justify-center rounded transition-all disabled:opacity-20 text-[var(--color-muted)] hover:text-[var(--color-text)] disabled:cursor-not-allowed"
          >
            <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
            </svg>
          </button>

          <span className="w-px h-3 bg-[var(--color-border)]" />

          {/* Export button */}
          <button
            onClick={handleExport}
            disabled={exporting}
            data-export-hidden
            className="w-6 h-6 flex items-center justify-center rounded text-[var(--color-muted)] hover:text-[var(--color-text)] disabled:opacity-50 transition-all"
            title={locale === 'zh' ? '导出图片' : 'Export as image'}
          >
            {exporting ? (
              <svg className="w-3.5 h-3.5 animate-spin" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
              </svg>
            ) : (
              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
              </svg>
            )}
          </button>
        </div>
      </div>

      {/* Year grid(s) */}
      <div
        className={selectedYear === 'all' ? 'heatmap-all-years space-y-8' : 'space-y-6'}
        key={String(selectedYear)}
      >
        {yearData.map(({ year: yr, grid, max, monthPositions, stats }, idx) => (
          <div
            key={yr}
            className="heatmap-year-row"
            style={{ animationDelay: `${idx * 60}ms` }}
          >
            {/* Year label when showing all */}
            {selectedYear === 'all' && (
              <div className="flex items-center gap-1.5 mb-2 flex-wrap">
                <span className="text-xs font-semibold text-[var(--color-accent)]">{yr}</span>
                <span className="text-xs text-[var(--color-muted)]">
                  {stats.count} {locale === 'zh' ? '次' : 'sessions'}
                </span>
                {Object.entries(stats.typeStats)
                  .filter(([type, v]) => v.count > 0 && ['Run', 'Ride', 'Hike', 'Swim'].includes(type))
                  .sort(([a], [b]) => {
                    const order = ['Run', 'Ride', 'Hike', 'Swim']
                    return order.indexOf(a) - order.indexOf(b)
                  })
                  .map(([type, v]) => (
                    <span key={type} className="text-xs text-[var(--color-muted)]">
                      · {typeIcon(type)} {(v.distance / 1000).toFixed(1)} km
                    </span>
                  ))}
              </div>
            )}
            <div className="flex ml-5">
              {monthPositions.map((m, i) => {
                const nextStart = monthPositions[i + 1]?.weekIdx ?? grid.length
                const span = nextStart - m.weekIdx
                return (
                  <div key={i} className="text-xs text-[var(--color-muted)]" style={{ width: `${span * 14}px`, minWidth: `${span * 14}px` }}>
                    {locale === 'zh' ? `${m.label}月` : ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][Number(m.label) - 1]}
                  </div>
                )
              })}
            </div>
            <div className="flex gap-[3px] mt-1">
              <div className="flex flex-col gap-[3px] mr-1">
                {dayLabels.map((d, i) => (
                  <div key={i} className="w-3 h-3 flex items-center justify-center text-[10px] text-[var(--color-muted)]">{d}</div>
                ))}
              </div>
              {grid.map((week, wi) => (
                <div key={wi} className="flex flex-col gap-[3px]">
                  {week.map((day, di) => {
                    const bgColor = day.distance === 0
                      ? 'var(--color-border)'
                      : isAll
                        ? getColorAll(day.typeRatio, day.domType)
                        : getColor(day.distance, max, filter)
                    const count = day.activities.length
                    const isMulti = count > 1
                    // Whole-day summary tooltip (single-activity / non-multi days).
                    const titleText = count === 0 ? day.date
                      : isGym ? `${day.date}: ${day.distance} session(s)`
                      : day.domType === 'Training'
                        ? `${day.date}: ${Math.round(day.timeSecs / 60)}min`
                        : `${day.date}: ${(day.activities.reduce((s, a) => s + a.distance, 0) / 1000).toFixed(1)} km`
                    return (
                      <div
                        key={di}
                        className="relative heatmap-cell rounded-sm cursor-pointer"
                        style={{ backgroundColor: bgColor }}
                        title={isMulti ? undefined : titleText}
                        onMouseEnter={(e) => { if (isMulti) openSelector(e.currentTarget, day.date, day.activities, 'hover') }}
                        onMouseLeave={() => { if (isMulti) scheduleClose() }}
                        onClick={(e) => {
                          if (count === 0) return
                          if (isMulti) openSelector(e.currentTarget, day.date, day.activities, 'click')
                          else onSelectActivity?.(day.activities[0])
                        }}
                      >
                        {isMulti && (
                          <span className="absolute inset-0 flex items-center justify-center text-[7px] font-bold leading-none text-white pointer-events-none select-none drop-shadow-[0_1px_1px_rgba(0,0,0,0.6)]">
                            {count}
                          </span>
                        )}
                      </div>
                    )
                  })}
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>

      {/* Legend */}
      <div className="flex items-center gap-3 mt-3 flex-wrap">
        {isAll ? (
          presentDisplayTypes.map(tp => (
            <span key={tp} className="flex items-center gap-1.5 text-[11px] text-[var(--color-muted)]">
              <span className="flex gap-[2px]">
                {TYPE_PALETTES[tp].map((c, i) => (
                  <span key={i} className="w-2.5 h-2.5 rounded-sm inline-block" style={{ backgroundColor: c }} />
                ))}
              </span>
              {typeLabel(tp, locale)}
            </span>
          ))
        ) : (
          <>
            <span className="text-xs text-[var(--color-muted)]">{t('less')}</span>
            {[0.1, 0.35, 0.6, 0.82, 1].map((ratio, i) => (
              <div key={i} className="w-3 h-3 rounded-sm" style={{ backgroundColor: getColor(ratio * (yearData[0]?.max || 1), yearData[0]?.max || 1, filter) }} />
            ))}
            <span className="text-xs text-[var(--color-muted)]">{t('more')}</span>
          </>
        )}
      </div>

      {/* Stats row */}
      {selectedYear === 'all' ? (
        allStats && (
          <div className="mt-3 pt-3 border-t border-[var(--color-border)]">
            <div className="flex items-center justify-start sm:justify-end gap-2 text-xs text-[var(--color-muted)] flex-wrap">
              <span className="text-xs text-[var(--color-muted)] sm:mr-auto">{locale === 'zh' ? '全部年份汇总' : 'All-time total'}</span>
              {Object.entries(allStats.typeStats)
                .filter(([type, v]) => v.count > 0 && ['Run', 'Ride', 'Hike', 'Swim'].includes(type))
                .sort(([a], [b]) => {
                  const order = ['Run', 'Ride', 'Hike', 'Swim']
                  return order.indexOf(a) - order.indexOf(b)
                })
                .map(([type, v]) => (
                  <span key={type} className="whitespace-nowrap">
                    {typeIcon(type)} {(v.distance / 1000).toFixed(1)} km
                  </span>
                ))}
            </div>
            <div className="flex flex-wrap items-end justify-start sm:justify-end gap-x-3 sm:gap-x-4 gap-y-3 sm:gap-y-2 text-sm text-[var(--color-muted)] sm:-mt-1">
              <div className="order-last sm:order-none basis-full sm:basis-auto sm:mr-auto"><BrandingBar /></div>
              <span className="font-mono flex items-center gap-1 whitespace-nowrap">
                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" /></svg>
                {allStats.count} {locale === 'zh' ? '次' : 'sessions'}
              </span>
              <span className="font-mono flex items-center gap-1 whitespace-nowrap">
                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                {(allStats.time / 3600).toFixed(0)}h
              </span>
              {!isGym && (
                <span className="font-mono flex items-center gap-1 whitespace-nowrap">
                  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M13 7h8m0 0v8m0-8l-8 8-4-4-6 6" /></svg>
                  {formatDistance(allStats.distance)} km
                </span>
              )}
            </div>
          </div>
        )
      ) : yearData[0] && (
        <div className="mt-3 pt-3 border-t border-[var(--color-border)]">
          {isAll && (
            <div className="flex items-center justify-start sm:justify-end gap-2 text-xs text-[var(--color-muted)] flex-wrap">
              {Object.entries(yearData[0].stats.typeStats)
                .filter(([type, v]) => v.count > 0 && ['Run', 'Ride', 'Hike', 'Swim'].includes(type))
                .sort(([a], [b]) => {
                  const order = ['Run', 'Ride', 'Hike', 'Swim']
                  return order.indexOf(a) - order.indexOf(b)
                })
                .map(([type, v]) => (
                  <span key={type} className="whitespace-nowrap">
                    {typeIcon(type)} {(v.distance / 1000).toFixed(1)} km
                  </span>
                ))}
            </div>
          )}
          <div className="flex flex-wrap items-end justify-start sm:justify-end gap-x-3 sm:gap-x-4 gap-y-3 sm:gap-y-2 text-sm text-[var(--color-muted)] sm:-mt-1">
            <div className="order-last sm:order-none basis-full sm:basis-auto sm:mr-auto"><BrandingBar /></div>
            <span className="font-mono flex items-center gap-1 whitespace-nowrap">
              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" /></svg>
              {yearData[0].stats.count} {locale === 'zh' ? '次' : 'sessions'}
            </span>
            <span className="font-mono flex items-center gap-1 whitespace-nowrap">
              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
              {(yearData[0].stats.time / 3600).toFixed(0)}h
            </span>
            {!isGym && (
              <span className="font-mono flex items-center gap-1 whitespace-nowrap">
                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M13 7h8m0 0v8m0-8l-8 8-4-4-6 6" /></svg>
                {formatDistance(yearData[0].stats.distance)} km
              </span>
            )}
            {filter === 'Run' && yearData[0].stats.pace > 0 && (
              <span className="font-mono flex items-center gap-1 whitespace-nowrap">
                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M5 3v4M3 5h4M6 17v4m-2-2h4m5-16l2.286 6.857L21 12l-5.714 2.143L13 21l-2.286-6.857L5 12l5.714-2.143L13 3z" /></svg>
                {formatPace(yearData[0].stats.pace)}
              </span>
            )}
          </div>
        </div>
      )}

      {/* Gym: monthly frequency bars */}
      {isGym && gymMonthlyData.length > 0 && (
        <div className="mt-3 pt-3 border-t border-[var(--color-border)]">
          <p className="text-xs text-[var(--color-muted)] mb-3">{locale === 'zh' ? '月度频次' : 'Monthly Frequency'}</p>
          <div className="flex items-end gap-1.5" style={{ height: '64px' }}>
            {gymMonthlyData.map((m) => {
              const maxMonthTotal = Math.max(...gymMonthlyData.map(x => x.total), 1)
              const barH = m.total > 0 ? Math.max(Math.round((m.total / maxMonthTotal) * 52), 6) : 0
              return (
                <div key={m.month} className="flex-1 flex flex-col items-center gap-1 group">
                  <div className="w-full flex items-end justify-center" style={{ height: '52px' }}>
                    {m.total > 0 && (
                      <div className="w-full rounded-t-sm relative overflow-hidden" style={{ height: `${barH}px` }}>
                        {WORKOUT_TYPES.filter(t => m.byType[t] > 0).map((t) => {
                          const segPct = (m.byType[t] / m.total) * 100
                          return <div key={t} className="w-full" style={{ height: `${segPct}%`, backgroundColor: gymTypeColors[t] }} />
                        })}
                        <span className="absolute -top-4 left-1/2 -translate-x-1/2 text-[8px] text-[var(--color-accent)] opacity-0 group-hover:opacity-100 transition-opacity whitespace-nowrap">
                          {m.total}
                        </span>
                      </div>
                    )}
                  </div>
                  <span className="text-[9px] text-[var(--color-muted)]">
                    {['J','F','M','A','M','J','J','A','S','O','N','D'][m.month]}
                  </span>
                </div>
              )
            })}
          </div>
          <div className="flex items-center gap-4 mt-2 flex-wrap">
            {WORKOUT_TYPES.filter(t => activities.some(a => a.type === t)).map(t => (
              <span key={t} className="flex items-center gap-1 text-[10px] text-[var(--color-muted)]">
                <span className="w-2.5 h-2.5 rounded-sm inline-block" style={{ backgroundColor: gymTypeColors[t] }} />
                {typeLabel(t, locale)}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Day selector popup: choose which activity to view on a multi-activity day */}
      {daySelector && (
        <div
          data-export-hidden
          className="fixed z-50 min-w-[180px] max-w-[240px] rounded-lg border border-[var(--color-border)] bg-[var(--color-card)] shadow-lg p-1.5"
          style={{
            left: daySelector.x,
            top: daySelector.y,
            transform: 'translate(-50%, calc(-100% - 8px))',
          }}
          onMouseEnter={cancelClose}
          onMouseLeave={scheduleClose}
        >
          <div className="px-1.5 pb-1 text-[10px] text-[var(--color-muted)] flex items-center justify-between gap-2">
            <span>{daySelector.date}</span>
            <span>{daySelector.activities.length} {locale === 'zh' ? '个活动' : 'activities'}</span>
          </div>
          <div className="flex flex-col gap-0.5 max-h-[220px] overflow-y-auto">
            {daySelector.activities.map((a) => (
              <button
                key={a.run_id}
                onClick={() => selectFromSelector(a)}
                className="flex items-center gap-2 px-1.5 py-1 rounded text-left text-xs hover:bg-[var(--color-border)]/40 transition-colors"
              >
                <span className="shrink-0">{typeIcon(a.type)}</span>
                <span className="flex-1 min-w-0 truncate text-[var(--color-text)]">{a.name}</span>
                <span className="shrink-0 text-[10px] text-[var(--color-muted)] tabular-nums">
                  {a.type === 'WeightTraining' || a.type === 'Workout' || a.type === 'StairStepper' || a.type === 'WaterSport'
                    ? `${Math.round(parseMovingTime(a.moving_time) / 60)}min`
                    : a.distance > 0
                      ? `${(a.distance / 1000).toFixed(1)} km`
                      : `${Math.round(parseMovingTime(a.moving_time) / 60)}min`}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Export preview modal: shows the generated image before download */}
      {previewUrl && (
        <div
          data-export-hidden
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
          onClick={() => setPreviewUrl(null)}
        >
          <div
            className="flex max-h-[90vh] w-full max-w-4xl flex-col rounded-xl border border-[var(--color-border)] bg-[var(--color-card)] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[var(--color-border)] px-4 py-3">
              <span className="text-sm font-medium text-[var(--color-text)]">
                {locale === 'zh' ? '导出预览' : 'Export preview'}
              </span>
              <button
                onClick={() => setPreviewUrl(null)}
                className="flex h-6 w-6 items-center justify-center rounded text-[var(--color-muted)] transition-colors hover:text-[var(--color-text)]"
                aria-label={locale === 'zh' ? '关闭' : 'Close'}
              >
                <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
            <div className="overflow-auto bg-[var(--color-bg)] p-4">
              <img src={previewUrl} alt={previewName} className="mx-auto block max-w-full rounded" />
            </div>
            <div className="flex items-center justify-between gap-3 border-t border-[var(--color-border)] px-4 py-3">
              <span className="truncate font-mono text-xs text-[var(--color-muted)]">{previewName}</span>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setPreviewUrl(null)}
                  className="rounded-lg border border-[var(--color-border)] px-3 py-1.5 text-xs text-[var(--color-muted)] transition-colors hover:text-[var(--color-text)]"
                >
                  {locale === 'zh' ? '取消' : 'Cancel'}
                </button>
                <button
                  onClick={handleCopy}
                  className="flex items-center gap-1.5 rounded-lg border border-[var(--color-border)] px-3 py-1.5 text-xs font-medium text-[var(--color-text)] transition-colors hover:border-[var(--color-accent)]"
                  title={locale === 'zh' ? '复制图片到剪贴板' : 'Copy image to clipboard'}
                >
                  {copyState === 'done' ? (
                    <svg className="h-3.5 w-3.5 text-green-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                    </svg>
                  ) : copyState === 'failed' ? (
                    <svg className="h-3.5 w-3.5 text-red-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  ) : (
                    <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M8 5H6a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2v-1M8 5a2 2 0 002 2h2a2 2 0 002-2M8 5a2 2 0 012-2h2a2 2 0 012 2m0 0h2a2 2 0 012 2v3" />
                    </svg>
                  )}
                  {copyState === 'done'
                    ? (locale === 'zh' ? '已复制' : 'Copied')
                    : copyState === 'failed'
                      ? (locale === 'zh' ? '复制失败' : 'Copy failed')
                      : (locale === 'zh' ? '复制' : 'Copy')}
                </button>
                <button
                  onClick={handleDownload}
                  className="flex items-center gap-1.5 rounded-lg bg-[var(--color-accent)] px-3 py-1.5 text-xs font-medium text-white transition-opacity hover:opacity-90"
                >
                  <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                  </svg>
                  {locale === 'zh' ? '下载' : 'Download'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

    </div>
  )
}
