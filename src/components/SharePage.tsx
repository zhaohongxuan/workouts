import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import mapboxgl from 'mapbox-gl'
import 'mapbox-gl/dist/mapbox-gl.css'
import * as polyline from '@mapbox/polyline'
import { Check, ChevronLeft, Copy, Download, Share2, X } from 'lucide-react'
import type { Activity } from '../types'
import { formatDuration, formatPace } from '../hooks/useActivities'
import { useLocale } from '../hooks/useLocale'
import { MAPBOX_TOKEN } from '../mapbox'
import siteMetadata from '../static/site-metadata'

// The map is rendered at exactly this many pixels wide, then scaled down with
// CSS to fit the screen, so the exported image is sharp on any device.
const EXPORT_WIDTH = 1080
const PITCH = 60
const TERRAIN_SOURCE = 'share-terrain-dem'
const TRACK_SOURCE = 'share-track'

const RATIOS = [
  { id: '3:4', w: 3, h: 4 },
  { id: '9:16', w: 9, h: 16 },
  { id: '1:1', w: 1, h: 1 },
] as const
type RatioId = (typeof RATIOS)[number]['id']

const BASE_STYLES = [
  { id: 'satellite', url: 'mapbox://styles/mapbox/satellite-streets-v12', zh: '卫星', en: 'Satellite' },
  { id: 'outdoors', url: 'mapbox://styles/mapbox/outdoors-v12', zh: '户外', en: 'Outdoor' },
  { id: 'dark', url: 'mapbox://styles/mapbox/dark-v11', zh: '深色', en: 'Dark' },
] as const
type StyleId = (typeof BASE_STYLES)[number]['id']

const SPORT_COLOR: Record<string, string> = {
  Run: '#f97316',
  Ride: '#3b82f6',
  Hike: '#22c55e',
  Swim: '#06b6d4',
}

const FONT =
  '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Segoe UI", Roboto, sans-serif'

type LngLat = [number, number]

const trackCache = new WeakMap<Activity, LngLat[]>()

function decodeTrack(a: Activity): LngLat[] {
  const cached = trackCache.get(a)
  if (cached) return cached
  const coords = a.summary_polyline
    ? polyline.decode(a.summary_polyline).map(([lat, lng]) => [lng, lat] as LngLat)
    : []
  trackCache.set(a, coords)
  return coords
}

// Some synced sources store only a handful of points. Those cannot follow the
// terrain, so they are left out of the picker.
function isShareable(a: Activity): boolean {
  if (!a.summary_polyline || a.distance < 1000) return false
  const n = decodeTrack(a).length
  return n >= 40 && n / (a.distance / 1000) >= 8
}

// Compass bearing that puts the track's long axis upright on screen, with the
// start nearer the camera than the finish.
function trackBearing(coords: LngLat[]): number {
  const n = coords.length
  if (n < 2) return 0
  const kx = Math.cos((coords[0][1] * Math.PI) / 180)
  let mx = 0
  let my = 0
  const pts = coords.map(([lng, lat]) => [lng * kx, lat] as const)
  for (const [x, y] of pts) {
    mx += x
    my += y
  }
  mx /= n
  my /= n
  let sxx = 0
  let syy = 0
  let sxy = 0
  for (const [x, y] of pts) {
    const dx = x - mx
    const dy = y - my
    sxx += dx * dx
    syy += dy * dy
    sxy += dx * dy
  }
  // Angle of the principal axis, counter-clockwise from east.
  const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy)
  let bearing = (90 - (theta * 180) / Math.PI + 360) % 360
  const [sx, sy] = pts[0]
  const [ex, ey] = pts[n - 1]
  if ((ex - sx) * Math.cos(theta) + (ey - sy) * Math.sin(theta) < 0) {
    bearing = (bearing + 180) % 360
  }
  return bearing
}

// Frame the whole track inside the padded area. `cameraForBounds` only fits the
// bounding box, which wastes space on diagonal tracks and ignores terrain, so
// the zoom is searched directly against projected track points instead.
// Returns false when the terrain was not loaded yet and the fit should be
// repeated once it is.
function fitCamera(m: mapboxgl.Map, coords: LngLat[], animate: boolean, northUp: boolean): boolean {
  if (coords.length < 2) return true
  const el = m.getContainer()
  const w = el.clientWidth
  const h = el.clientHeight
  // The text block covers the bottom of the exported image, so keep the track above it.
  const pad = { top: h * 0.06, right: w * 0.07, bottom: h * 0.3, left: w * 0.07 }
  const bearing = northUp ? 0 : trackBearing(coords)
  const from = { center: m.getCenter(), zoom: m.getZoom(), bearing: m.getBearing(), pitch: m.getPitch() }

  const step = Math.max(1, Math.floor(coords.length / 240))
  let terrainLoaded = true
  const samples = coords
    .filter((_, i) => i % step === 0)
    .map((c) => {
      const elevation = m.queryTerrainElevation(c)
      if (elevation == null) terrainLoaded = false
      return { c, alt: elevation ?? 0 }
    })

  const bounds = coords.reduce((b, c) => b.extend(c), new mapboxgl.LngLatBounds())
  let center: mapboxgl.LngLatLike = bounds.getCenter()
  let zoom = from.zoom
  for (let pass = 0; pass < 4; pass++) {
    let lo = 4
    let hi = 17.5
    for (let i = 0; i < 14; i++) {
      const mid = (lo + hi) / 2
      m.jumpTo({ center, zoom: mid, bearing, pitch: PITCH })
      const fits = samples.every(({ c, alt }) => {
        const p = m.project(c, alt)
        return p.x >= pad.left && p.x <= w - pad.right && p.y >= pad.top && p.y <= h - pad.bottom
      })
      if (fits) lo = mid
      else hi = mid
    }
    zoom = lo
    m.jumpTo({ center, zoom, bearing, pitch: PITCH })
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity
    for (const { c, alt } of samples) {
      const p = m.project(c, alt)
      minX = Math.min(minX, p.x)
      maxX = Math.max(maxX, p.x)
      minY = Math.min(minY, p.y)
      maxY = Math.max(maxY, p.y)
    }
    const dx = (minX + maxX) / 2 - (pad.left + w - pad.right) / 2
    const dy = (minY + maxY) / 2 - (pad.top + h - pad.bottom) / 2
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) break
    // Shift the centre by the pixel offset between the track and the padded area.
    const a = m.unproject([w / 2, h / 2])
    const b = m.unproject([w / 2 + dx, h / 2 + dy])
    center = [a.lng + (b.lng - a.lng), a.lat + (b.lat - a.lat)]
  }

  if (animate) {
    m.jumpTo(from)
    m.easeTo({ center, zoom, bearing, pitch: PITCH, duration: 900 })
  } else {
    m.jumpTo({ center, zoom, bearing, pitch: PITCH })
  }
  return terrainLoaded
}

