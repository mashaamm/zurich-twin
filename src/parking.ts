import type * as maplibregl from 'maplibre-gl'
import carparks from './data/carparks.json'

// Live free spaces from the Parkleitsystem Stadt Zürich feed (CC0), read every minute.
export const FEED = 'https://www.pls-zh.ch/plsFeed/rss'
const EVERY_MS = 60_000

type Carpark = (typeof carparks)[number]
export type Reading = { status: string; free: number | null; time: Date | null }
type State = 'ok' | 'tight' | 'full' | 'unknown'

const COLOURS: Record<State, string> = { ok: '#34d399', tight: '#fbbf24', full: '#f87171', unknown: '#64748b' }

export const parkingState = {
  readings: new Map<string, Reading>(),
  lastOk: null as Date | null,
  reads: 0,
  failed: false,
}

/** Parses the RSS feed into readings keyed by car park id (pid). Unknown or closed car parks get free: null. */
export function parseFeed(xml: string): Map<string, Reading> {
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  const out = new Map<string, Reading>()
  for (const item of doc.querySelectorAll('item')) {
    const link = item.querySelector('link')?.textContent ?? ''
    const pid = link.match(/pid=([^&]+)/)?.[1]
    if (!pid) continue
    const [statusRaw, freeRaw] = (item.querySelector('description')?.textContent ?? '').split('/').map((s) => s.trim())
    const status = statusRaw.toLowerCase()
    const n = Number(freeRaw)
    const free = status === 'open' && freeRaw !== '' && Number.isFinite(n) ? n : null
    const dateText = item.getElementsByTagNameNS('http://purl.org/dc/elements/1.1/', 'date')[0]?.textContent ?? item.querySelector('pubDate')?.textContent
    out.set(pid, { status: status.replace(/\?+/, 'unknown'), free, time: dateText ? new Date(dateText) : null })
  }
  return out
}

function stateOf(c: Carpark, r?: Reading): State {
  if (!r || r.free === null || !c.capacity) return r && r.free !== null ? 'ok' : 'unknown'
  const share = r.free / c.capacity
  return share > 0.3 ? 'ok' : share > 0.1 ? 'tight' : 'full'
}

const timeFmt = new Intl.DateTimeFormat('de-CH', { timeZone: 'Europe/Zurich', hour: '2-digit', minute: '2-digit', hour12: false })

function geojson() {
  return {
    type: 'FeatureCollection' as const,
    features: carparks.map((c) => {
      const r = parkingState.readings.get(c.pid)
      const state = stateOf(c, r)
      return {
        type: 'Feature' as const,
        properties: { pid: c.pid, name: c.name, k1: c.k1, state, colour: COLOURS[state], label: r?.free != null ? String(r.free) : '?' },
        geometry: { type: 'Point' as const, coordinates: c.lngLat },
      }
    }),
  }
}

export function addParkingLayers(map: maplibregl.Map) {
  map.addSource('parking', { type: 'geojson', data: geojson() })
  map.addLayer({ id: 'park-halo', type: 'circle', source: 'parking', paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 12, 8, 17, 26], 'circle-color': ['get', 'colour'], 'circle-opacity': 0.18, 'circle-blur': 0.6, 'circle-pitch-alignment': 'map' } })
  map.addLayer({ id: 'park-dot', type: 'circle', source: 'parking', paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 12, 5, 17, 13], 'circle-color': '#0b1220', 'circle-stroke-color': ['get', 'colour'], 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 12, 1.5, 17, 3], 'circle-pitch-alignment': 'viewport' } })
  map.addLayer({
    id: 'park-label', type: 'symbol', source: 'parking',
    layout: { 'text-field': ['get', 'label'], 'text-font': ['Frutiger Neue Condensed Bold'], 'text-size': ['interpolate', ['linear'], ['zoom'], 12, 9, 17, 14], 'text-allow-overlap': true, 'text-ignore-placement': true },
    paint: { 'text-color': ['get', 'colour'] },
  })
  map.on('click', 'park-dot', (e) => {
    const pid = e.features?.[0]?.properties?.pid as string | undefined
    if (pid) showPopup(map, pid)
  })
  map.on('mouseenter', 'park-dot', () => { map.getCanvas().style.cursor = 'pointer' })
  map.on('mouseleave', 'park-dot', () => { map.getCanvas().style.cursor = '' })
}

let popup: maplibregl.Popup | null = null
let PopupClass: typeof maplibregl.Popup

function describe(c: Carpark) {
  const r = parkingState.readings.get(c.pid)
  if (r?.free == null) return { main: 'no data', sub: r ? `feed says: ${r.status}` : 'not in the feed right now' }
  return { main: `${r.free} free`, sub: `of ${c.capacity} public spaces${r.time ? ` · ${timeFmt.format(r.time)}` : ''}` }
}

