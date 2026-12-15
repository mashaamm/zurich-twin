import type * as maplibregl from 'maplibre-gl'
import flow from './data/flow.json'

// People flow: the usual people per hour on the 4 laser counted streets and 2 bike counters in
// Kreis 1 (12 months of Stadt Zürich open counts, built by scripts/build-flow.ts), plus the
// latest full day of street counts read live from the city datastore.
export type DayType = 'weekday' | 'saturday' | 'sunday'
type Series = Record<DayType, (number | null)[]>
type Place = { id: string; name: string; kind: 'street' | 'bike'; usual: Series; towards: Record<string, Series>; polygon?: number[][]; point?: number[]; childShare?: number }
const PLACES = (flow.places as unknown as Place[]).map((p) => ({ ...p, name: p.name.replace(/\s*-->\s*/, ' towards ') }))
const STREETS = PLACES.filter((p) => p.kind === 'street')
export const DATASTORE = 'https://data.stadt-zuerich.ch/api/3/action/datastore_search?resource_id=ec1fc740-8e54-4116-aab7-3394575b4666&limit=300&sort=timestamp%20desc'
const DAY_NAMES: Record<DayType, string> = { weekday: 'weekday', saturday: 'Saturday', sunday: 'Sunday' }

export const flowState = {
  dayType: 'weekday' as DayType,
  hour: 12,
  playing: false,
  latest: null as null | { date: string; dayType: DayType; total: number[] },
  latestFailed: false,
}

const zurich = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Zurich', weekday: 'short', hour: '2-digit', year: 'numeric', month: '2-digit', day: '2-digit', hour12: false })
function local(ms: number) {
  const p = Object.fromEntries(zurich.formatToParts(new Date(ms)).map((x) => [x.type, x.value]))
  const dayType: DayType = p.weekday === 'Sat' ? 'saturday' : p.weekday === 'Sun' ? 'sunday' : 'weekday'
  return { dayType, hour: Number(p.hour) % 24, date: `${p.year}-${p.month}-${p.day}` }
}

export const valueAt = (p: Place, d: DayType, h: number) => p.usual[d][h] ?? 0
export const streetTotal = (d: DayType, h: number) => STREETS.reduce((a, p) => a + valueAt(p, d, h), 0)
export const heightOf = (v: number) => 4 + v / 100
const fmt = (n: number) => n.toLocaleString('de-CH')

function data() {
  const { dayType: d, hour: h } = flowState
  return {
    type: 'FeatureCollection' as const,
    features: PLACES.map((p) => ({
      type: 'Feature' as const,
      properties: { id: p.id, name: p.name, kind: p.kind, value: valueAt(p, d, h), height: heightOf(valueAt(p, d, h)) },
      geometry: p.polygon ? { type: 'Polygon' as const, coordinates: [p.polygon] } : { type: 'Point' as const, coordinates: p.point! },
    })),
  }
}

const RAMP: maplibregl.ExpressionSpecification = ['interpolate', ['linear'], ['get', 'value'], 0, '#1e3a8a', 500, '#7c3aed', 2000, '#db2777', 4000, '#f97316', 6000, '#fde047']

let mapRef: maplibregl.Map
function apply() {
  ;(mapRef.getSource('flow') as maplibregl.GeoJSONSource | undefined)?.setData(data())
  renderPanel()
}

export function setFlow(dayType: DayType, hour: number) {
  flowState.dayType = dayType
  flowState.hour = ((hour % 24) + 24) % 24
  apply()
}

