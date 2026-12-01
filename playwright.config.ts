import { defineConfig, devices } from '@playwright/test';

// End-to-end tests run against the production build (with its service worker) and the real
// published/ data, so build the imagery and labels first (see README).
// E2E_BASE_URL points them at a running server instead, e.g. `wrangler dev` or the deployed site.
const externalBaseUrl = process.env.E2E_BASE_URL;

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 5 * 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: externalBaseUrl ?? 'http://localhost:4173',
    // A phone in Chromium. iPhone behaviour (the Home Screen requirement) is tested separately by
    // overriding the user agent; Playwright's WebKit has no WebGL in headless mode here.
    ...devices['Pixel 7'],
    launchOptions: { args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] },
    serviceWorkers: 'allow',
    trace: 'retain-on-failure',
  },
  webServer: externalBaseUrl ? undefined : {
    command: 'npm run build && npx vite preview --port 4173 --strictPort',
    url: 'http://localhost:4173',
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
