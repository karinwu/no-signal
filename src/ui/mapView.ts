import * as maplibregl from 'maplibre-gl';
import type { EaseToOptions, GeoJSONSource, LngLatLike } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import '../map/setup.ts';
import type { Feature, FeatureCollection, Geometry, Point } from 'geojson';
import { assetUrl, type StripMapAsset } from '../config.ts';
import { accuracy, age, esc, miles } from '../format.ts';
import { corridorRing, courseAt, densify, destination, distanceKm, routePosition, type LngLat } from '../geo/greatCircle.ts';
import { buildStyle, drawIcons } from '../map/style.ts';
import { registerTileProtocol } from '../map/tiles.ts';
import { GeolocationSource, isStale, SimulatedFlight, type PositionFix, type PositionSource } from '../position/position.ts';
import type { StripMapDefinition } from '../routes.ts';
import type { LabelProperties, PatternNoteProperties } from '../stripmap/labels.ts';
import { getAsset, stripMaps } from '../store/stripMaps.ts';

type Orientation = 'travel-up' | 'north-up';

const ATTRIBUTION =
  'Imagery: ESA WorldCover 2021, contains modified Copernicus Sentinel data (2021) · Labels: Natural Earth, © OpenStreetMap contributors, Wikidata';

async function loadAsset<T>(stripMapId: string, name: StripMapAsset, saved: boolean): Promise<T | undefined> {
  if (saved) return getAsset<T>(stripMapId, name);
  if (!navigator.onLine) return undefined;
  const res = await fetch(assetUrl(stripMapId, name)).catch(() => undefined);
  return res?.ok ? ((await res.json()) as T) : undefined;
}

