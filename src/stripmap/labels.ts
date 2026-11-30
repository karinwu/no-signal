/** Properties of a feature in a Strip Map's labels.geojson. */
export interface LabelProperties {
  kind: 'river' | 'lake' | 'region' | 'peak';
  name: string;
  /** The map zoom at which this Label first appears. */
  minZoom: number;
  /** Peaks only. */
  elevationFt?: number;
}

/** Properties of a feature in a Strip Map's pattern-notes.geojson. */
export interface PatternNoteProperties {
  title: string;
  body: string;
}
