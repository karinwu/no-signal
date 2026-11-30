// Saving a Strip Map: copying its Corridor imagery, the shared Overview, and its Labels and
// Pattern Notes onto the device, and only then marking it Saved.
import { assetUrl, OVERVIEW_PACK, packUrl, STRIP_MAP_ASSETS, type StripMapAsset } from '../config.ts';
import { countPackTiles, db, deletePack, putTiles } from './db.ts';
import { archiveBytes, planChunks, readArchiveIndex, type Chunk, type RangeReader } from './pmtilesIndex.ts';

export type SaveState =
  | { kind: 'not-saved' }
  | { kind: 'saving'; done: number; total: number }
  | { kind: 'paused'; done: number; total: number; error?: string }
  | { kind: 'saved'; bytes: number; savedAt: number };

/** Download tuning; tests shrink the chunk size to exercise resuming. */
export const SAVE_TUNING = { chunkBytes: 4 * 1024 * 1024, parallelRequests: 4 };

export const packsFor = (stripMapId: string) => [OVERVIEW_PACK, stripMapId];

type EtagReader = RangeReader & { etag?: string };

/** Reads byte ranges of one archive and fails if the archive changes part-way through. */
function rangeReader(url: string, signal?: AbortSignal): EtagReader {
  const reader: EtagReader = async (offset, length) => {
    const res = await fetch(url, { headers: { Range: `bytes=${offset}-${offset + length - 1}` }, signal, cache: 'no-store' });
    if (res.status !== 206) throw new Error(`The map data server did not return a byte range (HTTP ${res.status}).`);
    const etag = res.headers.get('ETag') ?? '';
    if (reader.etag !== undefined && etag !== reader.etag) throw new Error('The map data was updated while saving. Please save again.');
    reader.etag = etag;
    return res.arrayBuffer();
  };
  return reader;
}

interface PackPlan {
  packId: string;
  read: EtagReader;
  chunks: Chunk[];
  tileCount: number;
  bytes: number;
}

async function planPack(packId: string, signal?: AbortSignal): Promise<PackPlan> {
  const read = rangeReader(packUrl(packId), signal);
  const index = await readArchiveIndex(read);
  const chunks = planChunks(index, SAVE_TUNING.chunkBytes);
  return { packId, read, chunks, tileCount: index.tiles.length, bytes: archiveBytes(chunks) };
}

const chunkBytes = (c: Chunk) => c.end - c.start;

/** Copies one pack, resuming from whatever chunks an earlier attempt finished. */
async function copyPack(plan: PackPlan, onBytes: (n: number) => void, signal?: AbortSignal) {
  const database = await db();
  let record = await database.get('packs', plan.packId);
  if (record && record.etag !== plan.read.etag) {
    await deletePack(plan.packId); // the archive was republished since: start this pack again
    record = undefined;
  }
  record ??= { id: plan.packId, etag: plan.read.etag ?? '', chunkCount: plan.chunks.length, tileCount: plan.tileCount, bytes: plan.bytes, chunksDone: [], complete: false };
  if (record.complete) {
    onBytes(plan.bytes);
    return;
  }
  await database.put('packs', record);
  const base = record;
  const done = new Set(base.chunksDone);
  for (const i of done) onBytes(chunkBytes(plan.chunks[i]));

  const todo = plan.chunks.map((_, i) => i).filter((i) => !done.has(i));
  let next = 0;
  let failed = false;
  // After the first failure no new chunks start, but chunks already in flight still finish and
  // are recorded, so the next attempt resumes from an accurate picture.
  const results = await Promise.allSettled(
    Array.from({ length: SAVE_TUNING.parallelRequests }, async () => {
      while (next < todo.length && !failed) {
        signal?.throwIfAborted();
        const i = todo[next++];
        const chunk = plan.chunks[i];
        try {
          const bytes = await plan.read(chunk.start, chunkBytes(chunk));
          await putTiles(plan.packId, chunk.tiles.map((t) => ({
            tileId: t.tileId,
            data: bytes.slice(t.start - chunk.start, t.start - chunk.start + t.length),
          })));
        } catch (err) {
          failed = true;
          throw err;
        }
        done.add(i);
        await database.put('packs', { ...base, chunksDone: [...done] });
        onBytes(chunkBytes(chunk));
      }
    }),
  );
  const failure = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (failure) throw failure.reason;

  // Every piece must be on the device before the pack counts as complete.
  const stored = await countPackTiles(plan.packId);
  if (stored < plan.tileCount) {
    await database.put('packs', { ...base, chunksDone: [], complete: false });
    throw new Error(`Only ${stored} of ${plan.tileCount} map tiles were stored. Please save again.`);
  }
  await database.put('packs', { ...base, chunksDone: [...done], complete: true });
}

async function fetchAsset(stripMapId: string, name: StripMapAsset, signal?: AbortSignal) {
  const res = await fetch(assetUrl(stripMapId, name), { signal, cache: 'no-store' });
  if (!res.ok) throw new Error(`Could not download ${name} (HTTP ${res.status}).`);
  return { name, data: (await res.json()) as unknown, bytes: Number(res.headers.get('Content-Length')) || 0 };
}