// Slow → fast. Avoids pure green so the line stays visible on vegetation.
const PACE_RAMP = ['#3b82f6', '#22d3ee', '#fde047', '#f97316', '#ef4444']
const PACE_STOPS = 48

interface SpeedSeries {
  /** m/s at the slow end of the scale */
  lo: number
  /** m/s at the fast end */
  hi: number
  /** One hex digit per track point: 0 = slowest, f = fastest */
  s: string
}

function paceColor(t: number): string {
  const x = Math.min(1, Math.max(0, t)) * (PACE_RAMP.length - 1)
  const i = Math.min(PACE_RAMP.length - 2, Math.floor(x))
  const f = x - i
  const a = parseInt(PACE_RAMP[i].slice(1), 16)
  const b = parseInt(PACE_RAMP[i + 1].slice(1), 16)
  const ch = (shift: number) => Math.round(((a >> shift) & 255) + (((b >> shift) & 255) - ((a >> shift) & 255)) * f)
  return `#${[16, 8, 0].map((s) => ch(s).toString(16).padStart(2, '0')).join('')}`
}

// `line-gradient` runs on distance along the line, so each stop looks up the
// speed at that fraction of the track.
function paceGradient(coords: LngLat[], series: SpeedSeries): unknown[] {
  const n = coords.length
  const levels = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const v = parseInt(series.s[i], 16)
    levels[i] = Number.isNaN(v) ? 0 : v / 15
  }
  const cum = new Float64Array(n)
  for (let i = 1; i < n; i++) {
    const dx = (coords[i][0] - coords[i - 1][0]) * Math.cos((coords[i][1] * Math.PI) / 180)
    const dy = coords[i][1] - coords[i - 1][1]
    cum[i] = cum[i - 1] + Math.hypot(dx, dy)
  }
  const total = cum[n - 1] || 1
  const span = total / PACE_STOPS
  const expr: unknown[] = ['interpolate', ['linear'], ['line-progress']]
  let j = 0
  for (let k = 0; k <= PACE_STOPS; k++) {
    const p = k / PACE_STOPS
    const d = p * total
    while (j < n - 1 && cum[j + 1] < d) j++
    // Average a small window around the stop so the gradient does not flicker.
    let sum = 0
    let count = 0
    for (let i = j; i < n && cum[i] <= d + span / 2; i++) {
      sum += levels[i]
      count++
    }
    for (let i = j - 1; i >= 0 && cum[i] >= d - span / 2; i--) {
      sum += levels[i]
      count++
    }
    expr.push(+p.toFixed(4), paceColor(count ? sum / count : levels[j]))
  }
  return expr
}

function applyTrack(m: mapboxgl.Map, coords: LngLat[], type: string, u: number, pace: SpeedSeries | null) {
  for (const id of ['share-track-casing', 'share-track-line', 'share-track-start', 'share-track-end']) {
    if (m.getLayer(id)) m.removeLayer(id)
  }
  for (const id of ['share-track-casing', TRACK_SOURCE, 'share-track-points']) {
    if (m.getSource(id)) m.removeSource(id)
  }
  if (coords.length < 2) return

  const line = { type: 'LineString' as const, coordinates: coords }
  const gradient = pace ? paceGradient(coords, pace) : null
  // The casing sits in its own source: every line layer on a source with
  // lineMetrics has to use line-gradient.
  m.addSource('share-track-casing', { type: 'geojson', data: line })
  m.addSource(TRACK_SOURCE, { type: 'geojson', lineMetrics: gradient !== null, data: line })
  m.addSource('share-track-points', {
    type: 'geojson',
    data: {
      type: 'FeatureCollection',
      features: [
        { type: 'Feature', properties: { role: 'start' }, geometry: { type: 'Point', coordinates: coords[0] } },
        { type: 'Feature', properties: { role: 'end' }, geometry: { type: 'Point', coordinates: coords[coords.length - 1] } },
      ],
    },
  })
  // A dark casing keeps the line readable on bright or busy imagery.
  m.addLayer({
    id: 'share-track-casing',
    type: 'line',
    source: 'share-track-casing',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#000000', 'line-opacity': 0.4, 'line-width': 12 * u },
  })
  m.addLayer({
    id: 'share-track-line',
    type: 'line',
    source: TRACK_SOURCE,
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: gradient
      ? { 'line-gradient': gradient, 'line-width': 7 * u }
      : { 'line-color': SPORT_COLOR[type] ?? '#a855f7', 'line-width': 7 * u },
  } as mapboxgl.AnyLayer)
  for (const [role, color] of [['start', '#22c55e'], ['end', '#ef4444']] as const) {
    m.addLayer({
      id: `share-track-${role}`,
      type: 'circle',
      source: 'share-track-points',
      filter: ['==', ['get', 'role'], role],
      paint: {
        'circle-radius': 11 * u,
        'circle-color': color,
        'circle-stroke-width': 4 * u,
        'circle-stroke-color': '#ffffff',
      },
    })
  }
}

