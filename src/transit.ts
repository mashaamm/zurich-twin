import type * as maplibregl from 'maplibre-gl'

// Trams and buses in Kreis 1, estimated from live departures (transport.opendata.ch, no key).
// Each read asks 10 Kreis 1 stops for departures from 6 minutes ago onwards. A departure carries
// the journey's following stops with times and live delays, so a vehicle that has left a stop can
// be placed between the two stops it is travelling between. Straight line between stops: a model.
export const API = 'https://transport.opendata.ch/v1/stationboard'
const EVERY_MS = 60_000
const PAST_MIN = 6

export const STOPS = [
  { id: '8588078', name: 'Central' },
  { id: '8576193', name: 'Bellevue' },
  { id: '8591299', name: 'Paradeplatz' },
  { id: '8587348', name: 'Bahnhofplatz/HB' },
  { id: '8591067', name: 'Bahnhofstrasse/HB' },
  { id: '8591105', name: 'Bürkliplatz' },
  { id: '8591367', name: 'Sihlpost/HB' },
  { id: '8591239', name: 'Kunsthaus' },
  { id: '8591316', name: 'Rennweg' },
  { id: '8591262', name: 'Löwenplatz' },
]

type Stop = { name: string; lngLat: [number, number]; arr: number; dep: number; delay: number }
export type Journey = { id: string; kind: 'T' | 'B'; line: string; to: string; stops: Stop[] }
export type Vehicle = { id: string; kind: 'T' | 'B'; line: string; to: string; lngLat: [number, number]; delay: number; from: Stop; next: Stop; share: number }

const COLOURS = { ontime: '#5eead4', late: '#fbbf24', verylate: '#f87171' }
export const delayClass = (d: number) => (d <= 1 ? 'ontime' : d < 5 ? 'late' : 'verylate')

export const transitState = {
  journeys: new Map<string, Journey>(),
  vehicles: [] as Vehicle[],
  lastOk: null as Date | null,
  reads: 0,
  failed: false,
}

// "2026-12-14T14:08:00+0100" -> ms. Date.parse wants "+01:00".
const t = (s: string | null | undefined) => (s ? Date.parse(s.replace(/([+-]\d\d)(\d\d)$/, '$1:$2')) : NaN)

type ApiStop = { station: { name: string; coordinate: { x: number | null; y: number | null } }; arrival: string | null; departure: string | null; delay: number | null; prognosis?: { arrival: string | null; departure: string | null } | null }
type ApiEntry = { name: string; category: string; number: string; to: string; passList: ApiStop[] }

/** Turns one board entry into a journey with effective (live) times per stop. */
export function toJourney(e: ApiEntry): Journey | null {
  if (e.category !== 'T' && e.category !== 'B') return null
  const stops: Stop[] = []
  for (const p of e.passList) {
    const { x, y } = p.station.coordinate
    if (x == null || y == null) continue
    const delay = p.delay ?? 0
    const shift = delay * 60_000
    let arr = t(p.prognosis?.arrival) || t(p.arrival) + shift
    let dep = t(p.prognosis?.departure) || t(p.departure) + shift
    if (Number.isNaN(arr)) arr = dep
    if (Number.isNaN(dep)) dep = arr
    if (Number.isNaN(arr)) continue
    if (arr > dep) arr = dep
    // Keep times in order along the trip.
    const prev = stops[stops.length - 1]
    if (prev && arr < prev.dep) arr = prev.dep
    if (dep < arr) dep = arr
    // The board stop's arrival is not real (the feed fills in the time asked for), so a vehicle
    // only appears when it leaves its first known stop. Elsewhere dwell is capped at 3 minutes.
    if (!prev) arr = dep
    else if (dep - arr > 180_000) arr = dep - 180_000
    stops.push({ name: p.station.name.replace(/^Zürich,\s*/, ''), lngLat: [y, x], arr, dep, delay })
  }
  return stops.length >= 2 ? { id: e.name, kind: e.category, line: e.number, to: e.to.replace(/^Zürich,\s*/, ''), stops } : null
}

/** Where a journey's vehicle is at `now`, or null when the timetable does not place it between two known stops. */
export function locate(j: Journey, now: number): Vehicle | null {
  const s = j.stops
  for (let i = 0; i < s.length - 1; i++) {
    const a = s[i], b = s[i + 1]
    if (now >= a.arr && now < a.dep) return { ...base(j), lngLat: a.lngLat, delay: a.delay, from: a, next: b, share: 0 }
    if (now >= a.dep && now < b.arr) {
      const share = (now - a.dep) / Math.max(1, b.arr - a.dep)
      const lngLat: [number, number] = [a.lngLat[0] + (b.lngLat[0] - a.lngLat[0]) * share, a.lngLat[1] + (b.lngLat[1] - a.lngLat[1]) * share]
      return { ...base(j), lngLat, delay: b.delay, from: a, next: b, share }
    }
  }
  return null
}
const base = (j: Journey) => ({ id: j.id, kind: j.kind, line: j.line, to: j.to })

