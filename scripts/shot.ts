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
const settle = (page: Page) => page.waitForFunction('window.__twin.map.loaded() && window.__twin.map.areTilesLoaded()', null, { timeout: 45000 }).then(() => page.waitForTimeout(600))
const report: Record<string, unknown> = { url }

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

  r.C9 = { errors: errors.length, list: errors.slice(0, 5) }
  report[name] = r
  await ctx.close()
}

await run('desktop', { width: 1280, height: 800 }, false)
await run('phone', { width: 390, height: 844 }, true)
await browser.close()
server?.stop(true)
console.log(JSON.stringify(report, null, 1))
