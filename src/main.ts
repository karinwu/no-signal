import { registerSW } from 'virtual:pwa-register';
import './style.css';
import { findStripMap } from './routes.ts';
import { renderHome } from './ui/home.ts';
import { renderMapView, type MapViewOptions } from './ui/mapView.ts';

// The app shell updates itself in the background; Saved Strip Maps live in IndexedDB and are untouched.
registerSW({ immediate: true });

const root = document.getElementById('app')!;
let teardown: (() => void) | undefined;

/** ?sim or ?sim=<speed>&from=<0..1> runs a Simulated Flight instead of using GPS. */
function simulateOption(): MapViewOptions['simulate'] {
  const params = new URLSearchParams(location.search);
  if (!params.has('sim')) return undefined;
  return { speed: Number(params.get('sim')) || 60, from: Math.min(1, Math.max(0, Number(params.get('from')) || 0)) };
}

function route() {
  teardown?.();
  teardown = undefined;
  const m = /^#\/map\/([\w-]+)$/.exec(location.hash);
  const def = m ? findStripMap(m[1]) : undefined;
  if (def) {
    document.title = `${def.origin.code} → ${def.destination.code} · No-Signal`;
    teardown = renderMapView(root, def, { simulate: simulateOption() });
  } else {
    if (location.hash && location.hash !== '#/') history.replaceState(null, '', '#/');
    document.title = 'No-Signal';
    teardown = renderHome(root);
  }
}

window.addEventListener('hashchange', route);
route();
