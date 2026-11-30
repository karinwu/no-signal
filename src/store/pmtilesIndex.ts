// Reads the full tile index of a PMTiles v3 archive, so a whole archive can be copied to the
// device in a few large range requests instead of one request per tile.
// Format: https://github.com/protomaps/PMTiles/blob/main/spec/v3/spec.md
import { bytesToHeader, Compression, type Header } from 'pmtiles';

export interface TileEntry {
  tileId: number;
  /** Byte offset within the archive's tile data section. */
  offset: number;
  length: number;
}

export interface ArchiveIndex {
  header: Header;
  /** Every tile in the archive, one entry per tile id, sorted by offset. */
  tiles: TileEntry[];
}

/** A contiguous byte range of the archive holding a run of tiles. */
export interface Chunk {
  /** Absolute byte range [start, end) within the archive file. */
  start: number;
  end: number;
  /** The tiles in this range; start is the absolute byte offset within the archive file. */
  tiles: { tileId: number; start: number; length: number }[];
}

export type RangeReader = (offset: number, length: number) => Promise<ArrayBuffer>;

async function decompress(buf: ArrayBuffer, compression: Compression): Promise<ArrayBuffer> {
  if (compression === Compression.None || compression === Compression.Unknown) return buf;
  if (compression !== Compression.Gzip) throw new Error(`Unsupported directory compression ${compression}`);
  const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).arrayBuffer();
}

function readVarint(bytes: Uint8Array, pos: { i: number }): number {
  let result = 0;
  let shift = 1;
  for (;;) {
    const b = bytes[pos.i++];
    if (b === undefined) throw new Error('Truncated PMTiles directory');
    result += (b & 0x7f) * shift;
    if (b < 0x80) return result;
    shift *= 128;
  }
}

interface DirEntry {
  tileId: number;
  offset: number;
  length: number;
  runLength: number;
}

export function parseDirectory(buf: ArrayBuffer): DirEntry[] {
  const bytes = new Uint8Array(buf);
  const pos = { i: 0 };
  const n = readVarint(bytes, pos);
  const entries: DirEntry[] = Array.from({ length: n }, () => ({ tileId: 0, offset: 0, length: 0, runLength: 0 }));
  let lastId = 0;
  for (const e of entries) e.tileId = lastId += readVarint(bytes, pos);
  for (const e of entries) e.runLength = readVarint(bytes, pos);
  for (const e of entries) e.length = readVarint(bytes, pos);
  entries.forEach((e, i) => {
    const v = readVarint(bytes, pos);
    e.offset = v === 0 && i > 0 ? entries[i - 1].offset + entries[i - 1].length : v - 1;
  });
  return entries;
}

export async function readArchiveIndex(read: RangeReader, etag?: string): Promise<ArchiveIndex> {
  const head = await read(0, 16384);
  const header = bytesToHeader(head, etag);
  if (header.specVersion !== 3) throw new Error(`Unsupported PMTiles version ${header.specVersion}`);

  const rootBytes = head.slice(header.rootDirectoryOffset, header.rootDirectoryOffset + header.rootDirectoryLength);
  const root = parseDirectory(await decompress(rootBytes, header.internalCompression));
  const leafSection = (header.leafDirectoryLength ?? 0) > 0 ? await read(header.leafDirectoryOffset, header.leafDirectoryLength!) : null;

  const tiles: TileEntry[] = [];
  const collect = async (entries: DirEntry[]) => {
    for (const e of entries) {
      if (e.runLength === 0) {
        if (!leafSection) throw new Error('PMTiles leaf directory missing');
        const leaf = leafSection.slice(e.offset, e.offset + e.length);
        await collect(parseDirectory(await decompress(leaf, header.internalCompression)));
      } else {
        // runLength > 1: consecutive tile ids that share identical bytes
        for (let k = 0; k < e.runLength; k++) tiles.push({ tileId: e.tileId + k, offset: e.offset, length: e.length });
      }
    }
  };
  await collect(root);
  tiles.sort((a, b) => a.offset - b.offset || a.tileId - b.tileId);
  return { header, tiles };
}

/** Groups tiles into contiguous byte ranges of roughly maxBytes each. */
export function planChunks(index: ArchiveIndex, maxBytes: number): Chunk[] {
  const base = index.header.tileDataOffset;
  const chunks: Chunk[] = [];
  let current: Chunk | null = null;
  for (const t of index.tiles) {
    const start = base + t.offset;
    const end = start + t.length;
    const tile = { tileId: t.tileId, start, length: t.length };
    if (current && start >= current.start && end <= current.end) {
      current.tiles.push(tile); // shares bytes already in this chunk
    } else if (current && start <= current.end && end - current.start <= maxBytes) {
      current.end = Math.max(current.end, end);
      current.tiles.push(tile);
    } else {
      current = { start, end, tiles: [tile] };
      chunks.push(current);
    }
  }
  return chunks;
}

/** Total bytes a full copy of the archive's tiles will take, counting shared bytes once. */
export function archiveBytes(chunks: Chunk[]): number {
  return chunks.reduce((sum, c) => sum + (c.end - c.start), 0);
}