// ---- panel ---------------------------------------------------------------------------
function chart(): SVGSVGElement {
  const { dayType: d, hour: h } = flowState
  const W = 300, H = 92, pad = 14, bw = W / 24
  const usual = Array.from({ length: 24 }, (_, i) => streetTotal(d, i))
  const latest = flowState.latest && flowState.latest.dayType === d ? flowState.latest.total : null
  const max = Math.max(...usual, ...(latest ?? [0]), 1)
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', `0 0 ${W} ${H + pad}`)
  svg.setAttribute('class', 'flowchart')
  svg.setAttribute('role', 'img')
  svg.setAttribute('aria-label', `Usual people per hour on the 4 counted streets on a ${DAY_NAMES[d]}, by hour`)
  usual.forEach((v, i) => {
    const r = document.createElementNS(ns, 'rect')
    const bh = (v / max) * H
    r.setAttribute('x', String(i * bw + 1)); r.setAttribute('width', String(bw - 2))
    r.setAttribute('y', String(H - bh)); r.setAttribute('height', String(Math.max(bh, 1)))
    r.setAttribute('rx', '1.5')
    r.setAttribute('class', i === h ? 'bar on' : 'bar')
    r.dataset.hour = String(i); r.dataset.value = String(v)
    r.addEventListener('click', () => setFlow(flowState.dayType, i))
    svg.append(r)
  })
  if (latest) {
    const line = document.createElementNS(ns, 'polyline')
    line.setAttribute('points', latest.map((v, i) => `${i * bw + bw / 2},${H - (v / max) * H}`).join(' '))
    line.setAttribute('class', 'latest')
    svg.append(line)
  }
  for (const t of [0, 6, 12, 18, 23]) {
    const tx = document.createElementNS(ns, 'text')
    tx.setAttribute('x', String(t * bw + bw / 2)); tx.setAttribute('y', String(H + pad - 2))
    tx.setAttribute('text-anchor', 'middle'); tx.textContent = `${t}`
    svg.append(tx)
  }
  return svg
}

function renderPanel() {
  const box = document.querySelector<HTMLElement>('li[data-layer="people"] .live')
  if (!box) return
  const { dayType: d, hour: h } = flowState
  // Controls are built once and updated in place, so a slider drag is never interrupted.
  let ctl = box.querySelector<HTMLElement>('.flowctl')
  let body = box.querySelector<HTMLElement>('.flowbody')
  if (ctl && body) {
    for (const b of ctl.querySelectorAll<HTMLButtonElement>('[data-day]')) b.setAttribute('aria-pressed', String(b.dataset.day === d))
    const range = ctl.querySelector<HTMLInputElement>('input[type=range]')!
    if (range.value !== String(h)) range.value = String(h)
    ctl.querySelector('.hour')!.textContent = `${String(h).padStart(2, '0')}:00`
    const play = ctl.querySelector<HTMLButtonElement>('.play')!
    play.textContent = flowState.playing ? '❚❚' : '▶'
    play.setAttribute('aria-label', flowState.playing ? 'Pause the day' : 'Play the day')
    body.innerHTML = ''
  } else {
    box.innerHTML = ''
    ctl = buildControls(d, h)
    body = document.createElement('div'); body.className = 'flowbody'
    box.append(ctl, body)
  }
  fillBody(body, d, h)
}

function buildControls(d: DayType, h: number) {
  const ctl = document.createElement('div'); ctl.className = 'flowctl'
  const chips = document.createElement('div'); chips.className = 'chips small'
  for (const k of ['weekday', 'saturday', 'sunday'] as DayType[]) {
    const b = document.createElement('button'); b.type = 'button'; b.dataset.day = k
    b.textContent = k === 'weekday' ? 'Weekday' : DAY_NAMES[k]
    b.setAttribute('aria-pressed', String(k === d))
    b.addEventListener('click', () => setFlow(k, flowState.hour))
    chips.append(b)
  }
  const row = document.createElement('div'); row.className = 'slider'
  const play = document.createElement('button'); play.type = 'button'; play.className = 'play'
  play.setAttribute('aria-label', flowState.playing ? 'Pause the day' : 'Play the day'); play.textContent = flowState.playing ? '❚❚' : '▶'
  play.addEventListener('click', () => togglePlay())
  const range = document.createElement('input'); range.type = 'range'; range.min = '0'; range.max = '23'; range.step = '1'; range.value = String(h)
  range.setAttribute('aria-label', 'Hour of day')
  range.addEventListener('input', () => setFlow(flowState.dayType, Number(range.value)))
  const lab = document.createElement('span'); lab.className = 'hour'; lab.textContent = `${String(h).padStart(2, '0')}:00`
  row.append(play, range, lab)
  ctl.append(chips, row)
  return ctl
}

