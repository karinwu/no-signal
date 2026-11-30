import { courseAt, destination, distanceKm, interpolate, type LngLat } from '../geo/greatCircle.ts';
import type { StripMapDefinition } from '../routes.ts';

export interface PositionFix {
  lngLat: LngLat;
  /** 95%-ish radius reported by the device, in metres. */
  accuracyM: number;
  /** When the fix was taken, in the source's clock (ms). */
  timestamp: number;
}

export interface PositionSource {
  start(onFix: (fix: PositionFix) => void, onError: (message: string) => void): void;
  stop(): void;
  /** The source's current time, so a Simulated Flight can run faster than real time. */
  now(): number;
}

/** A Position Fix becomes a Stale Fix once it is this old or this inaccurate. */
export const STALE_AFTER_MS = 60_000;
export const STALE_ACCURACY_M = 3_000;

export const isStale = (fix: PositionFix, now: number) => now - fix.timestamp > STALE_AFTER_MS || fix.accuracyM > STALE_ACCURACY_M;

/** The device's GPS. Works with no network; the first fix through a plane window can take minutes. */
export class GeolocationSource implements PositionSource {
  private watchId: number | undefined;

  start(onFix: (fix: PositionFix) => void, onError: (message: string) => void) {
    if (!('geolocation' in navigator)) {
      onError('This device has no location service.');
      return;
    }
    this.watchId = navigator.geolocation.watchPosition(
      (p) => onFix({ lngLat: [p.coords.longitude, p.coords.latitude], accuracyM: p.coords.accuracy, timestamp: p.timestamp }),
      (err) => onError(err.code === err.PERMISSION_DENIED ? 'Location permission is off for this app.' : 'Still looking for GPS. Keep the phone near the window.'),
      { enableHighAccuracy: true, maximumAge: 0 },
    );
  }

  stop() {
    if (this.watchId !== undefined) navigator.geolocation.clearWatch(this.watchId);
    this.watchId = undefined;
  }

  now() {
    return Date.now();
  }
}

export interface SimulatedFlightOptions {
  /** How many times faster than real time. */
  speed: number;
  /** Where along the Route to start, 0..1. */
  from: number;
}

const CRUISE_KMH = 800;
/** Stretches of the flight (as fractions of the Route) where the simulation misbehaves on purpose. */
export const SIM_GPS_GAP: [number, number] = [0.3, 0.33];
export const SIM_DETOUR: [number, number] = [0.55, 0.65];
const SIM_DETOUR_KM = 140;

/**
 * A made-up flight along the Route for trying the in-flight view on the ground. It loses GPS
 * for a while (a Stale Fix) and later detours well outside the Corridor and back.
 */
export class SimulatedFlight implements PositionSource {
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly startReal = Date.now();
  private readonly totalKm: number;

  constructor(private readonly map: StripMapDefinition, private readonly options: SimulatedFlightOptions) {
    this.totalKm = distanceKm(map.origin.lngLat, map.destination.lngLat);
  }

  /** Simulated time: starts at real time and runs `speed` times faster. */
  now() {
    return this.startReal + (Date.now() - this.startReal) * this.options.speed;
  }

  /** Where the simulated plane is at the given simulated time. */
  positionAt(simNow: number): LngLat {
    const f = this.fractionAt(simNow);
    const { origin, destination: dest } = this.map;
    const onRoute = interpolate(origin.lngLat, dest.lngLat, f);
    const [a, b] = SIM_DETOUR;
    if (f <= a || f >= b) return onRoute;
    const off = SIM_DETOUR_KM * Math.sin((Math.PI * (f - a)) / (b - a));
    return destination(onRoute, courseAt(origin.lngLat, dest.lngLat, f * this.totalKm) + 90, off);
  }

  /** Fraction of the Route flown (0..1) at the given simulated time. */
  fractionAt(simNow: number): number {
    const flownKm = this.options.from * this.totalKm + ((simNow - this.startReal) / 3_600_000) * CRUISE_KMH;
    return Math.min(1, Math.max(0, flownKm / this.totalKm));
  }

  start(onFix: (fix: PositionFix) => void) {
    const tick = () => {
      const now = this.now();
      const f = this.fractionAt(now);
      if (f > SIM_GPS_GAP[0] && f < SIM_GPS_GAP[1]) return; // no fixes: the dot goes stale
      onFix({ lngLat: this.positionAt(now), accuracyM: 12, timestamp: now });
    };
    tick();
    this.timer = setInterval(tick, 500);
  }

  stop() {
    clearInterval(this.timer);
  }
}
