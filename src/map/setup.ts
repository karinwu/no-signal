// MapLibre finds its web worker next to its own module by default, which breaks once Vite
// bundles or pre-bundles it. Point it at the worker file Vite emits instead.
import { setWorkerUrl } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';

setWorkerUrl(workerUrl);
