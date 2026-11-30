/**
 * Builds the Labels and publishes the Pattern Notes for one Strip Map.
 *
 *   npm run labels -- stl-sea  -> published/stl-sea/labels.geojson, published/stl-sea/pattern-notes.geojson
 *
 * Sources (all free to redistribute):
 *  - Natural Earth 1:10m physical layers (public domain): rivers, lakes, regions, notable peaks.
 *  - OpenStreetMap peaks (ODbL) whose prominence is at least 300 m, taking prominence from the
 *    OSM tag or, far more often, from Wikidata (CC0).
 * Downloads are cached in work/ so re-runs are fast and polite to the public APIs.
 */
import { execFile } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import polylabel from 'polylabel';
import type { Feature, FeatureCollection, Geometry, LineString, MultiLineString, MultiPolygon, Polygon } from 'geojson';
import { corridorRing, distanceKm, type LngLat } from '../src/geo/greatCircle.ts';
import { findStripMap } from '../src/routes.ts';
import type { LabelProperties } from '../src/stripmap/labels.ts';

const run = promisify(execFile);
const USER_AGENT = 'no-signal-build/0.1 (offline terrain map; build script)';
const NE_LAYERS = [
  'rivers_lake_centerlines', 'rivers_north_america', 'lakes', 'lakes_north_america',
  'geography_regions_polys', 'geography_regions_elevation_points',
];
const MIN_PROMINENCE_M = 300;
const M_TO_FT = 3.28084;

async function cached(path: string, fetcher: () => Promise<string | Buffer>) {
  if (!existsSync(path)) writeFileSync(path, await fetcher());
  return path;
}

async function fetchOk(url: string, init?: RequestInit): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url, { ...init, headers: { 'User-Agent': USER_AGENT, ...init?.headers } });
    if (res.ok) return res;
    if ((res.status === 429 || res.status >= 500) && attempt < 6) {
      const wait = Number(res.headers.get('retry-after')) || 65;
      console.log(`  ${res.status} from ${new URL(url).host}; retrying in ${wait}s`);
      await new Promise((r) => setTimeout(r, wait * 1000));
      continue;
    }
    throw new Error(`${res.status} ${res.statusText} for ${url}`);
  }
}

/** Natural Earth features clipped to the Corridor. */
async function naturalEarth(layer: string, cutline: string): Promise<Feature[]> {
  const zip = await cached(join('work', 'ne', `ne_10m_${layer}.zip`), async () =>
    Buffer.from(await (await fetchOk(`https://naciscdn.org/naturalearth/10m/physical/ne_10m_${layer}.zip`)).arrayBuffer()));
  const { stdout } = await run('ogr2ogr', ['-f', 'GeoJSONSeq', '/vsistdout/', '-clipsrc', cutline, `/vsizip/${zip}`],
    { maxBuffer: 256 * 1024 * 1024 });
  return stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l) as Feature).filter((f) => f.geometry);
}