// Mountain peaks with their elevation, in the local language.
function addPeakLabels(m: mapboxgl.Map, u: number) {
  if (m.getLayer('share-peaks')) return
  const style = m.getStyle()
  const streets = Object.entries(style.sources).find(
    ([, s]) => s.type === 'vector' && String((s as { url?: string }).url).includes('mapbox-streets-v8'),
  )
  if (!streets) return
  const withFont = style.layers.find((l) => l.layout && 'text-font' in l.layout)
  const font = withFont ? (withFont.layout as Record<string, unknown>)['text-font'] : undefined
  m.addLayer({
    id: 'share-peaks',
    type: 'symbol',
    source: streets[0],
    'source-layer': 'natural_label',
    minzoom: 9,
    filter: [
      'all',
      ['==', ['get', 'class'], 'landform'],
      ['==', ['get', 'maki'], 'mountain'],
      ['>=', ['get', 'elevation_m'], 0],
    ],
    layout: {
      'text-field': [
        'concat',
        ['coalesce', ['get', 'name'], ['get', 'name_en']],
        '\n',
        ['to-string', ['get', 'elevation_m']],
        ' m',
      ],
      ...(font ? { 'text-font': font } : {}),
      'text-size': 24 * u,
      'text-anchor': 'bottom',
      'text-offset': [0, -0.3],
      'text-padding': 6 * u,
      'text-max-width': 9,
    },
    paint: { 'text-color': '#ffffff', 'text-halo-color': 'rgba(0,0,0,0.8)', 'text-halo-width': 1.2 },
  } as mapboxgl.AnyLayer)
}

function setupStyle(m: mapboxgl.Map, o: { exaggeration: number; locale: 'zh' | 'en'; u: number }) {
  if (!m.getSource(TERRAIN_SOURCE)) {
    m.addSource(TERRAIN_SOURCE, {
      type: 'raster-dem',
      url: 'mapbox://mapbox.mapbox-terrain-dem-v1',
      tileSize: 512,
      maxzoom: 14,
    })
  }
  m.setTerrain({ source: TERRAIN_SOURCE, exaggeration: o.exaggeration })
  if (o.locale === 'zh') {
    try {
      m.setLanguage('zh-Hans')
    } catch {
      // Private API; labels stay in the style's default language.
    }
  }
  addPeakLabels(m, o.u)
}

function waitForIdle(m: mapboxgl.Map, timeout = 10000): Promise<void> {
  return new Promise((resolve) => {
    if (m.idle()) return resolve()
    const done = () => {
      m.off('idle', done)
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(done, timeout)
    m.on('idle', done)
  })
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => resolve(null)
    img.src = src
  })
}

// Greedy wrap that breaks between CJK characters and between Latin words.
function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): string[] {
  const tokens = text.match(/\s+|[^\s\p{Script=Han}\p{Extended_Pictographic}]+|[^\s]/gu) ?? []
  const lines: string[] = []
  let line = ''
  for (const tk of tokens) {
    if (line !== '' && ctx.measureText(line + tk).width > maxWidth) {
      if (lines.length === maxLines - 1) {
        let trimmed = line
        while (trimmed.length > 1 && ctx.measureText(trimmed + '…').width > maxWidth) {
          trimmed = trimmed.slice(0, -1)
        }
        lines.push(trimmed.trimEnd() + '…')
        return lines
      }
      lines.push(line.trimEnd())
      line = tk.trimStart()
    } else {
      line += tk
    }
  }
  if (line.trim() !== '') lines.push(line.trimEnd())
  return lines.length ? lines : ['']
}

interface Stat {
  label: string
  value: string
  unit?: string
}

