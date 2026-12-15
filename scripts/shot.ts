// Opens the built page (or a URL) in Google Chrome, checks the stage 1 claims in ISA.md,
// saves screenshots to shots/ and prints a JSON report.
// Usage: bun scripts/shot.ts [url] [--headed]
import { chromium, type Page } from 'playwright-core'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'

const CHROME = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const arg = process.argv.slice(2).find((a) => !a.startsWith('--'))
// Local runs serve dist over http inside this process (file:// blocks the map tiles); it stops when the run ends.
const server = arg ? null : Bun.serve({ port: 0, fetch: () => new Response(Bun.file(resolve('dist/index.html'))) })
const url = arg ?? `http://localhost:${server!.port}/`
const tag = arg ? 'live' : 'local'
const out = resolve('shots')
mkdirSync(out, { recursive: true })

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: !process.argv.includes('--headed'),
  args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=metal'],
})
const ev = <T>(page: Page, js: string) => page.evaluate(js) as Promise<T>
const settle = (page: Page) => page.waitForFunction('window.__twin.map.loaded() && window.__twin.map.areTilesLoaded() && !window.__twin.map.isMoving()', null, { timeout: 45000 }).then(() => page.waitForTimeout(600))
const report: Record<string, unknown> = { url }

const FEED = 'https://www.pls-zh.ch/plsFeed/rss'
/** Puts the phone bottom sheet in the wanted state, whatever it was before. */
async function sheet(page: Page, phone: boolean, open: boolean) {
  if (!phone) return
  const isOpen = await page.$eval('#dash', (d) => d.classList.contains('open'))
  if (isOpen !== open) { await page.click('#sheet-handle'); await page.waitForTimeout(500) }
}
const markers = (page: Page) => ev<Record<string, string>>(page, `(async () => { const o = {}; const d = await window.__twin.map.getSource('parking').getData(); for (const f of d.features) o[f.properties.pid] = f.properties.label; return o })()`)

