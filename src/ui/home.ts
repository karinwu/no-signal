import { distanceKm } from '../geo/greatCircle.ts';
import { esc, megabytes, miles } from '../format.ts';
import { canSaveHere } from '../platform.ts';
import { STRIP_MAPS, type StripMapDefinition } from '../routes.ts';
import { stripMaps, type SaveState } from '../store/stripMaps.ts';

/** Renders the list of Strip Maps. Returns a function that tears the view down. */
export function renderHome(root: HTMLElement): () => void {
  root.innerHTML = `
    <main class="home">
      <header class="home-header">
        <h1 class="brand"><img class="brand-mark" src="/icon.svg" alt="" width="34" height="34" />No-Signal</h1>
        <p class="tagline">Maps for looking down. No roads, no clutter, no signal needed.</p>
      </header>
      <section class="strip-maps" aria-label="Strip Maps"></section>
      <footer class="home-footer">
        Save a map on the ground, then open it in airplane mode during your flight.
      </footer>
    </main>`;
  const list = root.querySelector<HTMLElement>('.strip-maps')!;
  const cleanups = STRIP_MAPS.map((def) => renderCard(list, def));
  return () => cleanups.forEach((c) => c());
}

function renderCard(list: HTMLElement, def: StripMapDefinition): () => void {
  const card = document.createElement('article');
  card.className = 'card';
  card.dataset.stripMap = def.id;
  const km = distanceKm(def.origin.lngLat, def.destination.lngLat);
  card.innerHTML = `
    <a class="card-route" href="#/map/${def.id}">
      <span class="codes">${esc(def.origin.code)}<span class="arrow" aria-label="to">→</span>${esc(def.destination.code)}</span>
      <span class="cities">${esc(def.origin.city)} to ${esc(def.destination.city)} · ${miles(km)}</span>
    </a>
    <div class="card-state" aria-live="polite"></div>
    <div class="card-actions"></div>`;
  list.append(card);

  const stateEl = card.querySelector<HTMLElement>('.card-state')!;
  const actions = card.querySelector<HTMLElement>('.card-actions')!;
  let sizeHint: number | undefined;
  let lastKind: SaveState['kind'] | undefined;

  const render = (state: SaveState) => {
    card.dataset.state = state.kind;
    switch (state.kind) {
      case 'not-saved':
        stateEl.innerHTML = `<span class="pill">Not saved</span> <span class="muted">${sizeHint ? `${megabytes(sizeHint)} download` : 'Needs internet to view'}</span>`;
        actions.innerHTML = canSaveHere()
          ? `<button class="btn primary" data-action="save">Save for offline</button><a class="btn" href="#/map/${def.id}">Preview map</a>`
          : `<p class="install-hint">To save maps on iPhone, first add No-Signal to your Home Screen: tap <strong>Share</strong>, then <strong>Add to Home Screen</strong>, and open it from there.</p><a class="btn" href="#/map/${def.id}">Preview map</a>`;
        if (sizeHint === undefined && navigator.onLine) {
          sizeHint = 0;
          void stripMaps.bytesNeeded(def.id).then((b) => {
            sizeHint = b;
            if (lastKind === 'not-saved') render(state);
          }).catch(() => undefined);
        }
        break;
      case 'saving':
      case 'paused': {
        const pct = state.total ? Math.floor((100 * state.done) / state.total) : 0;
        const label = state.kind === 'saving'
          ? (state.total ? `Saving… ${megabytes(state.done)} of ${megabytes(state.total)}` : 'Preparing…')
          : `Paused at ${megabytes(state.done)} of ${megabytes(state.total)}`;
        stateEl.innerHTML = `
          <div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><div style="width:${pct}%"></div></div>
          <span class="muted">${label}</span>
          ${state.kind === 'paused' && state.error ? `<p class="error">${esc(state.error)}</p>` : ''}`;
        actions.innerHTML = state.kind === 'saving'
          ? `<button class="btn" data-action="cancel">Pause</button>`
          : `<button class="btn primary" data-action="save">Resume saving</button><button class="btn danger" data-action="delete">Delete</button>`;
        break;
      }
      case 'saved':
        stateEl.innerHTML = `<span class="pill ok">Saved</span> <span class="muted">${megabytes(state.bytes)} · works offline</span>`;
        actions.innerHTML = `<a class="btn primary" href="#/map/${def.id}">Open map</a><button class="btn danger" data-action="delete">Delete</button>`;
        break;
    }
    lastKind = state.kind;
  };

  const onClick = async (e: Event) => {
    const action = (e.target as HTMLElement).closest<HTMLElement>('[data-action]')?.dataset.action;
    if (action === 'save') void stripMaps.save(def.id);
    if (action === 'cancel') stripMaps.cancel(def.id);
    if (action === 'delete' && confirm(`Delete the ${def.origin.code} to ${def.destination.code} map from this device?`)) {
      await stripMaps.remove(def.id);
      sizeHint = undefined;
    }
  };
  actions.addEventListener('click', onClick);
  const unsubscribe = stripMaps.subscribe(def.id, render);
  return () => {
    unsubscribe();
    actions.removeEventListener('click', onClick);
  };
}
