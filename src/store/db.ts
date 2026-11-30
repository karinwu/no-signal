// Everything a Saved Strip Map needs lives in IndexedDB, apart from the app's own files (which
// the service worker caches). App updates must never drop these stores: add a new version with
// a migration in upgrade() instead.
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';

/** The imagery product every tile key belongs to (see docs/adr/0001). */
export const IMAGERY = 's2-2021';

export const tileKey = (tileId: number) => `${IMAGERY}/${tileId}`;

export interface TileRecord {
  data: ArrayBuffer;
  /** Packs that include this tile. A tile shared by two packs is stored once. */
  packs: string[];
}

/** Progress and result of copying one imagery archive (a "pack") to the device. */
export interface PackRecord {
  id: string;
  /** ETag of the archive being copied; a different ETag means the archive was republished. */
  etag: string;
  chunkCount: number;
  tileCount: number;
  bytes: number;
  chunksDone: number[];
  complete: boolean;
}

export interface StripMapRecord {
  id: string;
  savedAt: number;
  packs: string[];
  bytes: number;
}

interface NoSignalDB extends DBSchema {
  tiles: { key: string; value: TileRecord; indexes: { packs: string } };
  packs: { key: string; value: PackRecord };
  assets: { key: string; value: { data: unknown } };
  stripMaps: { key: string; value: StripMapRecord };
}

export type DB = IDBPDatabase<NoSignalDB>;

let dbPromise: Promise<DB> | undefined;

export function db(): Promise<DB> {
  dbPromise ??= openDB<NoSignalDB>('no-signal', 1, {
    upgrade(database, oldVersion) {
      if (oldVersion < 1) {
        database.createObjectStore('tiles').createIndex('packs', 'packs', { multiEntry: true });
        database.createObjectStore('packs', { keyPath: 'id' });
        database.createObjectStore('assets');
        database.createObjectStore('stripMaps', { keyPath: 'id' });
      }
    },
    blocking() {
      // A newer version of the app wants to upgrade the database: let it.
      void dbPromise?.then((d) => d.close());
      dbPromise = undefined;
    },
  });
  return dbPromise;
}

export async function getTile(tileId: number): Promise<ArrayBuffer | undefined> {
  return (await (await db()).get('tiles', tileKey(tileId)))?.data;
}

/** Stores tiles for a pack in one transaction, sharing any tile another pack already holds. */
export async function putTiles(packId: string, tiles: { tileId: number; data: ArrayBuffer }[]) {
  const tx = (await db()).transaction('tiles', 'readwrite');
  await Promise.all(
    tiles.map(async ({ tileId, data }) => {
      const key = tileKey(tileId);
      const existing = await tx.store.get(key);
      const packs = existing ? [...new Set([...existing.packs, packId])] : [packId];
      await tx.store.put({ data, packs }, key);
    }),
  );
  await tx.done;
}

export async function countPackTiles(packId: string): Promise<number> {
  return (await db()).countFromIndex('tiles', 'packs', packId);
}

/** Removes a pack and every tile no other pack still uses. */
export async function deletePack(packId: string) {
  const tx = (await db()).transaction(['tiles', 'packs'], 'readwrite');
  const tiles = tx.objectStore('tiles');
  let cursor = await tiles.index('packs').openCursor(IDBKeyRange.only(packId));
  while (cursor) {
    const packs = cursor.value.packs.filter((p) => p !== packId);
    if (packs.length) await cursor.update({ ...cursor.value, packs });
    else await cursor.delete();
    cursor = await cursor.continue();
  }
  await tx.objectStore('packs').delete(packId);
  await tx.done;
}

/** For tests: forget the open connection. */
export function resetDbConnection() {
  void dbPromise?.then((d) => d.close());
  dbPromise = undefined;
}
