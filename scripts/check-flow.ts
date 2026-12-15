// C22: checks src/data/flow.json against the raw cached CSV, recomputed here independently.
// Usage: bun scripts/check-flow.ts  (run bun scripts/build-flow.ts first)
const flow = await Bun.file('src/data/flow.json').json()
const streets = flow.places.filter((p: { kind: string }) => p.kind === 'street')
const bikes = flow.places.filter((p: { kind: string }) => p.kind === 'bike')
const shape = flow.places.every((p: { usual: Record<string, unknown[]> }) => ['weekday', 'saturday', 'sunday'].every((d) => p.usual[d].length === 24))
// Recompute Bahnhofstrasse (Mitte) on Saturdays at 15:00 Zurich time from the raw file.
const rows = (await Bun.file('.cache/hy').text()).split('\n')
const h = rows[0].split(',')
const from = Date.parse(`${flow.window.from}T00:00:00Z`) - 3_600_000, to = Date.parse(`${flow.built}T00:00:00+01:00`)
let sum = 0, n = 0
for (const line of rows.slice(1)) {
  const c = line.split(',')
  if (c[h.indexOf('location_id')] !== '329' || c[h.indexOf('unverified')] === 'True') continue
  const ms = Date.parse(c[h.indexOf('timestamp')])
  if (ms < Date.parse(`${flow.built}T00:00:00+01:00`) - 365 * 86_400_000 || ms >= to) continue
  const d = new Date(ms)
  const local = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Zurich', weekday: 'short', hour: '2-digit', hour12: false }).formatToParts(d)
  const wd = local.find((x) => x.type === 'weekday')!.value, hr = Number(local.find((x) => x.type === 'hour')!.value) % 24
  if (wd === 'Sat' && hr === 15) { sum += Number(c[h.indexOf('pedestrians_count')]); n++ }
}
void from
const mine = Math.round(sum / n)
const built = streets.find((p: { id: string }) => p.id === '329').usual.saturday[15]
console.log(JSON.stringify({ streets: streets.length, bikes: bikes.length, shape24x3: shape, recomputed329Sat15: mine, built329Sat15: built, saturdaysUsed: n, equal: mine === built }))

export {}