/** Lower-cased keys: Natural Earth layers disagree on the case of their field names. */
function props(f: Feature): Record<string, unknown> {
  return Object.fromEntries(Object.entries(f.properties ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
}

const ABBREVIATIONS: Record<string, string> = { 'Mts.': 'Mountains', 'Mtn.': 'Mountain', 'Plat.': 'Plateau', 'Fk.': 'Fork', 'Cr.': 'Creek', 'Mt.': 'Mount', "Coeur D'Alene": "Coeur d'Alene" };

function cleanName(raw: string): string {
  let name = raw.replace(/\s+/g, ' ').trim();
  if (name === name.toUpperCase()) name = name.toLowerCase().replace(/\b\p{L}/gu, (c) => c.toUpperCase());
  for (const [abbr, full] of Object.entries(ABBREVIATIONS)) name = name.replaceAll(abbr, full);
  return name;
}

function riverName(raw: string): string {
  const name = cleanName(raw);
  return /\b(River|Creek|Fork)\b/.test(name) ? name : `${name} River`;
}

function largestPolygon(g: Geometry): number[][][] | undefined {
  if (g.type === 'Polygon') return (g as Polygon).coordinates;
  if (g.type !== 'MultiPolygon') return undefined;
  const area = (ring: number[][]) => Math.abs(ring.reduce((s, p, i) => s + p[0] * ring[(i + 1) % ring.length][1] - ring[(i + 1) % ring.length][0] * p[1], 0));
  return [...(g as MultiPolygon).coordinates].sort((a, b) => area(b[0]) - area(a[0]))[0];
}

function point(lngLat: number[], properties: LabelProperties): Feature<Geometry, LabelProperties> {
  return { type: 'Feature', properties, geometry: { type: 'Point', coordinates: [round(lngLat[0]), round(lngLat[1])] } };
}
const round = (n: number) => Math.round(n * 1e5) / 1e5;

interface OsmPeak { id: number; lat: number; lon: number; tags: Record<string, string> }

function parseMetres(v: string | undefined): number | undefined {
  if (!v) return undefined;
  const m = /^([\d.,]+)\s*(ft|')?/.exec(v.trim());
  if (!m) return undefined;
  const n = Number(m[1].replace(/,/g, ''));
  return Number.isFinite(n) ? (m[2] ? n / M_TO_FT : n) : undefined;
}

async function osmPeaks(id: string, ring: number[][]): Promise<OsmPeak[]> {
  const step = Math.max(1, Math.floor(ring.length / 150));
  const poly = ring.filter((_, i) => i % step === 0).map(([lng, lat]) => `${lat.toFixed(4)} ${lng.toFixed(4)}`).join(' ');
  const path = await cached(join('work', id, 'osm-peaks.json'), async () => {
    const query = `[out:json][timeout:180];node[natural=peak][name](poly:"${poly}");out;`;
    const res = await fetchOk('https://overpass-api.de/api/interpreter', { method: 'POST', body: new URLSearchParams({ data: query }) });
    return res.text();
  });
  return (JSON.parse(readFileSync(path, 'utf8')) as { elements: OsmPeak[] }).elements;
}

/** Topographic prominence in metres (Wikidata P2660) for each Wikidata item. */
async function wikidataProminence(id: string, qids: string[]): Promise<Record<string, number>> {
  const path = await cached(join('work', id, 'wikidata-prominence.json'), async () => {
    const out: Record<string, number> = {};
    for (let i = 0; i < qids.length; i += 400) {
      const values = qids.slice(i, i + 400).map((q) => `wd:${q}`).join(' ');
      const query = `SELECT ?item ?amount ?unit WHERE { VALUES ?item { ${values} } ?item p:P2660/psv:P2660 [wikibase:quantityAmount ?amount; wikibase:quantityUnit ?unit]. }`;
      const res = await fetchOk('https://query.wikidata.org/sparql', {
        method: 'POST',
        headers: { Accept: 'application/sparql-results+json', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ query }),
      });
      const json = (await res.json()) as { results: { bindings: Record<string, { value: string }>[] } };
      for (const b of json.results.bindings) {
        const qid = b.item.value.split('/').pop()!;
        const feet = b.unit.value.endsWith('/Q3710');
        const metres = Number(b.amount.value) / (feet ? M_TO_FT : 1);
        out[qid] = Math.max(out[qid] ?? 0, metres);
      }
      console.log(`  Wikidata: ${Math.min(i + 400, qids.length)}/${qids.length} items`);
    }
    return JSON.stringify(out);
  });
  return JSON.parse(readFileSync(path, 'utf8'));
}

/** Bigger peaks appear earlier as you zoom in. */
const peakMinZoom = (prominenceM: number) => (prominenceM >= 1500 ? 6 : prominenceM >= 800 ? 7 : prominenceM >= 500 ? 8 : 9);

async function build(id: string) {
  const map = findStripMap(id);
  if (!map) throw new Error(`Unknown Strip Map "${id}"`);
  mkdirSync(join('work', id), { recursive: true });
  mkdirSync(join('work', 'ne'), { recursive: true });
  const ring = corridorRing(map.origin.lngLat, map.destination.lngLat, map.halfWidthKm) as number[][];
  const cutline = join('work', id, 'corridor.geojson');
  writeFileSync(cutline, JSON.stringify({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } }] }));

  const ne = Object.fromEntries(await Promise.all(NE_LAYERS.map(async (l) => [l, await naturalEarth(l, cutline)] as const)));
  const labels: Feature<Geometry, LabelProperties>[] = [];

  // Rivers: lines, labelled along their course. Lake centerlines and intermittent streams are skipped:
  // the lake gets its own label, and dry beds are rarely visible.
  for (const f of [...ne.rivers_lake_centerlines, ...ne.rivers_north_america]) {
    const p = props(f);
    const name = (p.name_en ?? p.name) as string | null;
    if (!name || p.featurecla !== 'River') continue;
    if (f.geometry.type !== 'LineString' && f.geometry.type !== 'MultiLineString') continue;
    labels.push({
      type: 'Feature',
      properties: { kind: 'river', name: riverName(name), minZoom: Math.max(5, Number(p.min_label ?? 7)) },
      geometry: f.geometry as LineString | MultiLineString,
    });
  }

  for (const f of [...ne.lakes, ...ne.lakes_north_america]) {
    const p = props(f);
    // name_en drops the word "Lake" ("Banks" for Banks Lake); name keeps it.
    const name = (p.name ?? p.name_en) as string | null;
    const poly = largestPolygon(f.geometry);
    if (!name || !poly) continue;
    labels.push(point(polylabel(poly, 0.001), { kind: 'lake', name: cleanName(name), minZoom: Math.max(6, Number(p.min_label ?? 8)) }));
  }

  // Regions: placed inside the part of the region that lies within the Corridor.
  for (const f of ne.geography_regions_polys) {
    const p = props(f);
    const poly = largestPolygon(f.geometry);
    if (!p.name || !poly || p.featurecla === 'Continent') continue;
    labels.push(point(polylabel(poly, 0.01), { kind: 'region', name: cleanName(p.name as string), minZoom: Math.max(5, Number(p.min_label ?? 6)) }));
  }

  // Peaks: Natural Earth's notable peaks, plus OSM peaks with enough prominence. Natural Earth
  // names the mountain ("Mount Rainier") where OSM may name its summit ("Columbia Crest"), so an
  // OSM peak within 3 km of a Natural Earth peak takes its place but keeps the Natural Earth name.
  const nePeaks = ne.geography_regions_elevation_points.filter((f) => f.geometry.type === 'Point').map((f) => {
    const p = props(f);
    return { name: cleanName(p.name as string), lngLat: (f.geometry as { coordinates: number[] }).coordinates, elevationM: Number(p.elevation), used: false };
  });
  const peaks = await osmPeaks(id, ring);
  const qids = [...new Set(peaks.map((p) => p.tags.wikidata).filter((q): q is string => /^Q\d+$/.test(q ?? '')))];
  const prominence = await wikidataProminence(id, qids);
  for (const peak of peaks) {
    const prom = parseMetres(peak.tags.prominence) ?? prominence[peak.tags.wikidata ?? ''];
    if (prom === undefined || prom < MIN_PROMINENCE_M) continue;
    const ne = nePeaks.find((n) => distanceKm(n.lngLat as LngLat, [peak.lon, peak.lat]) < 3);
    if (ne) ne.used = true;
    const ele = parseMetres(peak.tags.ele) ?? ne?.elevationM;
    labels.push(point([peak.lon, peak.lat], {
      kind: 'peak', name: ne?.name ?? cleanName(peak.tags.name), minZoom: peakMinZoom(prom),
      ...(ele !== undefined && { elevationFt: Math.round(ele * M_TO_FT) }),
    }));
  }
  for (const n of nePeaks.filter((n) => !n.used)) {
    labels.push(point(n.lngLat, { kind: 'peak', name: n.name, minZoom: 7, elevationFt: Math.round(n.elevationM * M_TO_FT) }));
  }

  const outDir = join('published', id);
  mkdirSync(outDir, { recursive: true });
  const collection: FeatureCollection<Geometry, LabelProperties> = { type: 'FeatureCollection', features: labels };
  writeFileSync(join(outDir, 'labels.geojson'), JSON.stringify(collection));
  const counts = labels.reduce<Record<string, number>>((c, f) => ({ ...c, [f.properties.kind]: (c[f.properties.kind] ?? 0) + 1 }), {});
  console.log(`Wrote ${join(outDir, 'labels.geojson')}:`, counts);

  const notes = join('content', id, 'pattern-notes.geojson');
  if (existsSync(notes)) {
    copyFileSync(notes, join(outDir, 'pattern-notes.geojson'));
    console.log(`Copied ${notes}`);
  } else console.warn(`No Pattern Notes at ${notes}`);
}

await build(process.argv[2] ?? 'stl-sea');
