// Spherical-earth geometry for Routes and Corridors.
// Accuracy of the spherical model (~0.5%) is far finer than anything a traveler can see.

export const EARTH_RADIUS_KM = 6371.0088;

export type LngLat = [lng: number, lat: number];

const toRad = (deg: number) => (deg * Math.PI) / 180;
const toDeg = (rad: number) => (rad * 180) / Math.PI;

/** Normalizes a bearing to [0, 360). */
export const normalizeBearing = (deg: number) => ((deg % 360) + 360) % 360;

/** Great-circle distance in km. */
export function distanceKm(a: LngLat, b: LngLat): number {
  const [lng1, lat1] = [toRad(a[0]), toRad(a[1])];
  const [lng2, lat2] = [toRad(b[0]), toRad(b[1])];
  const h =
    Math.sin((lat2 - lat1) / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin((lng2 - lng1) / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Initial great-circle bearing from a to b, degrees clockwise from north. */
export function bearingDeg(a: LngLat, b: LngLat): number {
  const [lng1, lat1] = [toRad(a[0]), toRad(a[1])];
  const [lng2, lat2] = [toRad(b[0]), toRad(b[1])];
  const y = Math.sin(lng2 - lng1) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(lng2 - lng1);
  return normalizeBearing(toDeg(Math.atan2(y, x)));
}

/** The point reached by travelling distanceKm from start on the given bearing. */
export function destination(start: LngLat, bearing: number, distKm: number): LngLat {
  const lat1 = toRad(start[1]);
  const lng1 = toRad(start[0]);
  const d = distKm / EARTH_RADIUS_KM;
  const b = toRad(bearing);
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(b));
  const lng2 =
    lng1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat2));
  return [((toDeg(lng2) + 540) % 360) - 180, toDeg(lat2)];
}

/** The point a fraction f (0..1) of the way from a to b along the great circle. */
export function interpolate(a: LngLat, b: LngLat, f: number): LngLat {
  const [lng1, lat1] = [toRad(a[0]), toRad(a[1])];
  const [lng2, lat2] = [toRad(b[0]), toRad(b[1])];
  const delta = distanceKm(a, b) / EARTH_RADIUS_KM;
  if (delta === 0) return a;
  const A = Math.sin((1 - f) * delta) / Math.sin(delta);
  const B = Math.sin(f * delta) / Math.sin(delta);
  const x = A * Math.cos(lat1) * Math.cos(lng1) + B * Math.cos(lat2) * Math.cos(lng2);
  const y = A * Math.cos(lat1) * Math.sin(lng1) + B * Math.cos(lat2) * Math.sin(lng2);
  const z = A * Math.sin(lat1) + B * Math.sin(lat2);
  return [toDeg(Math.atan2(y, x)), toDeg(Math.atan2(z, Math.sqrt(x * x + y * y)))];
}

/** Points along the great circle from a to b, roughly every stepKm. */
export function densify(a: LngLat, b: LngLat, stepKm: number): LngLat[] {
  const n = Math.max(1, Math.ceil(distanceKm(a, b) / stepKm));
  return Array.from({ length: n + 1 }, (_, i) => interpolate(a, b, i / n));
}

export interface RoutePosition {
  /** Distance from the start, measured along the great circle (negative before the start). */
  alongKm: number;
  /** Signed distance from the great circle: positive to the right of travel. */
  crossKm: number;
  /** Shortest distance to the route segment (not the infinite great circle). */
  offRouteKm: number;
}

/** Where point p sits relative to the great-circle segment a -> b. */
export function routePosition(a: LngLat, b: LngLat, p: LngLat): RoutePosition {
  const d13 = distanceKm(a, p) / EARTH_RADIUS_KM;
  const theta13 = toRad(bearingDeg(a, p));
  const theta12 = toRad(bearingDeg(a, b));
  const crossAngle = Math.asin(Math.sin(d13) * Math.sin(theta13 - theta12));
  const alongAngle = Math.acos(Math.min(1, Math.max(-1, Math.cos(d13) / Math.cos(crossAngle))));
  const sign = Math.cos(theta13 - theta12) < 0 ? -1 : 1;
  const crossKm = crossAngle * EARTH_RADIUS_KM;
  const alongKm = sign * alongAngle * EARTH_RADIUS_KM;
  const total = distanceKm(a, b);
  let offRouteKm: number;
  if (alongKm < 0) offRouteKm = distanceKm(a, p);
  else if (alongKm > total) offRouteKm = distanceKm(b, p);
  else offRouteKm = Math.abs(crossKm);
  return { alongKm, crossKm, offRouteKm };
}

/** Course (bearing of travel) at a given distance along the route. */
export function courseAt(a: LngLat, b: LngLat, alongKm: number): number {
  const total = distanceKm(a, b);
  const f = Math.min(1, Math.max(0, alongKm / total));
  if (f >= 1) return normalizeBearing(bearingDeg(b, a) + 180);
  return bearingDeg(interpolate(a, b, f), b);
}

/**
 * Polygon (closed ring, counter-clockwise) covering every point within halfWidthKm of the
 * segment a -> b: a band along the great circle with round caps at both ends.
 */
export function corridorRing(a: LngLat, b: LngLat, halfWidthKm: number, stepKm = 20): LngLat[] {
  const spine = densify(a, b, stepKm);
  const right: LngLat[] = [];
  const left: LngLat[] = [];
  spine.forEach((p, i) => {
    const course = i < spine.length - 1 ? bearingDeg(p, spine[i + 1]) : normalizeBearing(bearingDeg(p, spine[i - 1]) + 180);
    right.push(destination(p, course + 90, halfWidthKm));
    left.push(destination(p, course - 90, halfWidthKm));
  });
  const capSteps = 16;
  const endCourse = normalizeBearing(bearingDeg(b, a) + 180);
  const startCourse = bearingDeg(a, b);
  const endCap: LngLat[] = [];
  for (let i = 1; i < capSteps; i++) endCap.push(destination(b, endCourse + 90 - (180 * i) / capSteps, halfWidthKm));
  const startCap: LngLat[] = [];
  for (let i = 1; i < capSteps; i++) startCap.push(destination(a, startCourse - 90 - (180 * i) / capSteps, halfWidthKm));
  // right side forward, cap around the destination, left side back, cap around the origin
  const ring = [...right, ...endCap, ...left.reverse(), ...startCap];
  ring.push(ring[0]);
  return ring;
}
