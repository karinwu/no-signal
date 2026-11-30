import type { ExpressionSpecification, StyleSpecification } from '@maplibre/maplibre-gl-style-spec';
import type { FeatureCollection } from 'geojson';
import { CORRIDOR_MAX_ZOOM, CORRIDOR_MIN_ZOOM, OVERVIEW_MAX_ZOOM, OVERVIEW_PACK } from '../config.ts';
import { tileUrl } from './tiles.ts';

const EMPTY: FeatureCollection = { type: 'FeatureCollection', features: [] };

export const COLORS = {
  sea: '#0f2433',
  water: '#a9d8ff',
  land: '#f4efe6',
  region: '#fff6e0',
  halo: 'rgba(10, 16, 22, 0.85)',
  note: '#ffb547',
  route: '#ffffff',
  fix: '#3ea6ff',
  staleFix: '#9aa7b3',
};

const FONT = { regular: ['Noto Sans Regular'], italic: ['Noto Sans Italic'], medium: ['Noto Sans Medium'] };

/** Feature filter: show a Label from its minZoom on. */
const fromMinZoom: ExpressionSpecification = ['>=', ['zoom'], ['get', 'minZoom']];

export function buildStyle(stripMapId: string): StyleSpecification {
  const glyphs = `${location.origin}${import.meta.env.BASE_URL}fonts/{fontstack}/{range}.pbf`;
  return {
    version: 8,
    glyphs,
    sources: {
      overview: { type: 'raster', tiles: [tileUrl(OVERVIEW_PACK)], tileSize: 256, minzoom: 0, maxzoom: OVERVIEW_MAX_ZOOM },
      corridor: { type: 'raster', tiles: [tileUrl(stripMapId)], tileSize: 256, minzoom: CORRIDOR_MIN_ZOOM, maxzoom: CORRIDOR_MAX_ZOOM },
      corridorEdge: { type: 'geojson', data: EMPTY },
      route: { type: 'geojson', data: EMPTY },
      labels: { type: 'geojson', data: EMPTY },
      notes: { type: 'geojson', data: EMPTY },
      airports: { type: 'geojson', data: EMPTY },
      fix: { type: 'geojson', data: EMPTY },
    },
    layers: [
      { id: 'sea', type: 'background', paint: { 'background-color': COLORS.sea } },
      { id: 'overview', type: 'raster', source: 'overview', paint: { 'raster-fade-duration': 0 } },
      { id: 'corridor', type: 'raster', source: 'corridor', minzoom: CORRIDOR_MIN_ZOOM - 0.5, paint: { 'raster-fade-duration': 150 } },
      {
        id: 'corridor-edge', type: 'line', source: 'corridorEdge',
        paint: { 'line-color': '#ffffff', 'line-opacity': 0.35, 'line-width': 1, 'line-dasharray': [2, 3] },
      },
      {
        id: 'route', type: 'line', source: 'route',
        paint: { 'line-color': COLORS.route, 'line-opacity': 0.75, 'line-width': ['interpolate', ['linear'], ['zoom'], 4, 1.5, 10, 2.5], 'line-dasharray': [4, 3] },
      },
      {
        id: 'regions', type: 'symbol', source: 'labels', maxzoom: 9,
        filter: ['all', ['==', ['get', 'kind'], 'region'], fromMinZoom],
        layout: {
          'text-field': ['upcase', ['get', 'name']], 'text-font': FONT.medium, 'text-size': ['interpolate', ['linear'], ['zoom'], 5, 12, 8, 15],
          'text-letter-spacing': 0.25, 'text-max-width': 8, 'symbol-sort-key': ['get', 'minZoom'],
        },
        paint: { 'text-color': COLORS.region, 'text-opacity': 0.85, 'text-halo-color': COLORS.halo, 'text-halo-width': 1.5, 'text-halo-blur': 0.5 },
      },
      {
        id: 'rivers', type: 'symbol', source: 'labels',
        filter: ['all', ['==', ['get', 'kind'], 'river'], fromMinZoom],
        layout: {
          'symbol-placement': 'line', 'symbol-spacing': 400, 'text-field': ['get', 'name'], 'text-font': FONT.italic,
          'text-size': ['interpolate', ['linear'], ['zoom'], 6, 11, 11, 14], 'text-letter-spacing': 0.05, 'symbol-sort-key': ['get', 'minZoom'],
        },
        paint: { 'text-color': COLORS.water, 'text-halo-color': COLORS.halo, 'text-halo-width': 1.4 },
      },
      {
        id: 'lakes', type: 'symbol', source: 'labels',
        filter: ['all', ['==', ['get', 'kind'], 'lake'], fromMinZoom],
        layout: { 'text-field': ['get', 'name'], 'text-font': FONT.italic, 'text-size': 12, 'text-max-width': 7, 'symbol-sort-key': ['get', 'minZoom'] },
        paint: { 'text-color': COLORS.water, 'text-halo-color': COLORS.halo, 'text-halo-width': 1.4 },
      },
      {
        id: 'peaks', type: 'symbol', source: 'labels',
        filter: ['all', ['==', ['get', 'kind'], 'peak'], fromMinZoom],
        layout: {
          'icon-image': 'peak', 'icon-size': 0.7, 'icon-allow-overlap': false,
          'text-field': ['format', ['get', 'name'], {}, '\n', {}, ['get', 'elevationLabel'], { 'font-scale': 0.85 }],
          'text-font': FONT.regular, 'text-size': 12, 'text-anchor': 'top', 'text-offset': [0, 0.6], 'text-max-width': 9,
          'symbol-sort-key': ['get', 'minZoom'],
        },
        paint: { 'text-color': COLORS.land, 'text-halo-color': COLORS.halo, 'text-halo-width': 1.4 },
      },
      {
        id: 'notes', type: 'symbol', source: 'notes',
        layout: {
          'icon-image': 'note', 'icon-size': 0.5, 'icon-allow-overlap': true, 'text-allow-overlap': false, 'text-optional': true,
          'text-field': ['get', 'title'], 'text-font': FONT.medium, 'text-size': 12, 'text-anchor': 'left', 'text-offset': [1.1, 0], 'text-max-width': 12,
        },
        paint: { 'text-color': COLORS.note, 'text-halo-color': COLORS.halo, 'text-halo-width': 1.6 },
      },
      {
        id: 'airports', type: 'symbol', source: 'airports',
        layout: {
          'icon-image': 'airport', 'icon-size': 0.5, 'icon-allow-overlap': true, 'text-allow-overlap': true,
          'text-field': ['get', 'code'], 'text-font': FONT.medium, 'text-size': 13, 'text-anchor': 'top', 'text-offset': [0, 0.9],
        },
        paint: { 'text-color': '#ffffff', 'text-halo-color': COLORS.halo, 'text-halo-width': 1.6 },
      },
      {
        id: 'fix-accuracy', type: 'fill', source: 'fix', filter: ['==', ['geometry-type'], 'Polygon'],
        paint: { 'fill-color': ['case', ['get', 'stale'], COLORS.staleFix, COLORS.fix], 'fill-opacity': 0.15 },
      },
      {
        id: 'fix', type: 'circle', source: 'fix', filter: ['==', ['geometry-type'], 'Point'],
        paint: {
          'circle-radius': 7, 'circle-color': ['case', ['get', 'stale'], COLORS.staleFix, COLORS.fix],
          'circle-opacity': ['case', ['get', 'stale'], 0.6, 1], 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2.5,
          'circle-stroke-opacity': ['case', ['get', 'stale'], 0.6, 1], 'circle-pitch-alignment': 'map',
        },
      },
    ],
  };
}