// Draw the map canvas plus the text block into a PNG at the canvas' own size.
async function composeShareImage(
  m: mapboxgl.Map,
  a: Activity,
  o: { locale: 'zh' | 'en'; t: (key: string) => string; ratio: { w: number; h: number }; pace: SpeedSeries | null },
): Promise<Blob> {
  const src = m.getCanvas()
  // The map canvas can come out a pixel or two larger (device pixel ratios
  // rarely divide evenly), so the output is fixed at the exact export size.
  const W = EXPORT_WIDTH
  const H = Math.round((EXPORT_WIDTH * o.ratio.h) / o.ratio.w)
  const k = W / EXPORT_WIDTH
  const zh = o.locale === 'zh'

  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('2D canvas unavailable')
  if (src.width >= W && src.height >= H) ctx.drawImage(src, 0, 0, W, H, 0, 0, W, H)
  else ctx.drawImage(src, 0, 0, W, H)

  // Scrim so the text stays readable on any imagery.
  const top = H * 0.48
  const grad = ctx.createLinearGradient(0, top, 0, H)
  grad.addColorStop(0, 'rgba(0,0,0,0)')
  grad.addColorStop(0.6, 'rgba(0,0,0,0.55)')
  grad.addColorStop(1, 'rgba(0,0,0,0.88)')
  ctx.fillStyle = grad
  ctx.fillRect(0, top, W, H - top)

  const font = (weight: number, size: number) => `${weight} ${Math.round(size * k)}px ${FONT}`
  const margin = 64 * k
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'

  // Bottom-up layout: brand row, stats row, title, date.
  const brandBottom = H - 56 * k
  const brandTop = brandBottom - 52 * k
  const statsBaseline = brandTop - 40 * k
  const titleBottom = statsBaseline - 54 * k - 36 * k

  const typeName =
    a.type === 'Run' ? o.t('run') : a.type === 'Ride' ? o.t('ride') : a.type === 'Hike' ? o.t('hike') : a.type === 'Swim' ? o.t('swim') : a.type
  const dateText = new Date(a.start_date_local.replace(' ', 'T')).toLocaleDateString(zh ? 'zh-CN' : 'en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  })

  ctx.font = font(700, 58)
  const lines = wrapLines(ctx, a.name || typeName, W - margin * 2, 2)
  const lineHeight = 70 * k
  const firstBaseline = titleBottom - (lines.length - 1) * lineHeight

  ctx.fillStyle = 'rgba(255,255,255,0.78)'
  ctx.font = font(500, 26)
  ctx.fillText(`${dateText} · ${typeName}`, margin, firstBaseline - 64 * k)

  // Speed legend, drawn with the same ramp as the line.
  if (o.pace) {
    const y = firstBaseline - 118 * k
    const barW = 240 * k
    const barH = 10 * k
    const slow = zh ? '慢' : 'Slow'
    const fast = zh ? '快' : 'Fast'
    ctx.font = font(500, 22)
    ctx.fillStyle = 'rgba(255,255,255,0.9)'
    ctx.fillText(slow, margin, y)
    let x = margin + ctx.measureText(slow).width + 12 * k
    const bar = ctx.createLinearGradient(x, 0, x + barW, 0)
    PACE_RAMP.forEach((c, i) => bar.addColorStop(i / (PACE_RAMP.length - 1), c))
    ctx.fillStyle = bar
    ctx.fillRect(x, y - barH - 5 * k, barW, barH)
    x += barW + 12 * k
    ctx.fillStyle = 'rgba(255,255,255,0.9)'
    ctx.fillText(fast, x, y)
    x += ctx.measureText(fast).width + 16 * k
    const perKm = a.type === 'Run' || a.type === 'Hike'
    const fmt = (v: number) => (perKm ? formatPace(v) : (v * 3.6).toFixed(1))
    ctx.fillStyle = 'rgba(255,255,255,0.7)'
    ctx.font = font(400, 20)
    ctx.fillText(`${fmt(o.pace.lo)} → ${fmt(o.pace.hi)} ${perKm ? '/km' : 'km/h'}`, x, y)
  }

  ctx.fillStyle = '#ffffff'
  ctx.font = font(700, 58)
  lines.forEach((ln, i) => ctx.fillText(ln, margin, firstBaseline + i * lineHeight))

  const stats: Stat[] = [
    { label: o.t('distance'), value: (a.distance / 1000).toFixed(1), unit: 'km' },
    { label: o.t('duration'), value: formatDuration(a.moving_time) },
  ]
  if (a.average_speed > 0) {
    stats.push(
      a.type === 'Run' || a.type === 'Hike'
        ? { label: o.t('pace'), value: formatPace(a.average_speed), unit: '/km' }
        : { label: zh ? '速度' : 'Speed', value: (a.average_speed * 3.6).toFixed(1), unit: 'km/h' },
    )
  }
  if (a.elevation_gain != null && a.elevation_gain > 0) {
    stats.push({ label: zh ? '爬升' : 'Elev', value: String(Math.round(a.elevation_gain)), unit: 'm' })
  }
  if (a.average_heartrate != null && a.average_heartrate > 0) {
    stats.push({ label: o.t('hr'), value: String(Math.round(a.average_heartrate)), unit: 'bpm' })
  }
  const colW = (W - margin * 2) / stats.length
  stats.forEach((s, i) => {
    const x = margin + i * colW
    const unitSize = 24
    let size = 46
    const measure = () => {
      ctx.font = font(700, size)
      const vw = ctx.measureText(s.value).width
      ctx.font = font(500, unitSize)
      return { vw, uw: s.unit ? ctx.measureText(s.unit).width + 6 * k : 0 }
    }
    let { vw, uw } = measure()
    while (vw + uw > colW - 12 * k && size > 24) {
      size -= 2
      ;({ vw, uw } = measure())
    }
    ctx.fillStyle = '#ffffff'
    ctx.font = font(700, size)
    ctx.fillText(s.value, x, statsBaseline)
    if (s.unit) {
      ctx.fillStyle = 'rgba(255,255,255,0.75)'
      ctx.font = font(500, unitSize)
      ctx.fillText(s.unit, x + vw + 6 * k, statsBaseline)
    }
    ctx.fillStyle = 'rgba(255,255,255,0.7)'
    ctx.font = font(500, 22)
    ctx.fillText(s.label, x, statsBaseline - 54 * k)
  })

  // Brand row: avatar, name, URL; attribution on the right.
  const avatar = await loadImage(siteMetadata.logo)
  const r = 26 * k
  const textX = margin + (avatar ? r * 2 + 16 * k : 0)
  if (avatar) {
    ctx.save()
    ctx.beginPath()
    ctx.arc(margin + r, brandTop + r, r, 0, Math.PI * 2)
    ctx.clip()
    ctx.drawImage(avatar, margin, brandTop, r * 2, r * 2)
    ctx.restore()
  }
  ctx.fillStyle = '#ffffff'
  ctx.font = font(600, 24)
  ctx.fillText('WORKOUT LOG', textX, brandTop + 22 * k)
  ctx.fillStyle = 'rgba(255,255,255,0.7)'
  ctx.font = font(400, 19)
  ctx.fillText('https://github.com/zhaohongxuan/workouts', textX, brandBottom)

  const attrib = m.getContainer().querySelector('.mapboxgl-ctrl-attrib-inner')
  if (attrib) {
    const copy = attrib.cloneNode(true) as HTMLElement
    copy.querySelectorAll('a[href*="mapbox.com/feedback"]').forEach((n) => n.remove())
    const text = copy.textContent?.replace(/\s+/g, ' ').trim()
    if (text) {
      ctx.textAlign = 'right'
      ctx.fillStyle = 'rgba(255,255,255,0.6)'
      ctx.font = font(400, 16)
      ctx.fillText(text, W - margin, brandBottom)
      ctx.textAlign = 'left'
    }
  }

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/png')
  })
}

