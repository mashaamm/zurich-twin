import * as maplibregl from 'maplibre-gl'
import type { StyleSpecification, LayerSpecification, ExpressionSpecification } from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
// The page is one file, so the map worker travels inside it and starts from a blob.
import workerSource from 'maplibre-gl/dist/maplibre-gl-worker.mjs?raw'
maplibregl.setWorkerUrl(URL.createObjectURL(new Blob([workerSource], { type: 'text/javascript' })))
import kreis1 from './data/kreis1.json'
import kreis1Simple from './data/kreis1-simple.json'
import { SOURCES, LAYERS } from './sources'
import { startParking, setParkingVisible, parkingState } from './parking'
import { startTransit, setTransitVisible, transitState, locate } from './transit'
import { startFlow, setFlowVisible, flowState } from './flow'

const STYLE_URL = 'https://vectortiles.geo.admin.ch/styles/ch.swisstopo.lightbasemap.vt/style.json'
const BASE = 'base_v1.0.0'

type Place = { id: string; name: string; center?: [number, number]; zoom?: number; bearing?: number; pitch?: number }
const PLACES: Place[] = [
  { id: 'district', name: 'Whole district' },
  { id: 'hb', name: 'Hauptbahnhof', center: [8.5402, 47.3779], zoom: 16.6, bearing: -20, pitch: 60 },
  { id: 'bahnhofstrasse', name: 'Bahnhofstrasse', center: [8.5392, 47.3712], zoom: 16.8, bearing: 160, pitch: 65 },
  { id: 'lindenhof', name: 'Lindenhof', center: [8.5410, 47.3730], zoom: 17.2, bearing: 70, pitch: 62 },
  { id: 'buerkliplatz', name: 'Bürkliplatz', center: [8.5413, 47.3667], zoom: 16.6, bearing: 10, pitch: 60 },
]

const ring = kreis1.features[0].geometry.coordinates[0] as [number, number][]
const bounds = ring.reduce((b, p) => b.extend(p), new maplibregl.LngLatBounds(ring[0], ring[0]))

// The swisstopo building tiles carry no ids, so Kreis 1 is picked by distance to its outline.
const inK1: ExpressionSpecification = ['<', ['distance', kreis1Simple as never], 1]
const outK1: ExpressionSpecification = ['>=', ['distance', kreis1Simple as never], 1]

const DROP = /hillshade|scree|contour|hachure|spot_elevation|peaks|hazard|area_name|aerodrome|glacier|massif|pattern_landcover|^building|poi_rank2|via_ferrata|place_city|place_country/

function darken(style: StyleSpecification): StyleSpecification {
  const layers: LayerSpecification[] = []
  for (const l of style.layers) {
    if (DROP.test(l.id)) continue
    const p = ((l as { paint?: Record<string, unknown> }).paint ??= {})
    const id = l.id
    if (l.type === 'background') p['background-color'] = '#070b14'
    else if (l.type === 'fill') {
      delete p['fill-pattern']
      if (/water/.test(id)) { p['fill-color'] = '#0d2033'; p['fill-opacity'] = 1 }
      else if (/park/.test(id)) { p['fill-color'] = '#0c1a1c'; p['fill-opacity'] = 1 }
      else { p['fill-color'] = '#0b111d'; p['fill-opacity'] = 0.9 }
      delete p['fill-outline-color']
    } else if (l.type === 'line') {
      delete p['line-pattern']
      if (/water/.test(id)) p['line-color'] = '#12304c'
      else if (/casing|outline/.test(id)) p['line-color'] = '#0a1020'
      else if (/public_transport/.test(id)) p['line-color'] = '#2a4168'
      else if (/boundary/.test(id)) p['line-color'] = '#2a3550'
      else if (/path|pedestrian|footway/.test(id)) p['line-color'] = '#1a2438'
      else p['line-color'] = '#212d44'
    } else if (l.type === 'symbol') {
      p['text-color'] = /water/.test(id) ? '#4f7aa3' : '#8fa3bf'
      p['text-halo-color'] = '#070b14'
      p['text-halo-width'] = 1.4
      p['icon-opacity'] = 0.55
    }
    layers.push(l)
  }
  // Labels sit above the buildings, so split the list where symbols start.
  const firstSymbol = layers.findIndex((l) => l.type === 'symbol')
  const buildings: LayerSpecification[] = [
    {
      id: 'bldg-out', type: 'fill-extrusion', source: BASE, 'source-layer': 'building', minzoom: 12, filter: outK1,
      paint: {
        'fill-extrusion-color': '#1a2335',
        'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 0],
        'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
        'fill-extrusion-opacity': 0.92,
      },
    },
    {
      id: 'bldg-k1', type: 'fill-extrusion', source: BASE, 'source-layer': 'building', minzoom: 12, filter: inK1,
      paint: {
        'fill-extrusion-color': ['interpolate', ['linear'], ['coalesce', ['get', 'render_height'], 0], 0, '#3d5a80', 12, '#6b93c4', 25, '#a9cdf0', 45, '#e6f4ff'],
        'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 0],
        'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
        'fill-extrusion-opacity': 0.96,
        'fill-extrusion-vertical-gradient': true,
      },
    },
  ]
  return { ...style, layers: [...layers.slice(0, firstSymbol), ...buildings, ...layers.slice(firstSymbol)] }
}