/** Small icons drawn at runtime so the app ships no sprite sheet. Drawn at 2x for sharp screens. */
export function drawIcons(): Record<string, ImageData> {
  const draw = (size: number, paint: (ctx: CanvasRenderingContext2D) => void) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    paint(ctx);
    return ctx.getImageData(0, 0, size, size);
  };
  return {
    peak: draw(28, (ctx) => {
      ctx.beginPath();
      ctx.moveTo(14, 4);
      ctx.lineTo(25, 23);
      ctx.lineTo(3, 23);
      ctx.closePath();
      ctx.fillStyle = COLORS.land;
      ctx.strokeStyle = COLORS.halo;
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.fill();
    }),
    note: draw(32, (ctx) => {
      ctx.beginPath();
      ctx.arc(16, 16, 11, 0, Math.PI * 2);
      ctx.fillStyle = COLORS.note;
      ctx.strokeStyle = COLORS.halo;
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.fill();
      ctx.fillStyle = '#2a1a00';
      ctx.font = 'bold 16px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('i', 16, 17);
    }),
    airport: draw(28, (ctx) => {
      ctx.beginPath();
      ctx.arc(14, 14, 8, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = COLORS.halo;
      ctx.lineWidth = 4;
      ctx.stroke();
      ctx.fill();
      ctx.beginPath();
      ctx.arc(14, 14, 3.5, 0, Math.PI * 2);
      ctx.fillStyle = '#10161d';
      ctx.fill();
    }),
  };
}