// Stage 2: live parking (C12 to C16, A3).
async function parkingChecks(page: Page, name: string, phone: boolean, r: Record<string, unknown>, errCount: () => number) {
  await page.waitForFunction('window.__twin.parking.state.reads > 0', null, { timeout: 20000 })
  // C12: all 34 car parks are on the map
  const xml = await (await fetch(FEED)).text()
  await ev(page, 'window.__twin.parking.tick()')
  const m1 = await markers(page)
  r.C12 = { markers: Object.keys(m1).length }
  // C13: marker numbers equal the feed as read by the page, and the page's reading equals a feed read from here
  const mine: Record<string, string> = {}
  for (const m of xml.matchAll(/pid=([^<&]+)<\/link>\s*<description>([^<]*)</g)) { const [s, f] = m[2].split('/').map((x) => x.trim()); mine[m[1]] = s === 'open' && f !== '' && !isNaN(+f) ? f : '?' }
  const diff = Object.entries(m1).filter(([pid, label]) => mine[pid] !== undefined && mine[pid] !== label)
  r.C13 = { compared: Object.keys(m1).filter((p) => mine[p] !== undefined).length, differing: diff.length, note: diff.length ? 'feed may have updated between reads' : 'equal', colours: await ev(page, `window.__twin.map.getSource('parking').getData().then(d => [...new Set(d.features.map(f => f.properties.state))])`) }
  // C14: summary equals the sum over the Kreis 1 rows
  const rows = await page.$$eval('li[data-layer="parking"] .parks .v', (v) => v.map((x) => x.textContent ?? ''))
  const sumRows = rows.reduce((a, t) => a + (/^\d+/.test(t) ? parseInt(t) : 0), 0)
  const big = await page.locator('li[data-layer="parking"] .sum .big').textContent()
  r.C14 = { switchOn: await page.getAttribute('li[data-layer="parking"] .switch', 'aria-checked'), big, sumRows, equal: String(sumRows) === big, when: await page.locator('li[data-layer="parking"] .sum .when').textContent() }
  // C15: seven rows, clicking one flies to it
  await sheet(page, phone, true)
  await page.locator('li[data-layer="parking"]').scrollIntoViewIfNeeded()
  await page.screenshot({ path: `${out}/${tag}-${name}-5-parking-panel.png` })
  const first = page.locator('li[data-layer="parking"] .parks button').first()
  const pid = await first.getAttribute('data-pid')
  await first.click()
  await page.waitForTimeout(2400); await settle(page)
  const dist = await ev<number>(page, `(() => { const c = window.__twin.map.getCenter(); const f = window.__twin.map.querySourceFeatures('parking').find(f => f.properties.pid === '${pid}'); const p = f.geometry.coordinates; return Math.round(Math.hypot((c.lng - p[0]) * 75500, (c.lat - p[1]) * 111200)) })()`)
  r.C15 = { rows: rows.length, flewTo: pid, metresOff: dist, popup: await page.isVisible('.twin-pop') }
  await sheet(page, phone, false)
  await page.screenshot({ path: `${out}/${tag}-${name}-6-carpark.png` })
  // C16: a failed read keeps the last values and says so; the next good read recovers
  r.errorsBeforeForcedFailure = errCount()
  const reads0 = await ev<number>(page, 'window.__twin.parking.state.reads')
  await page.route(FEED + '*', (route) => route.abort())
  await ev(page, 'window.__twin.parking.tick()')
  const bad = { when: await page.locator('li[data-layer="parking"] .sum .when').textContent(), big: await page.locator('li[data-layer="parking"] .sum .big').textContent() }
  await page.unroute(FEED + '*')
  // A3: unknown and closed car parks show no number (feed rewritten for one tick)
  const k1 = await page.$$eval('li[data-layer="parking"] .parks button', (b) => b.map((x) => x.getAttribute('data-pid')!))
  const [u, c] = k1
  await page.route(FEED + '*', async (route) => {
    let body = xml
    body = body.replace(new RegExp(`(pid=${u}</link>\\s*<description>)[^<]*`), '$1???? / ???').replace(new RegExp(`(pid=${c}</link>\\s*<description>)[^<]*`), '$1closed /    0')
    await route.fulfill({ status: 200, contentType: 'application/xml', headers: { 'access-control-allow-origin': '*' }, body })
  })
  await ev(page, 'window.__twin.parking.tick()')
  const rowText = await page.$$eval('li[data-layer="parking"] .parks button', (b) => Object.fromEntries(b.map((x) => [x.getAttribute('data-pid'), x.querySelector('.v')?.textContent])))
  const m2 = await markers(page)
  r.A3 = { unknown: { pid: u, row: rowText[u], marker: m2[u] }, closed: { pid: c, row: rowText[c], marker: m2[c] }, pass: rowText[u] === 'no data' && rowText[c] === 'no data' && m2[u] === '?' && m2[c] === '?' }
  await page.unroute(FEED + '*')
  await ev(page, 'window.__twin.parking.tick()')
  r.C16 = { readsBefore: reads0, readsAfter: await ev<number>(page, 'window.__twin.parking.state.reads'), whileFailed: bad, recovered: await page.locator('li[data-layer="parking"] .sum .when').textContent(), interval: '60 s in code' }
}

