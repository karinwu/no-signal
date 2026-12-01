/**
 * Where published Strip Map data lives. Always /data on the app's own origin: Vite serves published/
 * there in development, and in production the Worker (worker/index.ts) serves it from R2.
 */
export const DATA_URL = (import.meta.env.VITE_DATA_URL as string | undefined)?.replace(/\/$/, '') ?? '/data';

/** The Overview pack, shared by every Strip Map. */
export const OVERVIEW_PACK = 'overview';

export const packUrl = (packId: string) => `${DATA_URL}/${packId}/imagery.pmtiles`;
export const assetUrl = (stripMapId: string, name: StripMapAsset) => `${DATA_URL}/${stripMapId}/${name}`;

export type StripMapAsset = 'labels.geojson' | 'pattern-notes.geojson';
export const STRIP_MAP_ASSETS: StripMapAsset[] = ['labels.geojson', 'pattern-notes.geojson'];

/** Overview tiles cover zoom 0-7; Corridor tiles zoom 8-12. */
export const OVERVIEW_MAX_ZOOM = 7;
export const CORRIDOR_MIN_ZOOM = 8;
export const CORRIDOR_MAX_ZOOM = 12;
