import { describe, expect, it } from 'vitest';
import { AIRPORTS } from '../routes.ts';
import {
  bearingDeg,
  corridorRing,
  courseAt,
  destination,
  distanceKm,
  interpolate,
  routePosition,
} from './greatCircle.ts';

const STL = AIRPORTS.STL.lngLat;
const SEA = AIRPORTS.SEA.lngLat;

describe('great circle STL -> SEA', () => {
  it('has the published great-circle distance (about 1,709 mi / 2,750 km)', () => {
    expect(distanceKm(STL, SEA)).toBeGreaterThan(2735);
    expect(distanceKm(STL, SEA)).toBeLessThan(2760);
  });

  it('heads north-west and turns more westerly en route', () => {
    const start = bearingDeg(STL, SEA);
    const end = courseAt(STL, SEA, distanceKm(STL, SEA));
    expect(start).toBeGreaterThan(290);
    expect(start).toBeLessThan(310);
    expect(end).toBeLessThan(start);
  });

  it('places the midpoint north of the straight lat/lng line (great circles bulge poleward)', () => {
    const mid = interpolate(STL, SEA, 0.5);
    expect(mid[1]).toBeGreaterThan((STL[1] + SEA[1]) / 2);
  });

  it('measures along-track and cross-track distance', () => {
    const mid = interpolate(STL, SEA, 0.5);
    const course = courseAt(STL, SEA, distanceKm(STL, SEA) / 2);
    const rightOf = destination(mid, course + 90, 50);
    const pos = routePosition(STL, SEA, rightOf);
    expect(pos.crossKm).toBeCloseTo(50, 0);
    expect(pos.alongKm).toBeCloseTo(distanceKm(STL, SEA) / 2, -1);
    expect(pos.offRouteKm).toBeCloseTo(50, 0);
  });

  it('measures off-route distance past the ends as distance to the airport', () => {
    const beyond = destination(SEA, courseAt(STL, SEA, 1e9), 30);
    const pos = routePosition(STL, SEA, beyond);
    expect(pos.alongKm).toBeGreaterThan(distanceKm(STL, SEA));
    expect(pos.offRouteKm).toBeCloseTo(30, 0);
  });

  it('builds a closed corridor whose every vertex is the half width away from the route', () => {
    const ring = corridorRing(STL, SEA, 75);
    expect(ring[0]).toEqual(ring[ring.length - 1]);
    for (const p of ring) expect(routePosition(STL, SEA, p).offRouteKm).toBeCloseTo(75, -1);
  });
});
