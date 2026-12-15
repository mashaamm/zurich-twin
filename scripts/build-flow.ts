// Writes src/data/flow.json: the usual people per hour in Kreis 1, by hour of day, for weekdays,
// Saturdays and Sundays, from the last 12 months of open counts:
//  - hystreet laser counts on 4 streets (hourly, verified rows only)
//  - automatic bike counters inside Kreis 1 with data for most of the window (15 minute values)
// Raw files are cached in .cache/ (not committed). Usage: bun scripts/build-flow.ts [--refresh]
import { mkdirSync, existsSync } from 'node:fs'

const CACHE = '.cache'
mkdirSync(CACHE, { recursive: true })
const B = 'https://data.stadt-zuerich.ch/dataset'
const FILES = {
  hy: `${B}/hystreet_fussgaengerfrequenzen/download/hystreet_fussgaengerfrequenzen_seit2021.csv`,
  loc: `${B}/hystreet_fussgaengerfrequenzen/download/hystreet_locations.json`,
  bike2025: `${B}/ted_taz_verkehrszaehlungen_werte_fussgaenger_velo/download/2025_verkehrszaehlungen_werte_fussgaenger_velo.csv`,
  bike2026: `${B}/ted_taz_verkehrszaehlungen_werte_fussgaenger_velo/download/2026_verkehrszaehlungen_werte_fussgaenger_velo.csv`,
  sites: 'https://www.ogd.stadt-zuerich.ch/wfs/geoportal/Standorte_der_automatischen_Fuss__und_Velozaehlungen?SERVICE=WFS&VERSION=1.1.0&REQUEST=GetFeature&TYPENAME=view_eco_standorte&OUTPUTFORMAT=application/vnd.geo%2Bjson&SRSNAME=EPSG:4326',
}
async function get(key: keyof typeof FILES) {
  const path = `${CACHE}/${key}`
  if (!existsSync(path) || process.argv.includes('--refresh')) {
    const res = await fetch(FILES[key], { redirect: 'follow' })
    if (!res.ok) throw new Error(`${key}: ${res.status}`)
    await Bun.write(path, await res.arrayBuffer())
  }
  return Bun.file(path).text()
}

export type DayType = 'weekday' | 'saturday' | 'sunday'
const DAYS: DayType[] = ['weekday', 'saturday', 'sunday']
const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Zurich', weekday: 'short', hour: '2-digit', year: 'numeric', month: '2-digit', day: '2-digit', hour12: false })
/** Local Zurich day type, hour and date for an instant. */
export function local(ms: number) {
  const p = Object.fromEntries(parts.formatToParts(new Date(ms)).map((x) => [x.type, x.value]))
  const dayType: DayType = p.weekday === 'Sat' ? 'saturday' : p.weekday === 'Sun' ? 'sunday' : 'weekday'
  return { dayType, hour: Number(p.hour) % 24, date: `${p.year}-${p.month}-${p.day}` }
}

// Window: the last 12 full months before today (Zurich).
const today = local(Date.now()).date
const end = Date.parse(`${today}T00:00:00+01:00`)
const start = end - 365 * 86_400_000

type Acc = Record<DayType, { sum: number[]; days: number[] }>
const acc = (): Acc => Object.fromEntries(DAYS.map((d) => [d, { sum: Array(24).fill(0), days: Array(24).fill(0) }])) as Acc
const mean = (a: Acc) => Object.fromEntries(DAYS.map((d) => [d, a[d].sum.map((s, h) => (a[d].days[h] ? Math.round(s / a[d].days[h]) : null))])) as Record<DayType, (number | null)[]>

// ---- streets (hystreet) -------------------------------------------------------------
const loc = JSON.parse(await get('loc')) as { features: { properties: { hystreet_location_id: number; name: string }; geometry: { coordinates: number[][][] } }[] }
const hy = (await get('hy')).split('\n')
const head = hy[0].split(',')
const col = (n: string) => head.indexOf(n)
const [cT, cId, cN, cU, cL, cR, cLl, cRl, cC] = ['timestamp', 'location_id', 'pedestrians_count', 'unverified', 'ltr_pedestrians_count', 'rtl_pedestrians_count', 'ltr_label', 'rtl_label', 'child_pedestrians_count'].map(col)
const streets = new Map<string, { acc: Acc; ltr: Acc; rtl: Acc; child: number; total: number; ltrLabel: string; rtlLabel: string; rows: number }>()
for (const line of hy.slice(1)) {
  const c = line.split(',')
  if (c.length < head.length || c[cU] === 'True') continue
  const ms = Date.parse(c[cT])
  if (!(ms >= start && ms < end)) continue
  const s = streets.get(c[cId]) ?? { acc: acc(), ltr: acc(), rtl: acc(), child: 0, total: 0, ltrLabel: c[cLl], rtlLabel: c[cRl], rows: 0 }
  streets.set(c[cId], s)
  const { dayType, hour } = local(ms)
  const n = Number(c[cN])
  s.acc[dayType].sum[hour] += n; s.acc[dayType].days[hour]++
  s.ltr[dayType].sum[hour] += Number(c[cL]); s.ltr[dayType].days[hour]++
  s.rtl[dayType].sum[hour] += Number(c[cR]); s.rtl[dayType].days[hour]++
  s.child += Number(c[cC]) || 0; s.total += n; s.rows++
}
const streetOut = loc.features.map((f) => {
  const id = String(f.properties.hystreet_location_id)
  const s = streets.get(id)!
  return {
    id, name: f.properties.name, kind: 'street' as const,
    polygon: f.geometry.coordinates[0].map(([x, y]) => [+x.toFixed(6), +y.toFixed(6)]),
    usual: mean(s.acc), towards: { [s.ltrLabel]: mean(s.ltr), [s.rtlLabel]: mean(s.rtl) },
    childShare: +(s.child / Math.max(1, s.total)).toFixed(3), hoursUsed: s.rows,
  }
})

