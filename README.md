# No-Signal

Offline maps for looking down from a plane window. No roads, no street names: just terrain, water and the patterns people make on the land, along your flight. Save a map on the ground, then open it in airplane mode.

Phase 1 covers one route, St. Louis (STL) to Seattle (SEA). Vocabulary is in [GLOSSARY.md](GLOSSARY.md), decisions in [docs/adr/](docs/adr/).

## How it works

- **Web app (PWA)**: Vite + TypeScript + MapLibre GL JS. A service worker caches the app itself.
- **No backend logic.** One Cloudflare Worker serves the app and the map data. Map data is static files: one PMTiles archive per Strip Map Corridor, a shared Overview archive, and GeoJSON Labels and Pattern Notes.
- **Saving** copies the archives into IndexedDB in ~4 MB range requests, resumes after interruptions, checks every tile arrived, and only then marks the Strip Map Saved. A tile shared by two Strip Maps is stored once.
- **Offline viewing** reads tiles from IndexedDB through a custom MapLibre protocol.

## Prerequisites

- Node.js 22+
- For building map data: GDAL 3.8+ and the `pmtiles` CLI (`brew install gdal pmtiles`)

```sh
npm install
```

## Building map data

Map data is built on your machine and is not in git (it lands in `published/`; scratch files go to `work/`).

```sh
npm run imagery:corridor -- stl-sea   # ~15 GB read from ESA's public bucket, ~140 MB result
npm run imagery:overview              # lower 48 at ~1 km/pixel
npm run labels -- stl-sea             # Labels from Natural Earth, OpenStreetMap and Wikidata, plus Pattern Notes
```

Pattern Notes are written by hand in [content/stl-sea/pattern-notes.geojson](content/stl-sea/pattern-notes.geojson); `npm run labels` publishes them.

## Running

```sh
npm run dev        # http://localhost:5173, serves published/ at /data
npm run build && npm run preview   # production build with the service worker
```

Simulated Flight (for trying the in-flight view on the ground): open `/?sim=60&from=0#/map/stl-sea`. `sim` is the speed multiplier, `from` the starting fraction of the Route. The flight loses GPS between 30% and 33% of the Route and detours outside the Corridor between 55% and 65%.

## Tests

```sh
npm test           # unit tests
npm run lint       # type check
npm run test:e2e   # end to end in Chromium: save, go offline, Simulated Flight (needs published/ data)
```

## Deploying

Everything runs on Cloudflare's free tier, from one Worker:

- The app's built files (`dist/`) are the Worker's static assets.
- Map data lives in the R2 bucket `no-signal-data`, which the Worker serves at `/data/*` with byte-range support ([worker/index.ts](worker/index.ts)). Same origin as the app, so no CORS setup and no rate-limited r2.dev URL.

One-time setup:

```sh
npx wrangler login
npx wrangler r2 bucket create no-signal-data
```

Then, whenever map data or the app changes:

```sh
npm run data:upload   # uploads published/ to R2
npm run deploy        # builds and deploys the Worker
```

To try the production setup locally: `npm run build && npm run data:upload -- --local && npx wrangler dev`, then `E2E_BASE_URL=http://localhost:8787 npm run test:e2e`.

The site is live at https://no-signal.karin-wu.workers.dev

## Data credits

- Imagery: ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium, CC BY 4.0.
- Labels: Natural Earth (public domain), © OpenStreetMap contributors (ODbL), Wikidata (CC0).
- Fonts: Noto Sans, SIL Open Font License.
