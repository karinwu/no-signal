/**
 * Builds Base Imagery archives (PMTiles) from the ESA WorldCover 2021 Sentinel-2 composite.
 * See docs/adr/0001-self-hosted-worldcover-2021-imagery.md.
 *
 *   npm run imagery:corridor -- stl-sea   -> published/stl-sea/imagery.pmtiles (zoom 8-12, Corridor only)
 *   npm run imagery:overview              -> published/overview/imagery.pmtiles (zoom 0-7, lower 48)
 *
 * Needs GDAL (gdal_translate, gdalbuildvrt, gdalwarp, gdaladdo) and the pmtiles CLI.
 * Intermediate files go to work/, which is safe to delete. Re-running skips finished steps.
 */
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { corridorRing, routePosition, type LngLat } from '../src/geo/greatCircle.ts';
import { findStripMap, type StripMapDefinition } from '../src/routes.ts';

const run = promisify(execFile);
const BUCKET = '/vsis3/esa-worldcover-s2/rgbnir/2021';
const GDAL_ENV = {
  ...process.env,
  AWS_NO_SIGN_REQUEST: 'YES',
  GDAL_DISABLE_READDIR_ON_OPEN: 'EMPTY_DIR',
  GDAL_HTTP_MAX_RETRY: '5',
  GDAL_HTTP_RETRY_DELAY: '2',
  GDAL_CACHEMAX: '512',
};

/** Web Mercator ground resolution at zoom z (metres per pixel at the equator). */
const mercatorRes = (z: number) => 156543.03392804097 / 2 ** z;

/**
 * Reflectance (0-10000) to display colour. Chosen by eye on the Columbia Basin and the
 * Dakotas so fields, water and desert look natural rather than hazy or over-red.
 */
const COLOR_STRETCH = ['-scale_1', '0', '2600', '0', '255', '-scale_2', '0', '2300', '0', '255',
  '-scale_3', '0', '2100', '0', '255', '-exponent', '0.75'];

interface Cell {
  /** Lower-left corner, as in the ESA tile names (N45W100 spans lat 45..46, lng -100..-99). */
  lat: number;
  lng: number;
}

const cellName = ({ lat, lng }: Cell) =>
  `${lat < 0 ? 'S' : 'N'}${String(Math.abs(lat)).padStart(2, '0')}${lng < 0 ? 'W' : 'E'}${String(Math.abs(lng)).padStart(3, '0')}`;
const cellPath = (c: Cell) => `${BUCKET}/${cellName(c).slice(0, 3)}/ESA_WorldCover_10m_2021_v200_${cellName(c)}_S2RGBNIR.tif`;

async function gdal(cmd: string, args: string[]) {
  console.log(`  $ ${cmd} ${args.join(' ')}`);
  await run(cmd, args, { env: GDAL_ENV, maxBuffer: 64 * 1024 * 1024 });
}

/** ESA publishes only cells that contain land; ask the bucket which ones exist. */
async function existingCells(lats: number[]): Promise<Set<string>> {
  const names = new Set<string>();
  for (const lat of lats) {
    const dir = `${BUCKET}/${cellName({ lat, lng: 0 }).slice(0, 3)}/`;
    const { stdout } = await run('gdal', ['vsi', 'list', dir], { env: GDAL_ENV, maxBuffer: 16 * 1024 * 1024 });
    for (const m of stdout.matchAll(/_([NS]\d\d[EW]\d\d\d)_S2RGBNIR\.tif/g)) names.add(m[1]);
  }
  return names;
}

async function inParallel<T>(items: T[], limit: number, fn: (item: T, i: number) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: limit }, async () => {
      while (next < items.length) {
        const i = next++;
        await fn(items[i], i);
      }
    }),
  );
}

/**
 * Fetches each cell at the given overview level, colour-stretched to 8-bit RGB, into dir.
 * Overview 0 is 20 m/pixel, 1 is 40 m, 2 is 80 m, 3 is 160 m.
 */
async function fetchCells(cells: Cell[], dir: string, overviewLevel: number) {
  mkdirSync(dir, { recursive: true });
  const files: string[] = [];
  let done = 0;
  await inParallel(cells, Math.min(8, cpus().length), async (cell) => {
    const out = join(dir, `${cellName(cell)}.tif`);
    files.push(out);
    if (!existsSync(out)) {
      const tmp = `${out}.part.tif`;
      await gdal('gdal_translate', [
        '-q', '-oo', `OVERVIEW_LEVEL=${overviewLevel}`, '-b', '1', '-b', '2', '-b', '3',
        '-ot', 'Byte', ...COLOR_STRETCH, '-a_nodata', '0',
        '-co', 'COMPRESS=DEFLATE', '-co', 'TILED=YES', '-co', 'PREDICTOR=2',
        cellPath(cell), tmp,
      ]);
      renameSync(tmp, out);
    }
    done++;
    console.log(`[${done}/${cells.length}] ${cellName(cell)}`);
  });
  return files.sort();
}