function fillBody(body: HTMLElement, d: DayType, h: number) {

  const total = streetTotal(d, h)
  const sum = document.createElement('div'); sum.className = 'sum'
  const big = document.createElement('span'); big.className = 'big'; big.textContent = fmt(total)
  const of = document.createElement('span'); of.className = 'of'
  of.textContent = `people an hour on the 4 counted streets, ${String(h).padStart(2, '0')}:00 on a usual ${DAY_NAMES[d]}`
  sum.append(big, of)

  const usual = Array.from({ length: 24 }, (_, i) => streetTotal(d, i))
  const peakH = usual.indexOf(Math.max(...usual))
  const peak = document.createElement('p'); peak.className = 'sub peak'
  peak.textContent = `Busiest hour: ${String(peakH).padStart(2, '0')}:00 with ${fmt(usual[peakH])} an hour`

  const ul = document.createElement('ul'); ul.className = 'parks flowlist'
  for (const p of [...PLACES].sort((a, b) => valueAt(b, d, h) - valueAt(a, d, h))) {
    const li = document.createElement('li')
    const b = document.createElement('button'); b.type = 'button'; b.dataset.id = p.id
    const n = document.createElement('span'); n.className = 'n'; n.textContent = p.kind === 'bike' ? `${p.name} (bikes)` : p.name
    const v = document.createElement('span'); v.className = 'v'; v.textContent = fmt(valueAt(p, d, h))
    b.append(n, v)
    b.addEventListener('click', () => {
      const c = centre(p)
      mapRef.flyTo({ center: c, zoom: 17, pitch: 60, duration: 1600, essential: true })
      mapRef.once('moveend', () => showPopup(p.id, c))
    })
    li.append(b); ul.append(li)
  }

  const legend = document.createElement('p'); legend.className = 'legend'
  legend.innerHTML = '<i class="sw" style="background:#7c3aed"></i>quiet <i class="sw" style="background:#db2777"></i>busy <i class="sw" style="background:#fde047"></i>packed · glowing block, height is people an hour'
  const lat = document.createElement('p'); lat.className = 'sub latestnote'
  const L = flowState.latest
  lat.textContent = flowState.latestFailed
    ? 'Latest day: city datastore unreachable.'
    : !L ? 'Latest day: reading the city datastore…'
    : L.dayType === d ? `White line: ${L.date} as counted, against the usual ${DAY_NAMES[d]} (bars).` : `Latest full day counted: ${L.date} (a ${DAY_NAMES[L.dayType]}). Pick ${L.dayType === 'weekday' ? 'Weekday' : DAY_NAMES[L.dayType]} to compare it.`
  const note = document.createElement('p'); note.className = 'note'
  note.textContent = `Counted places only: 4 streets with laser counters (Bahnhofstrasse North, Middle and South, Lintheschergasse) and 2 bike counters. The rest of Kreis 1 has no open count. Usual = average of ${flow.window.from} to ${flow.window.to}.`
  body.append(sum, peak, chart(), lat, ul, legend, note)
}

function centre(p: Place): [number, number] {
  if (p.point) return p.point as [number, number]
  const ring = p.polygon!
  return [ring.reduce((a, q) => a + q[0], 0) / ring.length, ring.reduce((a, q) => a + q[1], 0) / ring.length]
}

let popup: maplibregl.Popup | null = null
let PopupClass: typeof maplibregl.Popup
function showPopup(id: string, at?: [number, number]) {
  const p = PLACES.find((x) => x.id === id)
  if (!p) return
  const { dayType: d, hour: h } = flowState
  const el = document.createElement('div'); el.className = 'pop'
  const t = document.createElement('strong'); t.textContent = p.kind === 'bike' ? `${p.name} (bike counter)` : p.name
  const v = document.createElement('b'); v.textContent = `${fmt(valueAt(p, d, h))} ${p.kind === 'bike' ? 'bikes' : 'people'} an hour`
  const when = document.createElement('span'); when.textContent = `usual ${DAY_NAMES[d]} at ${String(h).padStart(2, '0')}:00`
  el.append(t, v, when)
  for (const [to, series] of Object.entries(p.towards)) {
    const r = document.createElement('span'); r.className = 'dir'; r.textContent = `towards ${to}: ${fmt(series[d][h] ?? 0)}`
    el.append(r)
  }
  if (p.childShare != null) { const c = document.createElement('span'); c.textContent = `children: ${(p.childShare * 100).toFixed(1)}% of all counted`; el.append(c) }
  popup?.remove()
  popup = new PopupClass({ closeButton: true, offset: 10, className: 'twin-pop' }).setLngLat(at ?? centre(p)).setDOMContent(el).addTo(mapRef)
}