function showPopup(map: maplibregl.Map, pid: string) {
  const c = carparks.find((x) => x.pid === pid)
  if (!c) return
  const d = describe(c)
  const el = document.createElement('div')
  el.className = 'pop'
  const h = document.createElement('strong'); h.textContent = c.name
  const a = document.createElement('span'); a.textContent = c.address
  const m = document.createElement('b'); m.textContent = d.main
  m.style.color = COLOURS[stateOf(c, parkingState.readings.get(c.pid))]
  const s = document.createElement('span'); s.textContent = d.sub
  el.append(h, a, m, s)
  popup?.remove()
  popup = new PopupClass({ closeButton: true, offset: 14, className: 'twin-pop' }).setLngLat(c.lngLat as [number, number]).setDOMContent(el).addTo(map)
}

function renderPanel(map: maplibregl.Map) {
  const box = document.querySelector<HTMLElement>('li[data-layer="parking"] .live')
  if (!box) return
  const k1 = carparks.filter((c) => c.k1)
  let free = 0, cap = 0, known = 0
  for (const c of k1) { const r = parkingState.readings.get(c.pid); if (r?.free != null) { free += r.free; cap += c.capacity; known++ } }
  const summary = box.querySelector('.sum') ?? box.appendChild(Object.assign(document.createElement('div'), { className: 'sum' }))
  const when = parkingState.lastOk ? timeFmt.format(parkingState.lastOk) : '--:--'
  summary.innerHTML = ''
  const big = document.createElement('span'); big.className = 'big'; big.textContent = known ? String(free) : 'no data'
  const of = document.createElement('span'); of.className = 'of'
  of.textContent = known ? `free of ${cap} in ${known} of ${k1.length} Kreis 1 car parks` : `Kreis 1 car parks`
  const t = document.createElement('span'); t.className = 'when' + (parkingState.failed ? ' bad' : '')
  t.textContent = parkingState.failed ? `feed unreachable · showing ${when}` : `live · feed read ${when}`
  summary.append(big, of, t)
  if (!box.querySelector('.legend')) {
    const key = document.createElement('p'); key.className = 'legend'
    key.innerHTML = '<i class="ring" style="border-color:#34d399"></i>room <i class="ring" style="border-color:#fbbf24"></i>filling up <i class="ring" style="border-color:#f87171"></i>nearly full · ring, number is free spaces'
    box.append(key)
  }

  const ul = box.querySelector('ul') ?? box.appendChild(Object.assign(document.createElement('ul'), { className: 'parks' }))
  ul.innerHTML = ''
  for (const c of [...k1].sort((a, b) => (parkingState.readings.get(b.pid)?.free ?? -1) - (parkingState.readings.get(a.pid)?.free ?? -1))) {
    const r = parkingState.readings.get(c.pid)
    const state = stateOf(c, r)
    const li = document.createElement('li')
    const b = document.createElement('button'); b.type = 'button'; b.dataset.pid = c.pid
    const name = document.createElement('span'); name.className = 'n'; name.textContent = c.name
    const val = document.createElement('span'); val.className = 'v'; val.style.color = COLOURS[state]
    val.textContent = r?.free != null ? `${r.free} / ${c.capacity}` : 'no data'
    const bar = document.createElement('span'); bar.className = 'bar'
    const fill = document.createElement('i')
    fill.style.width = r?.free != null && c.capacity ? `${Math.min(100, Math.round(100 * (1 - r.free / c.capacity)))}%` : '0%'
    fill.style.background = COLOURS[state]
    bar.append(fill)
    b.append(name, val, bar)
    b.addEventListener('click', () => {
      map.flyTo({ center: c.lngLat as [number, number], zoom: 17.2, pitch: 60, duration: 1800, essential: true })
      map.once('moveend', () => showPopup(map, c.pid))
    })
    li.append(b)
    ul.append(li)
  }
}

async function read(map: maplibregl.Map) {
  try {
    const res = await fetch(FEED, { cache: 'no-store' })
    if (!res.ok) throw new Error(`feed ${res.status}`)
    parkingState.readings = parseFeed(await res.text())
    parkingState.lastOk = new Date()
    parkingState.failed = false
  } catch {
    parkingState.failed = true
  }
  parkingState.reads++
  ;(map.getSource('parking') as maplibregl.GeoJSONSource | undefined)?.setData(geojson())
  renderPanel(map)
}

export function setParkingVisible(map: maplibregl.Map, on: boolean) {
  for (const id of ['park-halo', 'park-dot', 'park-label']) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none')
  if (!on) popup?.remove()
}

export function startParking(map: maplibregl.Map, Popup: typeof maplibregl.Popup) {
  PopupClass = Popup
  addParkingLayers(map)
  void read(map)
  const timer = setInterval(() => void read(map), EVERY_MS)
  return { tick: () => read(map), stop: () => clearInterval(timer) }
}
