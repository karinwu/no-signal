// Serves Base Imagery tiles to MapLibre: from the device when Saved, otherwise from the network.
import * as maplibregl from 'maplibre-gl';
import { PMTiles, zxyToTileId } from 'pmtiles';
import { packUrl } from '../config.ts';
import { getTile } from '../store/db.ts';

export const TILE_PROTOCOL = 'nosignal';

/** URL template for a pack's tiles, e.g. nosignal://stl-sea/{z}/{x}/{y}. */
export const tileUrl = (packId: string) => `${TILE_PROTOCOL}://${packId}/{z}/{x}/{y}`;

// A 1x1 transparent PNG for places a pack has no imagery (outside the Corridor, or open sea).
const EMPTY_TILE = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII='),
  (c) => c.charCodeAt(0),
).buffer;

const remote = new Map<string, PMTiles>();

async function loadTile(url: string, signal: AbortSignal): Promise<ArrayBuffer> {
  const m = /^nosignal:\/\/([\w-]+)\/(\d+)\/(\d+)\/(\d+)$/.exec(url);
  if (!m) throw new Error(`Bad tile URL ${url}`);
  const [, packId, z, x, y] = m;
  const saved = await getTile(zxyToTileId(+z, +x, +y));
  if (saved) return saved;
  if (!navigator.onLine) return EMPTY_TILE;
  let archive = remote.get(packId);
  if (!archive) remote.set(packId, (archive = new PMTiles(packUrl(packId))));
  try {
    const tile = await archive.getZxy(+z, +x, +y, signal);
    return tile?.data ?? EMPTY_TILE;
  } catch (err) {
    if (signal.aborted) throw err;
    return EMPTY_TILE; // network trouble: show no imagery here rather than break the map
  }
}

let registered = false;

export function registerTileProtocol() {
  if (registered) return;
  registered = true;
  maplibregl.addProtocol(TILE_PROTOCOL, async (params, abortController) => ({
    data: await loadTile(params.url, abortController.signal),
  }));
}
