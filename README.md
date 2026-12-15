# Zurich Twin

A digital twin of Zurich's Kreis 1 (the old town, Bahnhofstrasse and the main station), built from Swiss open data. The real buildings stand in 3D, and a dashboard beside the map says what the twin knows right now.

**Live: https://mashaamm.github.io/zurich-twin/**

![Kreis 1 in 3D with live parking counts](docs/screenshot.webp)

## What it does

- Kreis 1 in 3D from swisstopo vector tiles, with the district edge outlined and five camera places (Hauptbahnhof, Bahnhofstrasse, Lindenhof, Bürkliplatz, the whole district).
- Free spaces in every Kreis 1 car park, read from the city's parking feed.
- Live trams and buses move through the district, coloured by delay, built from real departures.
- Every number on screen names its source and the time it was read.

Next up: air and weather, people flow by time of day, traffic counts and solar roofs. See the [public roadmap](https://github.com/users/mashaamm/projects/2).

## Data

| Layer | Source |
|---|---|
| Map and buildings | swisstopo light base map (vector tiles) |
| Parking | Stadt Zürich: Parkleitsystem (free spaces) and public car parks (locations, capacity) |
| Trams and buses | transport.opendata.ch: departures |

Open data only, read straight from the browser. No server, no API keys.

## Run it

Needs [Bun](https://bun.sh).

```sh
bun install
bun run dev      # local dev server
bun run check    # typecheck
bun run build    # one self-contained file in dist/index.html
```

`bun run shot` opens the build in Chrome and checks the page at desktop and phone width.

## How it was built

I build with AI as a co-builder. I chose the place, the layers and the order, probed every data source before using it, and checked each stage in a real browser at desktop and phone width. The AI wrote much of the code, and every commit says so with a `Co-Authored-By: Claude` line.

Stack: TypeScript, Vite, MapLibre GL.