function addKreis1(map: maplibregl.Map) {
  map.addSource('kreis1', { type: 'geojson', data: kreis1 as never })
  const before = 'bldg-out'
  map.addLayer({ id: 'k1-tint', type: 'fill', source: 'kreis1', paint: { 'fill-color': '#5eead4', 'fill-opacity': 0.05 } }, before)
  map.addLayer({ id: 'k1-glow', type: 'line', source: 'kreis1', paint: { 'line-color': '#5eead4', 'line-width': 14, 'line-blur': 12, 'line-opacity': 0.35 } }, before)
  map.addLayer({ id: 'k1-edge', type: 'line', source: 'kreis1', paint: { 'line-color': '#5eead4', 'line-width': 2, 'line-opacity': 0.95 } })
}

function districtCamera(map: maplibregl.Map) {
  const phone = window.innerWidth <= 760
  const padding = phone ? { top: 80, bottom: 220, left: 0, right: 0 } : { top: 70, bottom: 10, left: 10, right: 400 }
  const cam = map.cameraForBounds(bounds, { padding, bearing: phone ? 62 : -28, pitch: 55 })
  // Buildings come in at zoom 12, so never frame the district from further out.
  if (cam && typeof cam.zoom === 'number') cam.zoom = Math.max(cam.zoom + (phone ? 0.1 : 0.2), 13.2)
  return cam
}

function flyTo(map: maplibregl.Map, id: string) {
  const place = PLACES.find((p) => p.id === id)
  if (!place) return
  if (place.center) map.flyTo({ center: place.center, zoom: place.zoom, bearing: place.bearing, pitch: place.pitch, duration: 2200, essential: true })
  else { const cam = districtCamera(map); if (cam) map.flyTo({ ...cam, duration: 2200, essential: true }) }
  for (const b of document.querySelectorAll<HTMLButtonElement>('#places button')) b.setAttribute('aria-pressed', String(b.dataset.id === id))
}

