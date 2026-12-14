export {}
// Writes src/data/kreis1-simple.json: the Kreis 1 boundary thinned for use inside map filter expressions.
// Usage: bun scripts/simplify.ts [toleranceMetres]
type P = [number, number]
const tol = Number(process.argv[2] ?? 2)
const src = await Bun.file('src/data/kreis1.json').json()
const ring: P[] = src.features[0].geometry.coordinates[0]
const lat0 = (ring[0][1] * Math.PI) / 180
const m = (p: P): P => [p[0] * 111320 * Math.cos(lat0), p[1] * 110540]
function segDist(p: P, a: P, b: P) {
  const [px, py] = m(p), [ax, ay] = m(a), [bx, by] = m(b)
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy
  const t = l2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0
  return Math.hypot(px - ax - t * dx, py - ay - t * dy)
}
function rdp(pts: P[]): P[] {
  let max = 0, idx = 0
  for (let i = 1; i < pts.length - 1; i++) { const d = segDist(pts[i], pts[0], pts[pts.length - 1]); if (d > max) { max = d; idx = i } }
  if (max <= tol) return [pts[0], pts[pts.length - 1]]
  return [...rdp(pts.slice(0, idx + 1)).slice(0, -1), ...rdp(pts.slice(idx))]
}
const out = rdp(ring).map(([x, y]) => [+x.toFixed(6), +y.toFixed(6)])
await Bun.write('src/data/kreis1-simple.json', JSON.stringify({ type: 'Polygon', coordinates: [out] }))
console.log(`Kreis 1 boundary: ${ring.length} -> ${out.length} points at ${tol} m`)