let inArea: (p: [number, number]) => boolean = () => true

function features() {
  return {
    type: 'FeatureCollection' as const,
    features: transitState.vehicles.map((v) => ({
      type: 'Feature' as const,
      properties: { id: v.id, line: v.line, kind: v.kind, delay: v.delay, colour: COLOURS[delayClass(v.delay)] },
      geometry: { type: 'Point' as const, coordinates: v.lngLat },
    })),
  }
}


function step(map: maplibregl.Map) {
  const now = Date.now()
  const out: Vehicle[] = []
  for (const j of transitState.journeys.values()) {
    const v = locate(j, now)
    if (v && inArea(v.lngLat)) out.push(v)
  }
  transitState.vehicles = out
  ;(map.getSource('transit') as maplibregl.GeoJSONSource | undefined)?.setData(features())
  updateCounts()
}

async function read(map: maplibregl.Map) {
  const since = new Date(Date.now() - PAST_MIN * 60_000)
  const fmt = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Zurich', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
  const datetime = fmt.format(since)
  const results = await Promise.allSettled(
    STOPS.map(async (s) => {
      const url = `${API}?id=${s.id}&limit=30&datetime=${encodeURIComponent(datetime)}`
      const res = await fetch(url, { cache: 'no-store' })
      if (!res.ok) throw new Error(`board ${res.status}`)
      return ((await res.json()) as { stationboard: ApiEntry[] }).stationboard
    }),
  )
  const ok = results.filter((r): r is PromiseFulfilledResult<ApiEntry[]> => r.status === 'fulfilled')
  if (ok.length) {
    const next = new Map<string, Journey>()
    for (const r of ok) for (const e of r.value) {
      const j = toJourney(e)
      if (!j) continue
      const have = next.get(j.id)
      // The board read furthest back covers the most of the trip: keep the one with the earliest first stop.
      if (!have || j.stops[0].arr < have.stops[0].arr) next.set(j.id, j)
    }
    // Keep journeys from the last read that this read did not return and that are still running.
    const now = Date.now()
    for (const [id, j] of transitState.journeys) if (!next.has(id) && j.stops[j.stops.length - 1].arr > now) next.set(id, j)
    transitState.journeys = next
    transitState.lastOk = new Date()
  }
  transitState.failed = ok.length === 0
  transitState.reads++
  step(map)
  renderPanel(map)
}

const timeFmt = new Intl.DateTimeFormat('de-CH', { timeZone: 'Europe/Zurich', hour: '2-digit', minute: '2-digit', hour12: false })

/** The live counts follow the map every second; the rest of the panel rebuilds every 5 s. */
function updateCounts(box = document.querySelector<HTMLElement>('li[data-layer="transport"] .live')) {
  const big = box?.querySelector('.sum .big'), of = box?.querySelector('.sum .of')
  if (!big || !of) return
  const vs = transitState.vehicles
  const trams = vs.filter((v) => v.kind === 'T').length, buses = vs.length - trams
  const onTime = vs.filter((v) => v.delay <= 1).length
  big.textContent = String(vs.length)
  of.textContent = `in Kreis 1 now: ${trams} ${trams === 1 ? 'tram' : 'trams'}, ${buses} ${buses === 1 ? 'bus' : 'buses'} · ${onTime} on time`
}