// Stage 2b: trams and buses (C17 to C21, A4, A5).
const T = 'window.__twin.transit'
async function transitChecks(page: Page, name: string, phone: boolean, r: Record<string, unknown>) {
  await page.waitForFunction(`${T}.state.reads > 0`, null, { timeout: 30000 })
  // C17: one read asks 10 boards with a datetime 6 minutes back
  const urls: string[] = []
  const onReq = (q: { url(): string }) => { if (q.url().includes('transport.opendata.ch/v1/stationboard')) urls.push(q.url()) }
  page.on('request', onReq)
  await ev(page, `${T}.tick()`)
  page.off('request', onReq)
  const dt = urls.map((u) => new URL(u).searchParams.get('datetime'))
  const boardEntries = await ev<number>(page, `${T}.state.journeys.size`)
  r.C17 = { requests: urls.length, ids: new Set(urls.map((u) => new URL(u).searchParams.get('id'))).size, datetime: dt[0], journeysMerged: boardEntries }
  // C19 and A4: recompute every drawn vehicle from its own stop times
  await ev(page, `${T}.step()`)
  r.C19A4 = await ev(page, `(async () => {
    const now = Date.now(); const s = ${T}.state
    const d = await window.__twin.map.getSource('transit').getData()
    let worst = 0, bracket = 0, outside = 0
    for (const f of d.features) {
      const v = s.vehicles.find(x => x.id === f.properties.id); const a = v.from, b = v.next
      const dwell = now >= a.arr && now < a.dep, moving = now >= a.dep && now < b.arr
      if (dwell || moving) bracket++
      const share = dwell ? 0 : (now - a.dep) / (b.arr - a.dep)
      const ex = [a.lngLat[0] + (b.lngLat[0] - a.lngLat[0]) * share, a.lngLat[1] + (b.lngLat[1] - a.lngLat[1]) * share]
      const p = f.geometry.coordinates
      worst = Math.max(worst, Math.hypot((p[0] - ex[0]) * 75500, (p[1] - ex[1]) * 111200))
      if (!${T}.inKreis1(p)) outside++
    }
    return { drawn: d.features.length, worstMetres: +worst.toFixed(2), bracketing: bracket, outsideKreis1: outside }
  })()`)
  // C18: something moves between two samples 3 s apart
  const pos = () => ev<Record<string, number[]>>(page, `window.__twin.map.getSource('transit').getData().then(d => Object.fromEntries(d.features.map(f => [f.properties.id, f.geometry.coordinates])))`)
  const p1 = await pos(); await page.waitForTimeout(3000); const p2 = await pos()
  const moved = Object.keys(p1).filter((k) => p2[k] && (p1[k][0] !== p2[k][0] || p1[k][1] !== p2[k][1])).length
  r.C18 = { drawn: Object.keys(p2).length, movedIn3s: moved }
  // C20: labels, colours, popup
  r.C20 = await ev(page, `window.__twin.map.getSource('transit').getData().then(d => ({ labels: d.features.every(f => f.properties.line), colours: [...new Set(d.features.map(f => f.properties.colour))] }))`)
  // C21: panel equals the map; click the most late item
  await sheet(page, phone, true)
  await page.locator('li[data-layer="transport"]').scrollIntoViewIfNeeded()
  const big = await page.locator('li[data-layer="transport"] .sum .big').textContent()
  const drawnNow = await ev<number>(page, `${T}.state.vehicles.length`)
  await page.screenshot({ path: `${out}/${tag}-${name}-7-transit-panel.png` })
  const late = page.locator('li[data-layer="transport"] .late button').first()
  let fly: unknown = 'no late vehicle right now'
  let popupText = ''
  if (await late.count()) {
    const id = await late.getAttribute('data-id')
    const landed = ev(page, `new Promise(res => window.__twin.map.once('moveend', () => { const v = ${T}.state.journeys.get('${id}'); const p = v && ${T}.locate(v, Date.now()); if (!p) return res('vehicle left its known stops'); const c = window.__twin.map.getCenter(); res(Math.round(Math.hypot((c.lng - p.lngLat[0]) * 75500, (c.lat - p.lngLat[1]) * 111200))) }))`)
    await late.click()
    fly = await landed
    await page.waitForTimeout(400); await settle(page)
    popupText = (await page.locator('.twin-pop').first().textContent().catch(() => '')) ?? ''
    await sheet(page, phone, false)
    await page.screenshot({ path: `${out}/${tag}-${name}-8-vehicle.png` })
    await sheet(page, phone, true)
  }
  r.C21 = { big, drawnNow, equal: String(drawnNow) === big, flyMetres: fly, note: await page.locator('li[data-layer="transport"] .note').textContent() }
  r.C20 = { ...(r.C20 as object), popup: popupText }
  // A5: all boards fail; vehicles keep moving on known times and the row says so
  await page.route('**/transport.opendata.ch/**', (route) => route.abort())
  await ev(page, `${T}.tick()`)
  const q1 = await pos(); await page.waitForTimeout(2500); const q2 = await pos()
  r.A5 = { when: await page.locator('li[data-layer="transport"] .sum .when').textContent(), drawn: Object.keys(q2).length, moving: Object.keys(q1).filter((k) => q2[k] && q1[k][0] !== q2[k][0]).length }
  await page.unroute('**/transport.opendata.ch/**')
  await ev(page, `${T}.tick()`)
  r.A5recovered = await page.locator('li[data-layer="transport"] .sum .when').textContent()
  await sheet(page, phone, false)
}

