import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { PMTiles, tileIdToZxy, type RangeResponse, type Source } from 'pmtiles';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { countPackTiles, db, getTile, resetDbConnection } from './db.ts';
import { planChunks, readArchiveIndex } from './pmtilesIndex.ts';
import { SAVE_TUNING, stripMaps, type SaveState } from './stripMaps.ts';

const archive = readFileSync(new URL('./fixtures/small.pmtiles', import.meta.url));
const bytes = archive.buffer.slice(archive.byteOffset, archive.byteOffset + archive.byteLength);
const read = async (offset: number, length: number) => bytes.slice(offset, offset + length);

const LABELS = { type: 'FeatureCollection', features: [] };

/** A stand-in for the data host: serves the fixture for every pack, honouring Range requests. */
function fakeServer(opts: { failAfterRanges?: number; etag?: () => string } = {}) {
  const calls: string[] = [];
  let ranges = 0;
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push(url);
    if (url.endsWith('.geojson')) return new Response(JSON.stringify(LABELS), { headers: { 'Content-Length': '40' } });
    const range = new Headers(init?.headers).get('Range');
    const m = /bytes=(\d+)-(\d+)/.exec(range ?? '');
    if (!m) return new Response(bytes);
    if (opts.failAfterRanges !== undefined && ++ranges > opts.failAfterRanges) throw new TypeError('Failed to fetch');
    const body = bytes.slice(+m[1], +m[2] + 1);
    return new Response(body, { status: 206, headers: { ETag: opts.etag?.() ?? '"v1"' } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, fetchMock };
}

function waitFor(id: string, kind: SaveState['kind']): Promise<SaveState> {
  return new Promise((resolve) => {
    const unsub = stripMaps.subscribe(id, (s) => {
      if (s.kind === kind) {
        queueMicrotask(() => unsub());
        resolve(s);
      }
    });
  });
}

beforeEach(async () => {
  resetDbConnection();
  indexedDB.deleteDatabase('no-signal');
  SAVE_TUNING.chunkBytes = 4 * 1024 * 1024;
});

afterEach(() => vi.unstubAllGlobals());

describe('readArchiveIndex', () => {
  it('lists every tile with the same bytes the pmtiles library returns', async () => {
    const index = await readArchiveIndex(read);
    expect(index.tiles.length).toBe(6);
    const source: Source = { getKey: () => 'fixture', getBytes: async (o, l): Promise<RangeResponse> => ({ data: await read(o, l) }) };
    const lib = new PMTiles(source);
    for (const t of index.tiles) {
      const [z, x, y] = tileIdToZxy(t.tileId);
      const expected = new Uint8Array((await lib.getZxy(z, x, y))!.data);
      const start = index.header.tileDataOffset + t.offset;
      expect(new Uint8Array(await read(start, t.length))).toEqual(expected);
    }
  });

  it('plans chunks that cover every tile exactly once, within the size limit where possible', async () => {
    const index = await readArchiveIndex(read);
    const chunks = planChunks(index, 2000);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.flatMap((c) => c.tiles.map((t) => t.tileId)).sort()).toEqual(index.tiles.map((t) => t.tileId).sort());
    for (const c of chunks) for (const t of c.tiles) {
      expect(t.start).toBeGreaterThanOrEqual(c.start);
      expect(t.start + t.length).toBeLessThanOrEqual(c.end);
    }
  });
});

describe('saving a Strip Map', () => {
  it('stores imagery and assets, then reports Saved', async () => {
    fakeServer();
    const saved = waitFor('stl-sea', 'saved');
    await stripMaps.save('stl-sea');
    const state = await saved;
    expect(state).toMatchObject({ kind: 'saved' });
    expect(await countPackTiles('stl-sea')).toBe(6);
    expect(await countPackTiles('overview')).toBe(6);
    const index = await readArchiveIndex(read);
    expect(await getTile(index.tiles[0].tileId)).toBeDefined();
    expect(await stripMaps.isSaved('stl-sea')).toBe(true);
  });

  it('pauses when the connection drops and resumes without re-downloading finished chunks', async () => {
    SAVE_TUNING.chunkBytes = 1500;
    const plan = planChunks(await readArchiveIndex(read), 1500);
    // Index reads: 1 per pack (2 packs). Let a few chunks through, then fail.
    fakeServer({ failAfterRanges: 2 + 3 });
    const paused = waitFor('stl-sea', 'paused');
    await stripMaps.save('stl-sea');
    const state = await paused;
    expect(state.kind).toBe('paused');
    expect(state.kind === 'paused' && state.error).toBeTruthy();
    expect(await stripMaps.isSaved('stl-sea')).toBe(false);

    const { calls } = fakeServer();
    const saved = waitFor('stl-sea', 'saved');
    await stripMaps.save('stl-sea');
    await saved;
    const rangeCalls = calls.filter((u) => u.endsWith('.pmtiles')).length;
    // A fresh save would need 2 index reads + 2 full sets of chunks; resuming needs fewer.
    expect(rangeCalls).toBeLessThan(2 + 2 * plan.length);
    expect(await countPackTiles('stl-sea')).toBe(6);
  });

  it('refuses to finish if the map data changes part-way through', async () => {
    SAVE_TUNING.chunkBytes = 1500;
    let n = 0;
    fakeServer({ etag: () => (++n > 3 ? '"v2"' : '"v1"') });
    const paused = waitFor('stl-sea', 'paused');
    await stripMaps.save('stl-sea');
    const state = await paused;
    expect(state.kind === 'paused' && state.error).toMatch(/updated while saving/);
  });
});

describe('deleting a Strip Map', () => {
  it('keeps the shared Overview while another Saved Strip Map uses it', async () => {
    fakeServer();
    await stripMaps.save('stl-sea');
    await stripMaps.save('other-route');
    await stripMaps.remove('stl-sea');
    expect(await stripMaps.isSaved('stl-sea')).toBe(false);
    expect(await countPackTiles('overview')).toBe(6);
    expect(await countPackTiles('other-route')).toBe(6);

    await stripMaps.remove('other-route');
    expect(await countPackTiles('overview')).toBe(0);
    expect(await (await db()).count('tiles')).toBe(0);
  });
});