function renderPanel(map: maplibregl.Map) {
  const box = document.querySelector<HTMLElement>('li[data-layer="transport"] .live')
  if (!box) return
  const vs = transitState.vehicles
  box.innerHTML = ''
  const sum = document.createElement('div'); sum.className = 'sum'
  const big = document.createElement('span'); big.className = 'big'
  const of = document.createElement('span'); of.className = 'of'
  const when = document.createElement('span'); when.className = 'when' + (transitState.failed ? ' bad' : '')
  const last = transitState.lastOk ? timeFmt.format(transitState.lastOk) : '--:--'
  when.textContent = transitState.failed ? `departures unreachable · moving on times read ${last}` : `live · departures read ${last}`
  sum.append(big, of, when)
  updateCounts(box)
  const note = document.createElement('p'); note.className = 'note'
  note.textContent = 'Positions are estimated from live departure times, drawn on a straight line between stops.'
  box.append(sum)
  const late = [...vs].sort((a, b) => b.delay - a.delay).filter((v) => v.delay >= 2).slice(0, 5)
  const h = document.createElement('p'); h.className = 'sub'; h.textContent = late.length ? 'Most late right now' : 'Nothing in Kreis 1 is more than 1 minute late'
  box.append(h)
  if (late.length) {
    const ul = document.createElement('ul'); ul.className = 'parks late'
    for (const v of late) {
      const li = document.createElement('li')
      const b = document.createElement('button'); b.type = 'button'; b.dataset.id = v.id
      const n = document.createElement('span'); n.className = 'n'
      n.textContent = `${v.kind === 'T' ? 'Tram' : 'Bus'} ${v.line} to ${v.to}`
      const d = document.createElement('span'); d.className = 'v'; d.style.color = COLOURS[delayClass(v.delay)]; d.textContent = `+${v.delay} min`
      b.append(n, d)
      b.addEventListener('click', () => {
        // Aim where the vehicle will be when the 1.6 s flight lands.
        const j = transitState.journeys.get(v.id)
        const ahead = (j && locate(j, Date.now() + 1600)) || transitState.vehicles.find((x) => x.id === v.id) || v
        map.flyTo({ center: ahead.lngLat, zoom: 17, pitch: 60, duration: 1600, essential: true })
        map.once('moveend', () => showPopup(map, v.id))
      })
      li.append(b); ul.append(li)
    }
    box.append(ul)
  }
  const key = document.createElement('p'); key.className = 'legend'
  key.innerHTML = '<i class="sw" style="background:#5eead4"></i>on time <i class="sw" style="background:#fbbf24"></i>2 to 4 min late <i class="sw" style="background:#f87171"></i>5+ min · filled dot, number is the line'
  box.append(key, note)
}

let popup: maplibregl.Popup | null = null
let PopupClass: typeof maplibregl.Popup

function showPopup(map: maplibregl.Map, id: string) {
  const v = transitState.vehicles.find((x) => x.id === id)
  if (!v) return
  const el = document.createElement('div'); el.className = 'pop'
  const h = document.createElement('strong'); h.textContent = `${v.kind === 'T' ? 'Tram' : 'Bus'} ${v.line}`
  const to = document.createElement('span'); to.textContent = `to ${v.to}`
  const d = document.createElement('b'); d.style.color = COLOURS[delayClass(v.delay)]
  d.textContent = v.delay <= 0 ? 'on time' : `+${v.delay} min late`
  const n = document.createElement('span'); n.textContent = `next stop ${v.next.name} at ${timeFmt.format(new Date(v.next.arr))}`
  el.append(h, to, d, n)
  popup?.remove()
  popup = new PopupClass({ closeButton: true, offset: 14, className: 'twin-pop' }).setLngLat(v.lngLat).setDOMContent(el).addTo(map)
}

export function setTransitVisible(map: maplibregl.Map, on: boolean) {
  for (const id of ['transit-halo', 'transit-dot', 'transit-label']) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none')
  if (!on) popup?.remove()
}

export function startTransit(map: maplibregl.Map, Popup: typeof maplibregl.Popup, area: (p: [number, number]) => boolean) {
  PopupClass = Popup
  inArea = area
  map.addSource('transit', { type: 'geojson', data: features() })
  map.addLayer({ id: 'transit-halo', type: 'circle', source: 'transit', paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 13, 7, 17, 20], 'circle-color': ['get', 'colour'], 'circle-opacity': 0.22, 'circle-blur': 0.5 } })
  map.addLayer({ id: 'transit-dot', type: 'circle', source: 'transit', paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 13, 5, 17, 11], 'circle-color': ['get', 'colour'], 'circle-stroke-color': '#070b14', 'circle-stroke-width': 1.5 } })
  map.addLayer({
    id: 'transit-label', type: 'symbol', source: 'transit',
    layout: { 'text-field': ['get', 'line'], 'text-font': ['Frutiger Neue Condensed Bold'], 'text-size': ['interpolate', ['linear'], ['zoom'], 13, 8, 17, 12], 'text-allow-overlap': true, 'text-ignore-placement': true },
    paint: { 'text-color': '#070b14' },
  })
  map.on('click', 'transit-dot', (e) => { const id = e.features?.[0]?.properties?.id as string | undefined; if (id) showPopup(map, id) })
  map.on('mouseenter', 'transit-dot', () => { map.getCanvas().style.cursor = 'pointer' })
  map.on('mouseleave', 'transit-dot', () => { map.getCanvas().style.cursor = '' })
  void read(map)
  const timer = setInterval(() => void read(map), EVERY_MS)
  // Move vehicles between reads; the panel counts refresh every 5 s.
  let n = 0
  const mover = setInterval(() => { step(map); if (++n % 5 === 0) renderPanel(map) }, 1000)
  return { tick: () => read(map), step: () => step(map), stop: () => { clearInterval(timer); clearInterval(mover) } }
}
