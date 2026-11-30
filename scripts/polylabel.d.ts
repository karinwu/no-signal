declare module 'polylabel' {
  /** Pole of inaccessibility: the interior point farthest from the polygon's edges. */
  export default function polylabel(polygon: number[][][], precision?: number): [number, number] & { distance: number };
}