// People flow (C23 to C27, A6, A7).
const FL = 'window.__twin.flow'
async function flowChecks(page: Page, name: string, phone: boolean, r: Record<string, unknown>) {
  const P = 'li[data-layer="people"]'
  // C24 (initial): day type and hour equal Zurich now
  const z = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Zurich', weekday: 'short', hour: '2-digit', hour12: false }).formatToParts(new Date()).map((x) => [x.type, x.value]))
  const zDay = z.weekday === 'Sat' ? 'saturday' : z.weekday === 'Sun' ? 'sunday' : 'weekday'
  const init = await ev<{ dayType: string; hour: number }>(page, `({ dayType: ${FL}.state.dayType, hour: ${FL}.state.hour })`)
  await sheet(page, phone, true)
  await page.locator(P).scrollIntoViewIfNeeded()
  // C24: chips and slider drive the state
  await page.click(`${P} [data-day="saturday"]`)
  await page.locator(`${P} input[type=range]`).fill('15')
  await page.waitForTimeout(300)
  const after = await ev<{ dayType: string; hour: number }>(page, `({ dayType: ${FL}.state.dayType, hour: ${FL}.state.hour })`)
  await page.click(`${P} .play`); await page.waitForTimeout(2000)
  const played = await ev<number>(page, `${FL}.state.hour`)
  await page.click(`${P} .play`)
  await page.locator(`${P} input[type=range]`).fill('15'); await page.waitForTimeout(300)
  r.C24 = { initial: init, zurichNow: { dayType: zDay, hour: Number(z.hour) % 24 }, initialMatches: init.dayType === zDay && init.hour === Number(z.hour) % 24, afterChipAndSlider: after, hourAfterPlaying2s: played, playAdvanced: played !== 15 }
  // C23 and A7: map values and heights equal the data
  r.C23 = await ev(page, `(async () => {
    const d = await window.__twin.map.getSource('flow').getData(); const places = ${FL}.api().places
    const bad = d.features.filter(f => { const p = places.find(x => x.id === f.properties.id); const v = p.usual.saturday[15] ?? 0; return f.properties.value !== v || Math.abs(f.properties.height - (4 + v / 100)) > 1e-9 })
    return { features: d.features.length, layers: ['flow-street', 'flow-bike'].every(id => window.__twin.map.getLayer(id)), mismatches: bad.length, street329: d.features.find(f => f.properties.id === '329').properties }
  })()`)
  // C25 and A7: panel numbers
  const panel = await page.evaluate((sel) => {
    const box = document.querySelector(sel + ' .live')!
    return {
      big: box.querySelector('.sum .big')?.textContent, peak: box.querySelector('.peak')?.textContent,
      bars: box.querySelectorAll('.flowchart .bar').length, on: [...box.querySelectorAll('.flowchart .bar.on')].map((b) => (b as SVGElement).dataset.hour),
      rows: [...box.querySelectorAll('.flowlist button')].map((b) => [(b as HTMLElement).dataset.id, b.querySelector('.v')?.textContent]),
      note: box.querySelector('.note')?.textContent, latest: box.querySelector('.latestnote')?.textContent,
    }
  }, P)
  const expect = await ev<{ total: number; peakH: number; peakV: number; rows: Record<string, number> }>(page, `(() => { const ps = ${FL}.api().places; const st = ps.filter(p => p.kind === 'street'); const tot = h => st.reduce((a, p) => a + (p.usual.saturday[h] ?? 0), 0); const all = Array.from({ length: 24 }, (_, h) => tot(h)); const m = Math.max(...all); return { total: tot(15), peakH: all.indexOf(m), peakV: m, rows: Object.fromEntries(ps.map(p => [p.id, p.usual.saturday[15] ?? 0])) } })()`)
  const num = (t?: string | null) => Number((t ?? '').replace(/[^0-9]/g, ''))
  r.C25 = { big: panel.big, expected: expect.total, bigOk: num(panel.big) === expect.total, peak: panel.peak, peakOk: (panel.peak ?? '').includes(String(expect.peakH).padStart(2, '0') + ':00') && num((panel.peak ?? '').split('with')[1]) === expect.peakV, bars: panel.bars, marked: panel.on }
  r.A7 = { rowsMatch: panel.rows.every(([id, v]) => num(v) === expect.rows[id!]), rows: panel.rows.length }
  r.A6 = { note: panel.note, ok: /4 streets/.test(panel.note ?? '') && /no open count/.test(panel.note ?? '') }
  await page.screenshot({ path: `${out}/${tag}-${name}-9-flow-panel.png` })
  // C26: latest full day read live, drawn when its day type is chosen
  const urls: string[] = []
  const onReq = (q: { url(): string }) => { if (q.url().includes('datastore_search')) urls.push(q.url()) }
  page.on('request', onReq)
  await ev(page, `${FL}.api().readLatest()`)
  page.off('request', onReq)
  const latest = await ev<{ date: string; dayType: string; total: number[] } | null>(page, `${FL}.state.latest`)
  if (latest) await page.click(`${P} [data-day="${latest.dayType}"]`)
  await page.waitForTimeout(300)
  const line = await page.evaluate((sel) => { const pl = document.querySelector(sel + ' .flowchart .latest'); return pl ? pl.getAttribute('points')!.trim().split(/\s+/).length : 0 }, P)
  r.C26 = { requests: urls.length, date: latest?.date, dayType: latest?.dayType, points: line, label: await page.locator(`${P} .latestnote`).textContent() }
  await page.screenshot({ path: `${out}/${tag}-${name}-10-flow-latest.png` })
  // C27: popup from the list
  await page.click(`${P} [data-day="saturday"]`); await page.waitForTimeout(200)
  await page.click(`${P} .flowlist button[data-id="329"]`)
  await page.waitForTimeout(2200); await settle(page)
  const pop = (await page.locator('.twin-pop').first().textContent().catch(() => '')) ?? ''
  const towards = await ev<Record<string, number>>(page, `(() => { const p = ${FL}.api().places.find(x => x.id === '329'); return Object.fromEntries(Object.entries(p.towards).map(([k, v]) => [k, v.saturday[15]])) })()`)
  r.C27 = { popup: pop, hasName: pop.includes('Bahnhofstrasse (Mitte)'), countOk: pop.includes((expect.rows['329']).toLocaleString('de-CH')), directionsOk: Object.entries(towards).every(([k, v]) => pop.includes(`towards ${k}: ${(v ?? 0).toLocaleString('de-CH')}`)) }
  await sheet(page, phone, false)
  await page.screenshot({ path: `${out}/${tag}-${name}-11-flow-street.png` })
}

