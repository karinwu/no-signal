import { expect, test, type Page } from '@playwright/test';

// The whole Phase 1a promise, as a traveler would live it: save on the ground, then use the
// map with no network at all, following a (simulated) position.

test.describe.configure({ mode: 'serial' });

const card = (page: Page) => page.locator('[data-strip-map="stl-sea"]');

/** RGBA of the map canvas pixel at the centre of the screen. */
async function centerPixel(page: Page): Promise<number[]> {
  return page.evaluate(async () => {
    const map = (window as unknown as { __map: import('maplibre-gl').Map }).__map;
    await new Promise<void>((resolve) => (map.loaded() ? resolve() : map.once('idle', () => resolve())));
    map.redraw();
    const canvas = map.getCanvas();
    const gl = canvas.getContext('webgl2')!;
    const px = new Uint8Array(4);
    gl.readPixels(canvas.width / 2, canvas.height / 2, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    return Array.from(px);
  });
}

test('saves STL to SEA, then works fully offline with a Simulated Flight', async ({ page, context }) => {
  await page.goto('/');
  // Let the service worker take control so the app shell is cached before we go offline.
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);

  await expect(card(page)).toHaveAttribute('data-state', 'not-saved');
  await expect(card(page).locator('.card-state')).toContainText(/MB download/);

  await card(page).getByRole('button', { name: 'Save for offline' }).click();
  await expect(card(page)).toHaveAttribute('data-state', 'saving');
  await expect(card(page)).toHaveAttribute('data-state', 'saved', { timeout: 4 * 60_000 });
  await expect(card(page).locator('.card-state')).toContainText('works offline');

  // Airplane mode.
  await context.setOffline(true);
  await page.reload();
  await expect(card(page)).toHaveAttribute('data-state', 'saved');

  await card(page).getByRole('link', { name: 'Open map' }).click();
  await expect(page.locator('.map-subtitle')).toHaveText('Saved · works offline');

  // Zoom into the Corridor over the Nebraska Sandhills: imagery must come from the device.
  await page.evaluate(() => {
    const map = (window as unknown as { __map: import('maplibre-gl').Map }).__map;
    map.jumpTo({ center: [-100.4, 42.6], zoom: 10 });
  });
  const land = await centerPixel(page);
  expect(land).not.toEqual([15, 36, 51, 255]); // not the empty sea colour
  expect(land[3]).toBe(255);

  // Simulated Flight, still offline: first a GPS gap (Stale Fix)...
  await page.goto('/?sim=120&from=0.29#/map/stl-sea');
  const status = page.locator('.status');
  await expect(status).toContainText('Simulated');
  await expect(status).toContainText(/GPS ±\d+ ft/);
  await expect(status).toContainText('to SEA');
  await expect(status).toHaveClass(/stale/, { timeout: 20_000 });
  await expect(status).toContainText('Last position');

  // ...then a detour outside the Corridor, where the Overview still shows the ground.
  await page.goto('/?sim=60&from=0.6#/map/stl-sea');
  await expect(status).toHaveClass(/outside/);
  await expect(status).toContainText('Outside the detailed area');
  const outside = await centerPixel(page);
  expect(outside).not.toEqual([15, 36, 51, 255]);
});

test('shows a Pattern Note with the side of the plane to look out of', async ({ page }) => {
  await page.goto('/#/map/stl-sea');
  await page.evaluate(() => {
    const map = (window as unknown as { __map: import('maplibre-gl').Map }).__map;
    map.jumpTo({ center: [-121.76, 46.85], zoom: 8 });
  });
  await page.waitForFunction(() => {
    const map = (window as unknown as { __map: import('maplibre-gl').Map }).__map;
    return map.queryRenderedFeatures({ layers: ['notes'] }).some((f) => f.properties.title === 'Mount Rainier');
  });
  const point = await page.evaluate(() => {
    const map = (window as unknown as { __map: import('maplibre-gl').Map }).__map;
    const p = map.project([-121.76, 46.85]);
    return { x: p.x, y: p.y };
  });
  await page.mouse.click(point.x, point.y);
  await expect(page.locator('.note-card')).toBeVisible();
  await expect(page.locator('.note-title')).toHaveText('Mount Rainier');
  await expect(page.locator('.note-side')).toContainText('Left side of the plane');
});

test.describe('on iPhone Safari outside the Home Screen app', () => {
  test.use({
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  });

  test('explains how to install instead of offering to save', async ({ page }) => {
    await page.goto('/');
    await expect(card(page).locator('.install-hint')).toContainText('Add to Home Screen');
    await expect(card(page).getByRole('button', { name: 'Save for offline' })).toHaveCount(0);
    await expect(card(page).getByRole('link', { name: 'Preview map' })).toBeVisible();
  });
});