/** Warps a VRT of cells to Web Mercator MBTiles at maxZoom, adds lower zooms, converts to PMTiles. */
async function buildArchive(opts: {
  cellFiles: string[];
  workDir: string;
  out: string;
  maxZoom: number;
  minZoom: number;
  cutline?: string;
  quality: number;
}) {
  const vrt = join(opts.workDir, 'mosaic.vrt');
  const mbtiles = join(opts.workDir, 'imagery.mbtiles');
  writeFileSync(join(opts.workDir, 'cells.txt'), opts.cellFiles.join('\n'));
  await gdal('gdalbuildvrt', ['-q', '-input_file_list', join(opts.workDir, 'cells.txt'), vrt]);

  rmSync(mbtiles, { force: true });
  const res = String(mercatorRes(opts.maxZoom));
  await gdal('gdalwarp', [
    '-q', '-t_srs', 'EPSG:3857', '-tr', res, res, '-tap', '-r', 'bilinear',
    '-srcnodata', '0', '-dstalpha', '-multi', '-wo', 'NUM_THREADS=ALL_CPUS', '-wm', '1024',
    ...(opts.cutline ? ['-cutline', opts.cutline] : []),
    '-of', 'MBTiles', '-co', 'TILE_FORMAT=WEBP', '-co', `QUALITY=${opts.quality}`,
    '-co', 'BLOCKSIZE=256', '-co', 'NAME=ESA WorldCover 2021 Sentinel-2 composite',
    vrt, mbtiles,
  ]);
  const factors = Array.from({ length: opts.maxZoom - opts.minZoom }, (_, i) => String(2 ** (i + 1)));
  if (factors.length) await gdal('gdaladdo', ['-q', '-r', 'average', mbtiles, ...factors]);

  mkdirSync(join(opts.out, '..'), { recursive: true });
  rmSync(opts.out, { force: true });
  await gdal('pmtiles', ['convert', mbtiles, opts.out]);
  console.log(`\nWrote ${opts.out}`);
  await gdal('pmtiles', ['show', opts.out]).catch(() => undefined);
}

/** Cells that touch the Corridor, found by sampling each cell on a ~5 km grid. */
function corridorCells(map: StripMapDefinition): Cell[] {
  const ring = corridorRing(map.origin.lngLat, map.destination.lngLat, map.halfWidthKm);
  const lats = ring.map((p) => p[1]);
  const lngs = ring.map((p) => p[0]);
  const cells: Cell[] = [];
  const margin = 6; // km; covers the gaps between samples
  for (let lat = Math.floor(Math.min(...lats)); lat <= Math.floor(Math.max(...lats)); lat++) {
    for (let lng = Math.floor(Math.min(...lngs)); lng <= Math.floor(Math.max(...lngs)); lng++) {
      let touches = false;
      for (let i = 0; i <= 20 && !touches; i++) {
        for (let j = 0; j <= 20 && !touches; j++) {
          const p: LngLat = [lng + i / 20, lat + j / 20];
          touches = routePosition(map.origin.lngLat, map.destination.lngLat, p).offRouteKm <= map.halfWidthKm + margin;
        }
      }
      if (touches) cells.push({ lat, lng });
    }
  }
  return cells;
}

async function buildCorridor(id: string) {
  const map = findStripMap(id);
  if (!map) throw new Error(`Unknown Strip Map "${id}"`);
  const workDir = join('work', id);
  mkdirSync(workDir, { recursive: true });

  const cutline = join(workDir, 'corridor.geojson');
  const ring = corridorRing(map.origin.lngLat, map.destination.lngLat, map.halfWidthKm);
  writeFileSync(cutline, JSON.stringify({
    type: 'FeatureCollection',
    features: [{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } }],
  }));

  const wanted = corridorCells(map);
  const available = await existingCells([...new Set(wanted.map((c) => c.lat))]);
  const cells = wanted.filter((c) => available.has(cellName(c)));
  console.log(`Corridor ${id}: ${cells.length} cells (${wanted.length - cells.length} have no data)`);
  if (process.argv.includes('--dry-run')) return;

  const cellFiles = await fetchCells(cells, join(workDir, 'cells'), 0);
  await buildArchive({ cellFiles, workDir, out: join('published', id, 'imagery.pmtiles'), minZoom: 8, maxZoom: 12, cutline, quality: 80 });
}

/** The Overview: the lower 48 states (and the land around them inside the same box). */
async function buildOverview() {
  const workDir = join('work', 'overview');
  mkdirSync(workDir, { recursive: true });
  const lats = Array.from({ length: 50 - 24 }, (_, i) => 24 + i);
  const available = await existingCells(lats);
  const cells: Cell[] = [];
  for (const lat of lats) for (let lng = -126; lng < -66; lng++) if (available.has(cellName({ lat, lng }))) cells.push({ lat, lng });
  console.log(`Overview: ${cells.length} cells`);
  if (process.argv.includes('--dry-run')) return;

  const cellFiles = await fetchCells(cells, join(workDir, 'cells'), 3);
  await buildArchive({ cellFiles, workDir, out: join('published', 'overview', 'imagery.pmtiles'), minZoom: 0, maxZoom: 7, quality: 75 });
}

const [kind, id] = process.argv.slice(2);
if (kind === 'corridor') await buildCorridor(id ?? 'stl-sea');
else if (kind === 'overview') await buildOverview();
else throw new Error('Usage: build-imagery.ts corridor <strip-map-id> | overview');
