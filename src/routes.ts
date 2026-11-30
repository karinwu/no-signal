import type { LngLat } from './geo/greatCircle.ts';

export interface Airport {
  /** IATA code, e.g. "STL". */
  code: string;
  name: string;
  city: string;
  lngLat: LngLat;
}

export interface StripMapDefinition {
  /** Stable id, also the folder name of the Strip Map's published data. */
  id: string;
  origin: Airport;
  destination: Airport;
  /** Half the Corridor width. */
  halfWidthKm: number;
}

export const AIRPORTS: Record<'STL' | 'SEA', Airport> = {
  STL: {
    code: 'STL',
    name: 'St. Louis Lambert International',
    city: 'St. Louis',
    lngLat: [-90.37, 38.7486],
  },
  SEA: {
    code: 'SEA',
    name: 'Seattle-Tacoma International',
    city: 'Seattle',
    lngLat: [-122.3094, 47.4489],
  },
};

/** Phase 1 offers a single Strip Map. */
export const STRIP_MAPS: StripMapDefinition[] = [
  { id: 'stl-sea', origin: AIRPORTS.STL, destination: AIRPORTS.SEA, halfWidthKm: 75 },
];

export function findStripMap(id: string): StripMapDefinition | undefined {
  return STRIP_MAPS.find((m) => m.id === id);
}
