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
  if (phone) { await page.click('#sheet-handle'); await page.waitForTimeout(500) }
  await page.locator('li[data-layer="parking"]').scrollIntoViewIfNeeded()
  await page.screenshot({ path: `${out}/${tag}-${name}-5-parking-panel.png` })
  const first = page.locator('li[data-layer="parking"] .parks button').first()
  const pid = await first.getAttribute('data-pid')
  await first.click()
  await page.waitForTimeout(2400); await settle(page)
  const dist = await ev<number>(page, `(() => { const c = window.__twin.map.getCenter(); const f = window.__twin.map.querySourceFeatures('parking').find(f => f.properties.pid === '${pid}'); const p = f.geometry.coordinates; return Math.round(Math.hypot((c.lng - p[0]) * 75500, (c.lat - p[1]) * 111200)) })()`)
  r.C15 = { rows: rows.length, flewTo: pid, metresOff: dist, popup: await page.isVisible('.twin-pop') }
  if (phone) { await page.click('#sheet-handle'); await page.waitForTimeout(500) }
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
  const zurich = new Intl.DateTimeFormat('de-CH', { timeZone: 'Europe/Zurich', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date())
  r.C8 = { clock, zurich, match: clock?.startsWith(zurich) }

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
  if (phone) { await page.click('#sheet-handle'); await page.waitForTimeout(500) }
  await page.click('#about-open'); await page.waitForTimeout(300)
  r.C7 = { open: await page.isVisible('#about'), sources: await page.$$eval('#sources a[href^="https://"]', (a) => a.length) }
  await page.screenshot({ path: `${out}/${tag}-${name}-4-about.png` })
  await page.click('#about-close')
  if (phone) { await page.click('#sheet-handle'); await page.waitForTimeout(400) }

  await parkingChecks(page, name, phone, r, () => errors.length)

  // The one ERR_FAILED from the forced feed failure in C16 is expected and not counted.
  r.C9 = { errors: r.errorsBeforeForcedFailure, after: errors.length, list: errors.slice(0, 5) }
  report[name] = r
  await ctx.close()
}

await run('desktop', { width: 1280, height: 800 }, false)
await run('phone', { width: 390, height: 844 }, true)
await browser.close()
server?.stop(true)
console.log(JSON.stringify(report, null, 1))