const COMPASS_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10.5" fill="none" stroke="currentColor" stroke-width="1.5" opacity=".45"/><path d="M12 3.5 15.2 12H8.8z" fill="#ff5a4f"/><path d="M12 20.5 8.8 12h6.4z" fill="currentColor"/></svg>`;
const LOCATE_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4" fill="currentColor"/><circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 1v3M12 20v3M1 12h3M20 12h3" stroke="currentColor" stroke-width="2"/></svg>`;

export interface MapViewOptions {
  /** Simulated Flight instead of GPS: speed multiplier and starting fraction of the Route. */
  simulate?: { speed: number; from: number };
}

/** Renders a Strip Map full screen. Returns a function that tears the view down. */
export function renderMapView(root: HTMLElement, def: StripMapDefinition, options: MapViewOptions = {}): () => void {
  registerTileProtocol();
  const { origin, destination: dest } = def;
  const totalKm = distanceKm(origin.lngLat, dest.lngLat);

  root.innerHTML = `
    <div class="map-screen">
      <div class="map" role="region" aria-label="Strip Map"></div>
      <header class="map-top">
        <a class="icon-btn back" href="#/" aria-label="All maps"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg></a>
        <div class="map-title">
          <strong>${esc(origin.code)} → ${esc(dest.code)}</strong>
          <span class="map-subtitle"></span>
        </div>
      </header>
      <div class="map-controls">
        <button class="icon-btn orient" type="button">${COMPASS_SVG}</button>
        <button class="icon-btn locate" type="button" aria-label="Show my position">${LOCATE_SVG}</button>
      </div>
      <div class="status" hidden></div>
      <div class="note-card" role="dialog" aria-modal="false" hidden>
        <button class="note-close" type="button" aria-label="Close">×</button>
        <h2 class="note-title"></h2>
        <p class="note-side"></p>
        <p class="note-body"></p>
      </div>
      <div class="attribution">${esc(ATTRIBUTION)}</div>
    </div>`;

  const $ = <T extends HTMLElement>(sel: string) => root.querySelector<T>(sel)!;
  const subtitle = $('.map-subtitle');
  const orientBtn = $<HTMLButtonElement>('.orient');
  const locateBtn = $<HTMLButtonElement>('.locate');
  const statusEl = $('.status');
  const noteCard = $('.note-card');

  const spine = densify(origin.lngLat, dest.lngLat, 10);
  const midCourse = courseAt(origin.lngLat, dest.lngLat, totalKm / 2);
  const container = $('.map');

  /**
   * The camera that shows the whole Route Travel-up. fitBounds would fit the Route's rotated
   * bounding box, far larger than the Route itself, so fit the Route's length to the screen height.
   */
  const wholeRoute = () => {
    const a = maplibregl.MercatorCoordinate.fromLngLat(origin.lngLat);
    const b = maplibregl.MercatorCoordinate.fromLngLat(dest.lngLat);
    const lengthPx = Math.hypot(a.x - b.x, a.y - b.y) * 512; // at zoom 0
    const usable = Math.max(200, Math.min(container.clientHeight - 200, (container.clientWidth - 48) * 3));
    const center = new maplibregl.MercatorCoordinate((a.x + b.x) / 2, (a.y + b.y) / 2).toLngLat();
    return { center, zoom: Math.log2(usable / lengthPx), bearing: midCourse };
  };

  const map = new maplibregl.Map({
    container,
    style: buildStyle(def.id),
    ...wholeRoute(),
    maxZoom: 13.5,
    minZoom: 3,
    attributionControl: false,
    dragRotate: false,
    pitchWithRotate: false,
    renderWorldCopies: false,
  });
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();
  (window as unknown as { __map?: maplibregl.Map }).__map = map;

  let orientation: Orientation = 'travel-up';
  let source: PositionSource | undefined;
  let lastFix: PositionFix | undefined;
  let following = false;
  /** The zoom following keeps; each follow move carries it so a newer move never strands a zoom half-way. */
  let followZoom: number | undefined;
  let gpsError: string | undefined;
  let destroyed = false;
  let autoMove = false;

  /** Travel-up bearing for a point: the Route's course where the point is level with it. */
  const courseNear = (p: LngLat) => courseAt(origin.lngLat, dest.lngLat, routePosition(origin.lngLat, dest.lngLat, p).alongKm);
  const targetBearing = (p: LngLat) => (orientation === 'travel-up' ? courseNear(p) : 0);

  const move = (opts: EaseToOptions) => {
    autoMove = true;
    map.easeTo({ ...opts, duration: opts.duration ?? 600 });
    map.once('moveend', () => (autoMove = false));
  };

  const updateOrientButton = () => {
    const label = orientation === 'travel-up' ? 'Travel-up: switch to north-up' : 'North-up: switch to travel-up';
    orientBtn.setAttribute('aria-label', label);
    orientBtn.title = label;
    orientBtn.classList.toggle('active', orientation === 'travel-up');
    orientBtn.querySelector('svg')!.style.transform = `rotate(${-map.getBearing()}deg)`;
  };

  const renderFix = () => {
    const src = map.getSource<GeoJSONSource>('fix');
    if (!src) return;
    if (!lastFix || !source) {
      src.setData({ type: 'FeatureCollection', features: [] });
      return;
    }
    const stale = isStale(lastFix, source.now());
    const ring = Array.from({ length: 49 }, (_, i) => destination(lastFix!.lngLat, (i * 360) / 48, lastFix!.accuracyM / 1000));
    src.setData({
      type: 'FeatureCollection',
      features: [
        { type: 'Feature', properties: { stale }, geometry: { type: 'Polygon', coordinates: [ring as number[][]] } },
        { type: 'Feature', properties: { stale }, geometry: { type: 'Point', coordinates: [...lastFix.lngLat] } },
      ],
    });
  };

  const renderStatus = () => {
    locateBtn.classList.toggle('active', following);
    locateBtn.classList.toggle('searching', !!source && !lastFix);
    if (!source) {
      statusEl.hidden = true;
      return;
    }
    statusEl.hidden = false;
    const sim = options.simulate ? '<span class="tag">Simulated</span>' : '';
    if (!lastFix) {
      statusEl.className = 'status';
      statusEl.innerHTML = `<div class="status-line">${sim}<span>${esc(gpsError ?? 'Looking for GPS…')}</span></div>`;
      return;
    }
    const now = source.now();
    const stale = isStale(lastFix, now);
    const pos = routePosition(origin.lngLat, dest.lngLat, lastFix.lngLat);
    const remaining = Math.max(0, totalKm - Math.max(0, pos.alongKm));
    const outside = pos.offRouteKm > def.halfWidthKm;
    const first = stale ? `Last position ${age(now - lastFix.timestamp)}` : `GPS ${accuracy(lastFix.accuracyM)}`;
    const second = outside
      ? `Outside the detailed area · ${miles(pos.offRouteKm)} from route`
      : `${miles(remaining)} to ${esc(dest.code)}`;
    statusEl.className = `status${stale ? ' stale' : ''}${outside ? ' outside' : ''}`;
    statusEl.innerHTML = `<div class="status-line">${sim}<span>${first}</span></div><div class="status-line status-detail">${second}</div>`;
  };

  const onFix = (fix: PositionFix) => {
    const firstFix = !lastFix;
    lastFix = fix;
    gpsError = undefined;
    if (firstFix) startFollowing();
    renderFix();
    renderStatus();
    if (following && !isStale(fix, source!.now())) {
      move({ center: fix.lngLat as LngLatLike, bearing: targetBearing(fix.lngLat), zoom: followZoom, duration: firstFix ? 1200 : 450 });
    }
  };

  const startFollowing = () => {
    following = true;
    followZoom = Math.max(followZoom ?? map.getZoom(), 8);
  };

  const startPosition = () => {
    if (source) return;
    source = options.simulate ? new SimulatedFlight(def, options.simulate) : new GeolocationSource();
    source.start(onFix, (msg) => {
      gpsError = msg;
      renderStatus();
    });
    renderStatus();
  };

  // Ages the status text and turns the dot stale even when no new fixes arrive.
  const ticker = setInterval(() => {
    if (lastFix) {
      renderFix();
      renderStatus();
    }
  }, 1000);

  orientBtn.addEventListener('click', () => {
    orientation = orientation === 'travel-up' ? 'north-up' : 'travel-up';
    const c = map.getCenter();
    move({ bearing: targetBearing([c.lng, c.lat]) });
    updateOrientButton();
  });

  locateBtn.addEventListener('click', () => {
    if (!source) startPosition();
    startFollowing();
    if (lastFix) move({ center: lastFix.lngLat as LngLatLike, bearing: targetBearing(lastFix.lngLat), zoom: followZoom });
    renderStatus();
  });

  map.on('rotate', updateOrientButton);
  // A drag or pinch by the traveler stops following; our own camera moves do not.
  map.on('dragstart', () => {
    following = false;
    followZoom = undefined;
    renderStatus();
  });
  // A pinch or wheel zoom while following keeps following, at the traveler's new zoom.
  map.on('zoomend', (e) => {
    if (following && e.originalEvent) followZoom = map.getZoom();
  });
  map.on('moveend', () => {
    if (autoMove || orientation !== 'travel-up') return;
    const c = map.getCenter();
    const want = targetBearing([c.lng, c.lat]);
    const diff = Math.abs(((map.getBearing() - want + 540) % 360) - 180);
    if (diff > 1.5) move({ bearing: want, duration: 400 });
  });

  noteCard.querySelector('.note-close')!.addEventListener('click', () => (noteCard.hidden = true));
  map.on('click', 'notes', (e) => {
    const feature = e.features?.[0];
    const p = feature?.properties as PatternNoteProperties | undefined;
    if (!feature || !p) return;
    const at = (feature.geometry as Point).coordinates as LngLat;
    const pos = routePosition(origin.lngLat, dest.lngLat, at);
    noteCard.querySelector('.note-side')!.textContent = pos.offRouteKm < 8
      ? 'Right below the route'
      : `${pos.crossKm > 0 ? 'Right' : 'Left'} side of the plane · ${miles(pos.offRouteKm)} from the route`;
    noteCard.querySelector('.note-title')!.textContent = p.title;
    noteCard.querySelector('.note-body')!.textContent = p.body;
    noteCard.hidden = false;
  });
  map.on('mouseenter', 'notes', () => (map.getCanvas().style.cursor = 'pointer'));
  map.on('mouseleave', 'notes', () => (map.getCanvas().style.cursor = ''));

  map.on('load', async () => {
    for (const [name, image] of Object.entries(drawIcons())) map.addImage(name, image, { pixelRatio: 2 });
    map.getSource<GeoJSONSource>('route')!.setData({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: spine as number[][] } });
    map.getSource<GeoJSONSource>('corridorEdge')!.setData({
      type: 'Feature', properties: {},
      geometry: { type: 'LineString', coordinates: corridorRing(origin.lngLat, dest.lngLat, def.halfWidthKm) as number[][] },
    });
    map.getSource<GeoJSONSource>('airports')!.setData({
      type: 'FeatureCollection',
      features: [origin, dest].map((a): Feature<Point> => ({ type: 'Feature', properties: { code: a.code, name: a.name }, geometry: { type: 'Point', coordinates: [...a.lngLat] } })),
    });

    const saved = await stripMaps.isSaved(def.id);
    if (destroyed) return;
    subtitle.textContent = saved ? 'Saved · works offline' : navigator.onLine ? 'Not saved · needs internet' : 'Not saved · no connection';
    subtitle.classList.toggle('warn', !saved);

    const [labels, notes] = await Promise.all([
      loadAsset<FeatureCollection<Geometry, LabelProperties>>(def.id, 'labels.geojson', saved),
      loadAsset<FeatureCollection<Point, PatternNoteProperties>>(def.id, 'pattern-notes.geojson', saved),
    ]);
    if (destroyed) return;
    if (labels) {
      for (const f of labels.features) {
        const ft = f.properties.elevationFt;
        (f.properties as LabelProperties & { elevationLabel?: string }).elevationLabel = ft ? `${ft.toLocaleString('en-US')} ft` : '';
      }
      map.getSource<GeoJSONSource>('labels')!.setData(labels);
    }
    if (notes) map.getSource<GeoJSONSource>('notes')!.setData(notes);

    updateOrientButton();
    if (options.simulate) startPosition();
    else {
      // If location was already allowed, start straight away: in flight there is nobody to tap.
      const perm = await navigator.permissions?.query({ name: 'geolocation' }).catch(() => undefined);
      if (perm?.state === 'granted' && !destroyed) startPosition();
    }
  });

  return () => {
    destroyed = true;
    clearInterval(ticker);
    source?.stop();
    map.remove();
  };
}
