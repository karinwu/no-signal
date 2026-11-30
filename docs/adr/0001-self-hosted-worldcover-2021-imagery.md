# Self-hosted ESA WorldCover 2021 imagery for Base Imagery

Offline use is the core of No-Signal, and the commercial imagery providers (Mapbox, Esri, Google, MapTiler) all forbid bulk prefetching, offline caching or redistributing their tiles outside their own SDKs. So we prepare our own Base Imagery from the ESA WorldCover 2021 Sentinel-2 composite (10 m, CC BY 4.0, anonymous bulk download), package it as PMTiles, and serve it from Cloudflare R2. The imagery is frozen at 2021, which is acceptable because terrain, water and large land patterns change slowly.

## Considered Options

- **EOX Sentinel-2 cloudless**: best-looking, but only the 2016 edition is CC BY (later years are non-commercial), there is no free bulk download, and whether its tile service may be bulk-harvested is unclear.
- **Copernicus Sentinel-2 quarterly mosaics**: current imagery and free, but they need an account and color correction from raw reflectance values. This is the upgrade path if freshness ever matters.
- **USDA NAIP**: public domain but US-only, with seams between states and years, and far sharper than cruising altitude needs.

## Consequences

The CC BY license requires visible credit: "ESA WorldCover project / Contains modified Copernicus Sentinel data (2021)" must appear in the app.
