// Every open data source the twin uses or will use. Links checked 2026-12-14.
export type Source = { id: string; name: string; owner: string; url: string; updates: string; use: string }

export const SOURCES: Source[] = [
  { id: 'basemap', name: 'Base map vector tiles', owner: 'swisstopo', url: 'https://www.swisstopo.admin.ch/en/web-maps-base-map', updates: 'regularly', use: 'Streets, water and building heights (render_height) for the 3D view' },
  { id: 'kreise', name: 'Stadtkreise (district boundaries)', owner: 'Stadt Zürich', url: 'https://data.stadt-zuerich.ch/dataset/geo_stadtkreise', updates: 'when boundaries change', use: 'The Kreis 1 outline' },
  { id: 'parking', name: 'Parkleitsystem (free parking spaces)', owner: 'Stadt Zürich', url: 'https://data.stadt-zuerich.ch/dataset/parkleitsystem', updates: 'live', use: 'Free spaces in each car park' },
  { id: 'carparks', name: 'Public car parks (locations and capacity)', owner: 'Stadt Zürich', url: 'https://data.stadt-zuerich.ch/dataset/geo_oeffentlich_zugaengliche_parkhaeuser', updates: 'when car parks change', use: 'Where each car park is and how many public spaces it has' },
  { id: 'traffic', name: 'Car traffic counts', owner: 'Stadt Zürich', url: 'https://data.stadt-zuerich.ch/dataset/sid_dav_verkehrszaehlung_miv_od2031', updates: 'daily', use: 'Cars per hour at road sensors' },
  { id: 'footbike', name: 'Foot and bike counts', owner: 'Stadt Zürich', url: 'https://data.stadt-zuerich.ch/dataset/ted_taz_verkehrszaehlungen_werte_fussgaenger_velo', updates: 'daily', use: 'Bikes an hour at the 2 Kreis 1 counters with enough data' },
  { id: 'hystreet', name: 'Bahnhofstrasse pedestrian counts', owner: 'Stadt Zürich (hystreet)', url: 'https://data.stadt-zuerich.ch/dataset/hystreet_fussgaengerfrequenzen', updates: 'hourly', use: 'How many people walk Bahnhofstrasse each hour' },
  { id: 'air', name: 'Air quality, hourly', owner: 'Stadt Zürich (UGZ)', url: 'https://data.stadt-zuerich.ch/dataset/ugz_luftschadstoffmessung_stundenwerte', updates: 'hourly', use: 'NO2, ozone and fine dust' },
  { id: 'weather', name: 'SwissMetNet weather stations', owner: 'MeteoSwiss', url: 'https://opendatadocs.meteoswiss.ch/', updates: 'every 10 minutes', use: 'Temperature, rain, wind' },
  { id: 'transport', name: 'Departures (Swiss public transport)', owner: 'transport.opendata.ch', url: 'https://transport.opendata.ch/', updates: 'live', use: 'Trams, buses and trains with delays' },
  { id: 'solar', name: 'Sonnendach (roof solar potential)', owner: 'Swiss Federal Office of Energy', url: 'https://www.uvek-gis.admin.ch/BFE/sonnendach/', updates: 'static', use: 'How well each roof suits solar panels' },
]

export type Layer = { id: string; name: string; what: string; sources: string[]; stage: number; live?: boolean }

// The layers I chose, in the order they arrive.
export const LAYERS: Layer[] = [
  { id: 'parking', name: 'Parking', what: 'Free spaces in each car park, live', sources: ['parking', 'carparks'], stage: 2, live: true },
  { id: 'transport', name: 'Public transport', what: 'Trams and buses moving through Kreis 1, coloured by delay', sources: ['transport'], stage: 2, live: true },
  { id: 'air', name: 'Air and weather', what: 'Air quality, temperature, rain and wind', sources: ['air', 'weather'], stage: 2 },
  { id: 'traffic', name: 'Traffic', what: 'Cars per hour on the main roads', sources: ['traffic'], stage: 3 },
  { id: 'solar', name: 'Solar roofs', what: 'Which roofs suit solar panels', sources: ['solar'], stage: 3 },
  { id: 'people', name: 'People flow', what: 'How many people usually pass the counted streets at each hour, and the latest day', sources: ['hystreet', 'footbike'], stage: 3, live: true },
]