export async function getAsset<T>(stripMapId: string, name: StripMapAsset): Promise<T | undefined> {
  return (await (await db()).get('assets', `${stripMapId}/${name}`))?.data as T | undefined;
}

type Listener = (state: SaveState) => void;

/** Saved Strip Maps and the saves in progress, with change notifications for the UI. */
class StripMapStore {
  private listeners = new Map<string, Set<Listener>>();
  private running = new Map<string, { controller: AbortController; state: SaveState }>();

  subscribe(id: string, listener: Listener): () => void {
    let set = this.listeners.get(id);
    if (!set) this.listeners.set(id, (set = new Set()));
    set.add(listener);
    void this.state(id).then(listener);
    return () => set.delete(listener);
  }

  private emit(id: string, state: SaveState) {
    this.listeners.get(id)?.forEach((l) => l(state));
  }

  async state(id: string): Promise<SaveState> {
    const run = this.running.get(id);
    if (run) return run.state;
    const database = await db();
    const saved = await database.get('stripMaps', id);
    if (saved) return { kind: 'saved', bytes: saved.bytes, savedAt: saved.savedAt };
    const packs = (await Promise.all(packsFor(id).map((p) => database.get('packs', p)))).filter((p) => p !== undefined);
    const partial = packs.filter((p) => p.id !== OVERVIEW_PACK || !p.complete);
    if (partial.some((p) => p.chunksDone.length > 0)) {
      const total = packs.reduce((s, p) => s + p.bytes, 0);
      const done = packs.reduce((s, p) => s + (p.complete ? p.bytes : (p.bytes * p.chunksDone.length) / p.chunkCount), 0);
      return { kind: 'paused', done, total };
    }
    return { kind: 'not-saved' };
  }

  /** Download size for saving this Strip Map, counting only what is not on the device yet. */
  async bytesNeeded(id: string): Promise<number> {
    const database = await db();
    const plans = await Promise.all(packsFor(id).map((p) => planPack(p)));
    let total = 0;
    for (const plan of plans) {
      const record = await database.get('packs', plan.packId);
      if (record?.complete && record.etag === plan.read.etag) continue;
      total += plan.bytes;
    }
    return total;
  }

  async save(id: string): Promise<void> {
    if (this.running.has(id)) return;
    const controller = new AbortController();
    const run = { controller, state: { kind: 'saving', done: 0, total: 0 } as SaveState };
    this.running.set(id, run);
    const update = (state: SaveState) => {
      run.state = state;
      this.emit(id, state);
    };
    update(run.state);
    const { signal } = controller;
    let done = 0;
    let total = 0;
    try {
      // Ask the browser not to evict our data under storage pressure.
      await navigator.storage?.persist?.().catch(() => false);
      const plans = await Promise.all(packsFor(id).map((p) => planPack(p, signal)));
      total = plans.reduce((s, p) => s + p.bytes, 0);
      update({ kind: 'saving', done, total });
      let lastEmit = 0;
      const onBytes = (n: number) => {
        done += n;
        if (performance.now() - lastEmit > 150 || done >= total) {
          lastEmit = performance.now();
          update({ kind: 'saving', done, total });
        }
      };
      for (const plan of plans) await copyPack(plan, onBytes, signal);

      const assets = await Promise.all(STRIP_MAP_ASSETS.map((a) => fetchAsset(id, a, signal)));
      const database = await db();
      const tx = database.transaction(['assets', 'stripMaps'], 'readwrite');
      for (const a of assets) await tx.objectStore('assets').put({ data: a.data }, `${id}/${a.name}`);
      const bytes = total + assets.reduce((s, a) => s + a.bytes, 0);
      const savedAt = Date.now();
      await tx.objectStore('stripMaps').put({ id, savedAt, packs: packsFor(id), bytes });
      await tx.done;
      this.running.delete(id);
      this.emit(id, { kind: 'saved', bytes, savedAt });
    } catch (err) {
      this.running.delete(id);
      const aborted = signal.aborted;
      const message = aborted ? undefined : navigator.onLine === false ? 'No internet connection.' : err instanceof Error ? err.message : String(err);
      const state = await this.state(id);
      this.emit(id, state.kind === 'not-saved' && message ? { kind: 'paused', done, total, error: message } : state.kind === 'paused' ? { ...state, error: message } : state);
    }
  }

  cancel(id: string) {
    this.running.get(id)?.controller.abort();
  }

  /** Deletes a Strip Map, keeping any pack (such as the Overview) another Saved Strip Map uses. */
  async remove(id: string): Promise<void> {
    this.cancel(id);
    const database = await db();
    const others = (await database.getAll('stripMaps')).filter((m) => m.id !== id);
    const stillUsed = new Set(others.flatMap((m) => m.packs));
    await database.delete('stripMaps', id);
    for (const name of STRIP_MAP_ASSETS) await database.delete('assets', `${id}/${name}`);
    for (const pack of packsFor(id)) if (!stillUsed.has(pack)) await deletePack(pack);
    this.emit(id, { kind: 'not-saved' });
  }

  async isSaved(id: string): Promise<boolean> {
    return (await (await db()).get('stripMaps', id)) !== undefined;
  }
}

export const stripMaps = new StripMapStore();