interface SharePageProps {
  activities: Activity[]
  /** Track to open with; falls back to the most recent shareable one. */
  activity: Activity | null
  onBack: () => void
}

export function SharePage({ activities, activity, onBack }: SharePageProps) {
  const { locale, t } = useLocale()
  const zh = locale === 'zh'

  const [styleId, setStyleId] = useState<StyleId>('satellite')
  const [ratioId, setRatioId] = useState<RatioId>('3:4')
  const [orientation, setOrientation] = useState<'north' | 'track'>('north')
  const [colorMode, setColorMode] = useState<'pace' | 'sport'>('pace')
  const [speedTable, setSpeedTable] = useState<Record<string, SpeedSeries> | null>(null)
  const [exaggeration, setExaggeration] = useState(1.4)
  const [selectedId, setSelectedId] = useState<number | null>(activity?.run_id ?? null)
  const [ready, setReady] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [result, setResult] = useState<{ url: string; blob: Blob; name: string } | null>(null)
  const [copyState, setCopyState] = useState<'idle' | 'done' | 'failed'>('idle')
  const [error, setError] = useState<string | null>(null)
  const [stageWidth, setStageWidth] = useState(0)

  const stageRef = useRef<HTMLDivElement>(null)
  const mapContainer = useRef<HTMLDivElement>(null)
  const map = useRef<mapboxgl.Map | null>(null)
  const styleReady = useRef(false)
  const refitTries = useRef(0)

  const candidates = useMemo(() => {
    const sorted = [...activities].sort((a, b) => b.start_date_local.localeCompare(a.start_date_local))
    const list: Activity[] = []
    for (const a of sorted) {
      if (isShareable(a)) {
        list.push(a)
        if (list.length >= 100) break
      }
    }
    if (activity && isShareable(activity) && !list.some((a) => a.run_id === activity.run_id)) {
      list.unshift(activity)
    }
    return list
  }, [activities, activity])

  const selected = useMemo(
    () => candidates.find((a) => a.run_id === selectedId) ?? candidates[0] ?? null,
    [candidates, selectedId],
  )
  const skippedActivity = activity !== null && !isShareable(activity)

  // Per-point speed for the selected track, when the sync has stored it.
  const paceSeries = useMemo(() => {
    if (!selected || !speedTable) return null
    const series = speedTable[String(selected.run_id)]
    return series && series.s.length === decodeTrack(selected).length ? series : null
  }, [selected, speedTable])
  const pace = colorMode === 'pace' ? paceSeries : null
  // Falls back to the sport colour when the track has no per-point speed.
  const effectiveColor = paceSeries ? colorMode : 'sport'

  const ratio = RATIOS.find((r) => r.id === ratioId) ?? RATIOS[0]
  // CSS pixels per exported pixel: the canvas backing store is always
  // EXPORT_WIDTH wide because container size × devicePixelRatio is fixed.
  const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1
  const cssW = EXPORT_WIDTH / dpr
  const cssH = (cssW * ratio.h) / ratio.w
  const u = cssW / EXPORT_WIDTH
  const scale = stageWidth > 0 ? stageWidth / cssW : 1

  const latest = useRef({ selected, ratio, exaggeration, locale, u, orientation, pace })
  latest.current = { selected, ratio, exaggeration, locale, u, orientation, pace }

  // Terrain tiles arrive after the first frame, so a fit made without them is
  // repeated once they are in (at most twice, in case they never load).
  const frame = (m: mapboxgl.Map, coords: LngLat[], animate: boolean) => {
    refitTries.current = fitCamera(m, coords, animate, latest.current.orientation === 'north') ? 0 : 2
  }

  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const ro = new ResizeObserver(([entry]) => setStageWidth(entry.contentRect.width))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Loaded on demand: the file grows with every synced activity.
  useEffect(() => {
    let cancelled = false
    import('../static/track-speeds.json')
      .then((mod) => {
        if (!cancelled) setSpeedTable(mod.default as Record<string, SpeedSeries>)
      })
      .catch(() => {
        if (!cancelled) setSpeedTable({})
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    const container = mapContainer.current
    if (!container) return
    mapboxgl.accessToken = MAPBOX_TOKEN
    const m = new mapboxgl.Map({
      container,
      style: BASE_STYLES[0].url,
      center: [120, 30],
      zoom: 11,
      pitch: PITCH,
      // Required to read the WebGL canvas back when exporting.
      preserveDrawingBuffer: true,
    })
    m.addControl(new mapboxgl.NavigationControl({ visualizePitch: true }), 'top-right')
    m.on('style.load', () => {
      styleReady.current = true
      const s = latest.current
      setupStyle(m, { exaggeration: s.exaggeration, locale: s.locale, u: s.u })
      if (s.selected) {
        const coords = decodeTrack(s.selected)
        applyTrack(m, coords, s.selected.type, s.u, s.pace)
        frame(m, coords, false)
      }
    })
    m.on('movestart', () => setReady(false))
    m.on('idle', () => {
      setReady(true)
      setLoaded(true)
      const s = latest.current
      if (refitTries.current > 0 && s.selected) {
        refitTries.current--
        if (fitCamera(m, decodeTrack(s.selected), false, s.orientation === 'north')) refitTries.current = 0
      }
    })
    m.on('error', (e) => {
      console.warn('[share map]', e.error?.message ?? e.error)
      if (!styleReady.current) setError(zh ? '地图加载失败，请检查网络' : 'Failed to load the map')
    })
    map.current = m
    return () => {
      m.remove()
      map.current = null
      styleReady.current = false
    }
    // The map is created once; later changes go through the effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const firstStyle = useRef(true)
  useEffect(() => {
    if (firstStyle.current) {
      firstStyle.current = false
      return
    }
    const m = map.current
    if (!m) return
    styleReady.current = false
    m.setStyle((BASE_STYLES.find((s) => s.id === styleId) ?? BASE_STYLES[0]).url)
  }, [styleId])

  useEffect(() => {
    const m = map.current
    if (!m || !styleReady.current || !selected) return
    const coords = decodeTrack(selected)
    applyTrack(m, coords, selected.type, u, latest.current.pace)
    frame(m, coords, true)
    // Re-frame only when the track itself changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.run_id])

  useEffect(() => {
    const m = map.current
    if (!m || !styleReady.current || !selected) return
    applyTrack(m, decodeTrack(selected), selected.type, u, pace)
    // Recolour only; the camera stays where it is.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pace])

  const firstRatio = useRef(true)
  useEffect(() => {
    if (firstRatio.current) {
      firstRatio.current = false
      return
    }
    const m = map.current
    if (!m || !styleReady.current || !selected) return
    m.resize()
    frame(m, decodeTrack(selected), false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ratioId])

  const firstOrientation = useRef(true)
  useEffect(() => {
    if (firstOrientation.current) {
      firstOrientation.current = false
      return
    }
    const m = map.current
    if (!m || !styleReady.current || !selected) return
    frame(m, decodeTrack(selected), true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orientation])

  useEffect(() => {
    const m = map.current
    if (m && styleReady.current) m.setTerrain({ source: TERRAIN_SOURCE, exaggeration })
  }, [exaggeration])

  useEffect(() => () => {
    if (result) URL.revokeObjectURL(result.url)
  }, [result])

  async function handleExport() {
    const m = map.current
    if (!m || !selected) return
    setExporting(true)
    setError(null)
    try {
      // Terrain tiles can arrive a moment after the camera settles.
      await waitForIdle(m)
      await new Promise((r) => setTimeout(r, 250))
      await waitForIdle(m)
      const blob = await composeShareImage(m, selected, { locale, t, ratio, pace })
      const name = `track-${selected.start_date_local.slice(0, 10)}-${selected.run_id}.png`
      setResult({ url: URL.createObjectURL(blob), blob, name })
      setCopyState('idle')
    } catch (e) {
      setError(zh ? '生成图片失败' : 'Failed to generate the image')
      console.error('Share export failed:', e)
    } finally {
      setExporting(false)
    }
  }

  function handleDownload() {
    if (!result) return
    const a = document.createElement('a')
    a.href = result.url
    a.download = result.name
    a.click()
  }

  async function handleCopy() {
    if (!result) return
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': result.blob })])
      setCopyState('done')
    } catch {
      setCopyState('failed')
    } finally {
      window.setTimeout(() => setCopyState('idle'), 2000)
    }
  }

  const canShare = useMemo(() => {
    if (!result || typeof navigator === 'undefined' || typeof navigator.share !== 'function') return false
    try {
      return navigator.canShare?.({ files: [new File([result.blob], result.name, { type: 'image/png' })] }) ?? false
    } catch {
      return false
    }
  }, [result])

  async function handleShare() {
    if (!result) return
    try {
      await navigator.share({
        files: [new File([result.blob], result.name, { type: 'image/png' })],
        title: selected?.name,
      })
    } catch {
      // The user dismissed the share sheet.
    }
  }

  const typeName = (a: Activity) =>
    a.type === 'Run' ? t('run') : a.type === 'Ride' ? t('ride') : a.type === 'Hike' ? t('hike') : a.type === 'Swim' ? t('swim') : a.type

  return (
    <div className="max-w-[1400px] mx-auto px-3 sm:px-6 py-4 sm:py-6">
      <style>{`
        .share-map .mapboxgl-ctrl-top-right { transform: scale(calc(1 / var(--share-scale, 1))); transform-origin: top right; }
        .share-map .mapboxgl-ctrl-bottom-right { transform: scale(calc(1 / var(--share-scale, 1))); transform-origin: bottom right; }
        .share-map .mapboxgl-ctrl-bottom-left { transform: scale(calc(1 / var(--share-scale, 1))); transform-origin: bottom left; }
      `}</style>

      <div className="flex items-center gap-4 mb-4">
        <button onClick={onBack} className="flex items-center gap-1.5 text-sm text-[var(--color-muted)] hover:text-[var(--color-text)] transition-colors shrink-0">
          <ChevronLeft className="w-4 h-4" />
          {zh ? '返回' : 'Back'}
        </button>
        <h1 className="text-lg font-bold">{zh ? '3D 轨迹分享' : '3D Track Share'}</h1>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_360px] gap-4 sm:gap-6 items-start">
        {/* Map preview: rendered at export size, scaled down to fit */}
        <div className="flex justify-center">
          <div
            ref={stageRef}
            className="relative overflow-hidden rounded-xl border border-[var(--color-border)] bg-[var(--color-card)]"
            style={{ width: `min(100%, calc(72vh * ${ratio.w} / ${ratio.h}))`, aspectRatio: `${ratio.w} / ${ratio.h}` }}
          >
            <div
              ref={mapContainer}
              className="share-map absolute left-0 top-0 origin-top-left"
              style={{ width: cssW, height: cssH, transform: `scale(${scale})`, '--share-scale': scale } as CSSProperties}
            />
            {/* Hints where the text block lands in the exported image */}
            <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[42%]" style={{ background: 'linear-gradient(to top, rgba(0,0,0,0.7), rgba(0,0,0,0))' }} />
            {!loaded && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs text-white/80">
                {zh ? '加载地形中…' : 'Loading terrain…'}
              </div>
            )}
          </div>
        </div>

        {/* Controls */}
        <div className="space-y-4">
          <div className="bg-[var(--color-card)] border border-[var(--color-border)] rounded-xl p-4 space-y-3">
            <p className="text-[10px] uppercase tracking-wider text-[var(--color-muted)]">{zh ? '轨迹' : 'Track'}</p>
            {selected ? (
              <select
                value={selected.run_id}
                onChange={(e) => setSelectedId(Number(e.target.value))}
                className="w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-2.5 py-2 text-xs text-[var(--color-text)]"
              >
                {candidates.map((a) => (
                  <option key={a.run_id} value={a.run_id}>
                    {a.start_date_local.slice(0, 10)} · {typeName(a)} · {a.name || typeName(a)} · {(a.distance / 1000).toFixed(1)} km
                  </option>
                ))}
              </select>
            ) : (
              <p className="text-xs text-[var(--color-muted)]">{zh ? '没有可用的轨迹' : 'No usable tracks'}</p>
            )}
            {skippedActivity && (
              <p className="text-[11px] text-[var(--color-muted)]">
                {zh ? '刚才选的轨迹点数太少，画不出 3D 路线，已换成最近一条可用的轨迹。' : 'That track has too few points for a 3D route, so the latest usable one is shown.'}
              </p>
            )}
          </div>

          <div className="bg-[var(--color-card)] border border-[var(--color-border)] rounded-xl p-4 space-y-4">
            <div>
              <p className="text-[10px] uppercase tracking-wider text-[var(--color-muted)] mb-2">{zh ? '底图' : 'Base map'}</p>
              <div className="flex flex-wrap gap-2">
                {BASE_STYLES.map((s) => (
                  <button
                    key={s.id}
                    onClick={() => setStyleId(s.id)}
                    className={`px-3 py-1 rounded-full text-xs font-medium transition-all ${
                      styleId === s.id
                        ? 'bg-[var(--color-accent)] text-white'
                        : 'bg-[var(--color-border)] text-[var(--color-muted)] hover:text-[var(--color-text)]'
                    }`}
                  >
                    {zh ? s.zh : s.en}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <p className="text-[10px] uppercase tracking-wider text-[var(--color-muted)] mb-2">{zh ? '比例' : 'Aspect ratio'}</p>
              <div className="flex flex-wrap gap-2">
                {RATIOS.map((r) => (
                  <button
                    key={r.id}
                    onClick={() => setRatioId(r.id)}
                    className={`px-3 py-1 rounded-full text-xs font-medium transition-all ${
                      ratioId === r.id
                        ? 'bg-[var(--color-accent)] text-white'
                        : 'bg-[var(--color-border)] text-[var(--color-muted)] hover:text-[var(--color-text)]'
                    }`}
                  >
                    {r.id}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <p className="text-[10px] uppercase tracking-wider text-[var(--color-muted)] mb-2">{zh ? '朝向' : 'Orientation'}</p>
              <div className="flex flex-wrap gap-2">
                {([['north', zh ? '北朝上' : 'North up'], ['track', zh ? '沿轨迹' : 'Along track']] as const).map(([id, label]) => (
                  <button
                    key={id}
                    onClick={() => setOrientation(id)}
                    className={`px-3 py-1 rounded-full text-xs font-medium transition-all ${
                      orientation === id
                        ? 'bg-[var(--color-accent)] text-white'
                        : 'bg-[var(--color-border)] text-[var(--color-muted)] hover:text-[var(--color-text)]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <p className="text-[10px] uppercase tracking-wider text-[var(--color-muted)] mb-2">{zh ? '线条配色' : 'Line color'}</p>
              <div className="flex flex-wrap gap-2">
                {([['pace', zh ? '快慢' : 'Pace'], ['sport', zh ? '运动类型' : 'Sport']] as const).map(([id, label]) => (
                  <button
                    key={id}
                    onClick={() => setColorMode(id)}
                    disabled={id === 'pace' && !paceSeries}
                    className={`px-3 py-1 rounded-full text-xs font-medium transition-all disabled:opacity-40 disabled:cursor-not-allowed ${
                      effectiveColor === id
                        ? 'bg-[var(--color-accent)] text-white'
                        : 'bg-[var(--color-border)] text-[var(--color-muted)] hover:text-[var(--color-text)]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {!paceSeries && (
                <p className="mt-1.5 text-[11px] text-[var(--color-muted)]">
                  {speedTable === null
                    ? zh ? '正在读取速度数据…' : 'Loading speed data…'
                    : zh ? '这条轨迹还没有逐点速度，重新同步后才有。' : 'No per-point speed for this track yet; re-run the sync to add it.'}
                </p>
              )}
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <p className="text-[10px] uppercase tracking-wider text-[var(--color-muted)]">{zh ? '地形夸张' : 'Terrain exaggeration'}</p>
                <span className="text-xs font-mono text-[var(--color-muted)]">{exaggeration.toFixed(1)}×</span>
              </div>
              <input
                type="range"
                min={1}
                max={2.5}
                step={0.1}
                value={exaggeration}
                onChange={(e) => setExaggeration(Number(e.target.value))}
                className="w-full accent-[var(--color-accent)]"
              />
            </div>
          </div>

          <div className="space-y-2">
            <button
              onClick={() => void handleExport()}
              disabled={!ready || exporting || !selected}
              className="w-full flex items-center justify-center gap-2 rounded-xl bg-[var(--color-accent)] py-2.5 text-sm font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              <Share2 className="w-4 h-4" />
              {exporting ? (zh ? '生成中…' : 'Generating…') : zh ? '生成图片' : 'Generate image'}
            </button>
            <p className="text-[11px] text-[var(--color-muted)]">
              {zh ? '可以拖动、缩放、右键或双指旋转地图，导出时就是当前视角。' : 'Drag, zoom and rotate the map; the export uses the current view.'}
            </p>
            {error && <p className="text-xs text-red-400">{error}</p>}
          </div>
        </div>
      </div>

      {/* Export preview */}
      {result && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
          onClick={() => setResult(null)}
        >
          <div
            className="flex max-h-[90vh] w-full max-w-2xl flex-col rounded-xl border border-[var(--color-border)] bg-[var(--color-card)] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[var(--color-border)] px-4 py-3">
              <span className="text-sm font-medium text-[var(--color-text)]">{zh ? '导出预览' : 'Export preview'}</span>
              <button
                onClick={() => setResult(null)}
                className="flex h-6 w-6 items-center justify-center rounded text-[var(--color-muted)] transition-colors hover:text-[var(--color-text)]"
                aria-label={zh ? '关闭' : 'Close'}
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="overflow-auto bg-[var(--color-bg)] p-4">
              <img src={result.url} alt={result.name} className="mx-auto block max-w-full rounded" />
            </div>
            <div className="flex items-center justify-between gap-3 border-t border-[var(--color-border)] px-4 py-3">
              <span className="truncate font-mono text-xs text-[var(--color-muted)]">{result.name}</span>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => void handleCopy()}
                  className="flex items-center gap-1.5 rounded-lg border border-[var(--color-border)] px-3 py-1.5 text-xs font-medium text-[var(--color-text)] transition-colors hover:border-[var(--color-accent)]"
                >
                  {copyState === 'done' ? <Check className="h-3.5 w-3.5 text-green-500" /> : <Copy className="h-3.5 w-3.5" />}
                  {copyState === 'done' ? (zh ? '已复制' : 'Copied') : copyState === 'failed' ? (zh ? '复制失败' : 'Copy failed') : zh ? '复制' : 'Copy'}
                </button>
                {canShare && (
                  <button
                    onClick={() => void handleShare()}
                    className="flex items-center gap-1.5 rounded-lg border border-[var(--color-border)] px-3 py-1.5 text-xs font-medium text-[var(--color-text)] transition-colors hover:border-[var(--color-accent)]"
                  >
                    <Share2 className="h-3.5 w-3.5" />
                    {zh ? '分享' : 'Share'}
                  </button>
                )}
                <button
                  onClick={handleDownload}
                  className="flex items-center gap-1.5 rounded-lg bg-[var(--color-accent)] px-3 py-1.5 text-xs font-medium text-white transition-opacity hover:opacity-90"
                >
                  <Download className="h-3.5 w-3.5" />
                  {zh ? '下载' : 'Download'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