async function run(name: string, viewport: { width: number; height: number }, phone: boolean) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2, hasTouch: phone, isMobile: phone })
  const page = await ctx.newPage()
  const errors: string[] = []
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.goto(url)
  await page.waitForFunction('window.__twinReady === true', null, { timeout: 45000 })
  await settle(page)
  await page.screenshot({ path: `${out}/${tag}-${name}-1-district.png` })
  const r: Record<string, unknown> = {}

  // C1: extruded buildings from render_height, pitched view
  r.C1 = await ev(page, `(() => { const m = window.__twin.map; const l = m.getLayer('bldg-k1'); const n = m.queryRenderedFeatures({ layers: ['bldg-k1'] }).length; return { type: l && l.type, height: JSON.stringify(m.getPaintProperty('bldg-k1','fill-extrusion-height')), pitch: Math.round(m.getPitch()), k1Rendered: n } })()`)
  // C2: Kreis 1 outline loaded and fully in view
  r.C2 = await ev(page, `(() => { const m = window.__twin.map; const pts = window.__twin.k1Ring.map(p => m.project(p)); const c = m.getCanvas(); const W = c.clientWidth, H = c.clientHeight; return { source: !!m.getSource('kreis1'), edge: !!m.getLayer('k1-edge'), cornersOnScreen: pts.every(p => p.x >= -5 && p.x <= W + 5 && p.y >= -5 && p.y <= H + 5) } })()`)
  // C3: inside vs outside buildings render in different layers and colours
  r.C3 = await ev(page, `(() => { const m = window.__twin.map; return { inside: m.queryRenderedFeatures({ layers: ['bldg-k1'] }).length, outside: m.queryRenderedFeatures({ layers: ['bldg-out'] }).length, colOut: m.getPaintProperty('bldg-out','fill-extrusion-color') } })()`)
  // C5, C6, C8
  r.C5 = await page.$$eval('#layers li', (lis) => lis.map((li) => (li.querySelector('strong')?.textContent ?? '') + ' | ' + (li.querySelector('.src')?.textContent ?? '') + ' | ' + (li.querySelector('.badge')?.textContent ?? '')))
  r.C6 = await page.locator('.whatif strong').textContent()
  const clock = await page.locator('#clock').textContent()
  const zurich = new Intl.DateTimeFormat('de-CH', { timeZone: 'Europe/Zurich', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date())
  // Compare in seconds so a minute rollover between the two reads is not a failure.
  const secs = (x: string) => x.split(':').reduce((a, n) => a * 60 + Number(n), 0)
  const gap = Math.abs(secs(zurich) - secs(clock ?? '0:0:0'))
  r.C8 = { clock, zurich, gapSeconds: gap, match: Math.min(gap, 86400 - gap) <= 60 }

  if (phone) {
    // C10: bottom sheet collapsed, then opened
    r.C10 = { sheetTopCollapsed: await page.$eval('#dash', (d) => Math.round(d.getBoundingClientRect().top)), viewportH: viewport.height }
    await page.click('#sheet-handle'); await page.waitForTimeout(500)
    ;(r.C10 as Record<string, unknown>).sheetTopOpen = await page.$eval('#dash', (d) => Math.round(d.getBoundingClientRect().top))
    await page.screenshot({ path: `${out}/${tag}-${name}-2-sheet-open.png` })
    await page.click('#sheet-handle'); await page.waitForTimeout(400)
  }

  // C4: each preset moves the camera to its target
  const presets: Record<string, number | string> = {}
  for (const id of ['hb', 'bahnhofstrasse', 'lindenhof', 'buerkliplatz', 'district']) {
    await page.click(`#places button[data-id="${id}"]`, { force: true })
    await page.waitForTimeout(2600)
    await settle(page)
    presets[id] = await ev(page, `(() => { const p = window.__twin.places.find(p => p.id === '${id}'); const c = window.__twin.map.getCenter(); if (!p.center) return 'district'; const dx = (c.lng - p.center[0]) * 75500, dy = (c.lat - p.center[1]) * 111200; return Math.round(Math.hypot(dx, dy)) })()`)
    if (!phone || id === 'bahnhofstrasse') await page.screenshot({ path: `${out}/${tag}-${name}-3-${id}.png` })
  }
  r.C4 = presets

  // C7: about dialog
  await sheet(page, phone, true)
  await page.click('#about-open'); await page.waitForTimeout(300)
  r.C7 = { open: await page.isVisible('#about'), sources: await page.$$eval('#sources a[href^="https://"]', (a) => a.length) }
  await page.screenshot({ path: `${out}/${tag}-${name}-4-about.png` })
  await page.click('#about-close')
  await sheet(page, phone, false)

  await flowChecks(page, name, phone, r)
  r.errorsBeforeTransitFailure = errors.length
  await transitChecks(page, name, phone, r)
  const transitForced = errors.length - (r.errorsBeforeTransitFailure as number)
  await parkingChecks(page, name, phone, r, () => errors.length - transitForced)

  // The one ERR_FAILED from the forced feed failure in C16 is expected and not counted.
  r.C9 = { errors: r.errorsBeforeForcedFailure, after: errors.length, list: errors.slice(0, 5) }
  report[name] = r
  await ctx.close()
}

for (const [name, vp, phone] of [['desktop', { width: 1280, height: 800 }, false], ['phone', { width: 390, height: 844 }, true]] as const) {
  try { await run(name, vp, phone) } catch (e) { report[name] = { crashed: String(e).split('\n')[0] } }
}
await browser.close()
server?.stop(true)
console.log(JSON.stringify(report, null, 1))