// ---- bike counters inside Kreis 1 -------------------------------------------------
const ring: [number, number][] = (await Bun.file('src/data/kreis1.json').json()).features[0].geometry.coordinates[0]
function inside([x, y]: [number, number]) {
  let hit = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit
  }
  return hit
}
type Site = { properties: { id1: number; bezeichnung: string; richtung_in: string | null; richtung_out: string | null; velo: number }; geometry: { coordinates: [number, number] } }
const sites = (JSON.parse(await get('sites')) as { features: Site[] }).features.filter((f) => f.properties.velo && inside(f.geometry.coordinates))
// The bike files give local wall time ("2025-07-01T08:15"), so hour and day come straight from the text.
const fromDate = new Date(start).toISOString().slice(0, 10), toDate = today
const dayTypeOf = (date: string): DayType => { const w = new Date(`${date}T12:00:00Z`).getUTCDay(); return w === 6 ? 'saturday' : w === 0 ? 'sunday' : 'weekday' }
const bikeHours = new Map<string, Map<string, { n: number; i: number; o: number }>>()
for (const key of ['bike2025', 'bike2026'] as const) {
  const rows = (await get(key)).split('\n')
  const h = rows[0].split(',')
  const [cS, cD, cVi, cVo] = ['FK_STANDORT', 'DATUM', 'VELO_IN', 'VELO_OUT'].map((n) => h.indexOf(n))
  for (const line of rows.slice(1)) {
    const c = line.split(',')
    if (!c[cS] || (c[cVi] === '' && c[cVo] === '')) continue
    if (!sites.some((s) => String(s.properties.id1) === c[cS])) continue
    const date = c[cD].slice(0, 10)
    if (date < fromDate || date >= toDate) continue
    const hourKey = c[cD].slice(0, 13)
    const m = bikeHours.get(c[cS]) ?? new Map()
    bikeHours.set(c[cS], m)
    const v = m.get(hourKey) ?? { n: 0, i: 0, o: 0 }
    v.i += Number(c[cVi]) || 0; v.o += Number(c[cVo]) || 0; v.n++
    m.set(hourKey, v)
  }
}
const bikeOut = sites.flatMap((s) => {
  const id = String(s.properties.id1)
  const hours = bikeHours.get(id)
  const full = hours ? [...hours.values()].filter((v) => v.n === 4).length : 0
  const coverage = full / (365 * 24)
  if (coverage < 0.8) { console.log(`skip bike counter ${id} ${s.properties.bezeichnung}: ${(coverage * 100).toFixed(0)}% of hours in the window`); return [] }
  const a = acc(), ai = acc(), ao = acc()
  for (const [key, v] of hours!) {
    if (v.n !== 4) continue
    const dayType = dayTypeOf(key.slice(0, 10)), hour = Number(key.slice(11, 13))
    a[dayType].sum[hour] += v.i + v.o; a[dayType].days[hour]++
    ai[dayType].sum[hour] += v.i; ai[dayType].days[hour]++
    ao[dayType].sum[hour] += v.o; ao[dayType].days[hour]++
  }
  const towards: Record<string, Record<DayType, (number | null)[]>> = {}
  towards[s.properties.richtung_in ?? 'one direction'] = mean(ai)
  towards[s.properties.richtung_out ?? 'the other direction'] = mean(ao)
  return [{ id, name: s.properties.bezeichnung, kind: 'bike' as const, point: s.geometry.coordinates, usual: mean(a), towards, coverage: +coverage.toFixed(3) }]
})

const out = { window: { from: new Date(start).toISOString().slice(0, 10), to: new Date(end - 1).toISOString().slice(0, 10) }, built: today, places: [...streetOut, ...bikeOut] }
await Bun.write('src/data/flow.json', JSON.stringify(out))
for (const p of out.places) {
  const u = p.usual
  const peak = (d: DayType) => { const a = u[d]; const m = Math.max(...a.map((x) => x ?? 0)); return `${a.indexOf(m)}:00 ${m}` }
  console.log(`${p.kind} ${p.id} ${p.name}: weekday peak ${peak('weekday')}, Saturday ${peak('saturday')}, Sunday ${peak('sunday')}`)
}
console.log(`window ${out.window.from} to ${out.window.to}; ${(JSON.stringify(out).length / 1024).toFixed(0)} KB`)