// ---- play --------------------------------------------------------------------------
let timer: ReturnType<typeof setInterval> | null = null
export function togglePlay(on = !flowState.playing) {
  flowState.playing = on
  if (timer) { clearInterval(timer); timer = null }
  if (on) timer = setInterval(() => setFlow(flowState.dayType, flowState.hour + 1), 900)
  renderPanel()
}

// ---- latest day, live ---------------------------------------------------------------
type Row = { timestamp: string; location_id: string; pedestrians_count: string }
export async function readLatest() {
  try {
    const res = await fetch(DATASTORE, { cache: 'no-store' })
    if (!res.ok) throw new Error(String(res.status))
    const rows = ((await res.json()) as { result: { records: Row[] } }).result.records
    const byDate = new Map<string, Map<string, number[]>>()
    for (const r of rows) {
      const { date, hour } = local(Date.parse(r.timestamp))
      const m = byDate.get(date) ?? new Map<string, number[]>()
      byDate.set(date, m)
      const arr = m.get(r.location_id) ?? Array(24).fill(NaN)
      arr[hour] = Number(r.pedestrians_count)
      m.set(r.location_id, arr)
    }
    const today = local(Date.now()).date
    const full = [...byDate.entries()].filter(([date, m]) => date < today && STREETS.every((s) => m.get(s.id)?.every((v) => !Number.isNaN(v)))).sort(([a], [b]) => (a < b ? 1 : -1))[0]
    if (!full) throw new Error('no full day')
    const [date, m] = full
    const total = Array.from({ length: 24 }, (_, i) => STREETS.reduce((a, s) => a + m.get(s.id)![i], 0))
    flowState.latest = { date, dayType: local(Date.parse(`${date}T12:00:00Z`)).dayType, total }
    flowState.latestFailed = false
  } catch {
    flowState.latestFailed = true
  }
  renderPanel()
}

export function setFlowVisible(on: boolean) {
  for (const id of ['flow-street', 'flow-street-base', 'flow-bike', 'flow-bike-label']) mapRef.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none')
  if (!on) { popup?.remove(); togglePlay(false) }
}

export function startFlow(map: maplibregl.Map, Popup: typeof maplibregl.Popup) {
  mapRef = map
  PopupClass = Popup
  const now = local(Date.now())
  flowState.dayType = now.dayType
  flowState.hour = now.hour
  map.addSource('flow', { type: 'geojson', data: data() })
  map.addLayer({ id: 'flow-street-base', type: 'line', source: 'flow', filter: ['==', ['get', 'kind'], 'street'], paint: { 'line-color': RAMP, 'line-width': 6, 'line-blur': 6, 'line-opacity': 0.8 } })
  map.addLayer({ id: 'flow-street', type: 'fill-extrusion', source: 'flow', filter: ['==', ['get', 'kind'], 'street'], paint: { 'fill-extrusion-color': RAMP, 'fill-extrusion-height': ['get', 'height'], 'fill-extrusion-base': 0, 'fill-extrusion-opacity': 0.78 } })
  map.addLayer({ id: 'flow-bike', type: 'circle', source: 'flow', filter: ['==', ['get', 'kind'], 'bike'], paint: { 'circle-color': RAMP, 'circle-radius': ['+', 6, ['*', 1.2, ['sqrt', ['get', 'value']]]], 'circle-opacity': 0.55, 'circle-blur': 0.3, 'circle-stroke-color': '#fde047', 'circle-stroke-width': 1 } })
  map.addLayer({ id: 'flow-bike-label', type: 'symbol', source: 'flow', filter: ['==', ['get', 'kind'], 'bike'], layout: { 'text-field': ['to-string', ['get', 'value']], 'text-font': ['Frutiger Neue Condensed Bold'], 'text-size': 11, 'text-allow-overlap': true }, paint: { 'text-color': '#ffffff', 'text-halo-color': '#070b14', 'text-halo-width': 1.2 } })
  for (const id of ['flow-street', 'flow-bike']) {
    map.on('click', id, (e) => { const fid = e.features?.[0]?.properties?.id as string | undefined; if (fid) showPopup(fid, [e.lngLat.lng, e.lngLat.lat]) })
    map.on('mouseenter', id, () => { map.getCanvas().style.cursor = 'pointer' })
    map.on('mouseleave', id, () => { map.getCanvas().style.cursor = '' })
  }
  renderPanel()
  void readLatest()
  return { set: setFlow, play: togglePlay, readLatest, showPopup, places: PLACES, window: flow.window }
}
