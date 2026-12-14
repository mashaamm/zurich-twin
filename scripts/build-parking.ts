// Writes src/data/carparks.json: every car park in the live Parkleitsystem feed, joined to
// its location and public capacity from the Stadt Zürich car park register.
// Usage: bun scripts/build-parking.ts
export {}
const WFS = 'https://www.ogd.stadt-zuerich.ch/wfs/geoportal/Oeffentlich_zugaengliche_Parkhaeuser?SERVICE=WFS&VERSION=1.1.0&REQUEST=GetFeature&TYPENAME=poi_parkhaus_view&OUTPUTFORMAT=application/vnd.geo%2Bjson&SRSNAME=EPSG:4326'
type F = { geometry: { coordinates: [number, number] }; properties: { name: string; adresse: string; anzahl_oeffentliche_pp: number; link_pls: string | null } }
const geo = (await (await fetch(WFS)).json()) as { features: F[] }
const ring: [number, number][] = (await Bun.file('src/data/kreis1.json').json()).features[0].geometry.coordinates[0]
function inside([x, y]: [number, number]) {
  let hit = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit
  }
  return hit
}
const out = geo.features
  .filter((f) => f.properties.link_pls)
  .map((f) => {
    const pid = new URL(f.properties.link_pls!).searchParams.get('pid')!
    const c = f.geometry.coordinates
    return { pid, name: f.properties.name, address: f.properties.adresse, capacity: f.properties.anzahl_oeffentliche_pp, lngLat: [+c[0].toFixed(6), +c[1].toFixed(6)], k1: inside(c) }
  })
  .sort((a, b) => a.name.localeCompare(b.name))
await Bun.write('src/data/carparks.json', JSON.stringify(out, null, 1))
console.log(`${out.length} car parks, ${out.filter((c) => c.k1).length} in Kreis 1: ${out.filter((c) => c.k1).map((c) => c.name).join(', ')}`)