function buildDashboard(map: maplibregl.Map) {
  const places = document.getElementById('places')!
  for (const p of PLACES) {
    const b = document.createElement('button')
    b.type = 'button'; b.textContent = p.name; b.dataset.id = p.id
    b.setAttribute('aria-pressed', String(p.id === 'district'))
    b.addEventListener('click', () => flyTo(map, p.id))
    places.append(b)
  }
  const byId = Object.fromEntries(SOURCES.map((s) => [s.id, s]))
  const list = document.getElementById('layers')!
  for (const l of LAYERS) {
    const li = document.createElement('li')
    li.dataset.layer = l.id
    const src = l.sources.map((id) => `${byId[id].owner}: ${byId[id].name}`).join(' + ')
    li.innerHTML = l.live
      ? `<strong></strong><button type="button" class="switch" role="switch" aria-checked="true" aria-label="Show ${l.name} on the map"><i></i></button><p></p><span class="src"></span><div class="live"></div>`
      : `<strong></strong><span class="badge">Stage ${l.stage}</span><p></p><span class="src"></span>`
    if (l.live) li.classList.add('on')
    li.querySelector('strong')!.textContent = l.name
    li.querySelector('p')!.textContent = l.what
    li.querySelector('.src')!.textContent = `Source: ${src}`
    list.append(li)
    li.querySelector('.switch')?.addEventListener('click', (e) => {
      const b = e.currentTarget as HTMLButtonElement
      const on = b.getAttribute('aria-checked') !== 'true'
      b.setAttribute('aria-checked', String(on))
      li.classList.toggle('on', on)
      if (l.id === 'parking') setParkingVisible(map, on)
      if (l.id === 'transport') setTransitVisible(map, on)
      if (l.id === 'people') setFlowVisible(on)
    })
  }
  const ul = document.getElementById('sources')!
  for (const s of SOURCES) {
    const li = document.createElement('li')
    const a = document.createElement('a')
    a.href = s.url; a.target = '_blank'; a.rel = 'noopener'; a.textContent = s.name
    const meta = document.createElement('span')
    meta.textContent = `${s.owner} · updates ${s.updates} · ${s.use}`
    li.append(a, meta)
    ul.append(li)
  }
  const about = document.getElementById('about') as HTMLDialogElement
  document.getElementById('about-open')!.addEventListener('click', () => about.showModal())
  document.getElementById('about-close')!.addEventListener('click', () => about.close())
  about.addEventListener('click', (e) => { if (e.target === about) about.close() })

  const dash = document.getElementById('dash')!
  const handle = document.getElementById('sheet-handle')!
  handle.addEventListener('click', () => {
    const open = dash.classList.toggle('open')
    handle.setAttribute('aria-expanded', String(open))
  })
}

function startClock() {
  const fmt = new Intl.DateTimeFormat('de-CH', { timeZone: 'Europe/Zurich', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
  const el = document.getElementById('clock')!
  const tick = () => { el.textContent = fmt.format(new Date()) }
  tick()
  setInterval(tick, 1000)
}

let parking: ReturnType<typeof startParking> | null = null
let transit: ReturnType<typeof startTransit> | null = null
let flow: ReturnType<typeof startFlow> | null = null

/** Point in the Kreis 1 polygon (ray casting on the full outline). */
function inKreis1([x, y]: [number, number]) {
  let hit = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit
  }
  return hit
}

async function main() {
  startClock()
  const style = darken(await (await fetch(STYLE_URL)).json())
  const map = new maplibregl.Map({
    container: 'map',
    style,
    bounds,
    fitBoundsOptions: { padding: 40 },
    pitch: 55,
    bearing: -28,
    maxPitch: 80,
    minZoom: 12,
    maxBounds: [[8.44, 47.33], [8.64, 47.42]],
    attributionControl: { compact: true, customAttribution: '© swisstopo · Stadt Zürich open data' },
  })
  map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right')
  buildDashboard(map)
  map.on('load', () => {
    addKreis1(map)
    map.setLight({ anchor: 'map', position: [1.4, 200, 35], color: '#dbe8ff', intensity: 0.45 })
    try { map.setSky({ 'sky-color': '#0b1424', 'horizon-color': '#16263f', 'fog-color': '#070b14', 'sky-horizon-blend': 0.6, 'horizon-fog-blend': 0.5, 'fog-ground-blend': 0.4 }) } catch { /* older engines have no sky */ }
    const cam = districtCamera(map)
    if (cam) map.jumpTo(cam)
    parking = startParking(map, maplibregl.Popup)
    transit = startTransit(map, maplibregl.Popup, inKreis1)
    flow = startFlow(map, maplibregl.Popup)
    ;(window as unknown as { __twinReady: boolean }).__twinReady = true
  })
  // Hooks for the browser checks in scripts/shot.ts.
  Object.assign(window, {
    __twin: {
      map,
      places: PLACES,
      flyTo: (id: string) => flyTo(map, id),
      k1Bounds: bounds.toArray(),
      k1Ring: ring,
      parking: { state: parkingState, tick: () => parking?.tick() },
      flow: { state: flowState, api: () => flow },
      transit: { state: transitState, tick: () => transit?.tick(), step: () => transit?.step(), locate, inKreis1 },
    },
  })
}

main().catch((e) => {
  console.error(e)
  document.body.insertAdjacentHTML('beforeend', '<p style="position:fixed;bottom:16px;left:16px;color:#fca5a5">The map could not load. Check your connection and reload.</p>')
})
