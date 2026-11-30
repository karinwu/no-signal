import { resolve } from 'node:path';
import sirv from 'sirv';
import { defineConfig, type Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

/**
 * Serves published/ (built by scripts/) at /data during development and preview, with byte-range
 * support, standing in for the R2 bucket used in production.
 */
function serveData(): Plugin {
  const handler = sirv(resolve('published'), { dev: true, etag: true });
  return {
    name: 'no-signal-data',
    // Block bodies matter: a function returned from these hooks would run as a post-middleware hook.
    configureServer(server) {
      server.middlewares.use('/data', handler);
    },
    configurePreviewServer(server) {
      server.middlewares.use('/data', handler);
    },
  };
}

export default defineConfig({
  plugins: [
    serveData(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon.svg', 'apple-touch-icon-180x180.png', 'fonts/**/*.pbf'],
      manifest: {
        name: 'No-Signal',
        short_name: 'No-Signal',
        description: 'Offline maps for looking down from a plane window.',
        theme_color: '#0d1319',
        background_color: '#0d1319',
        display: 'standalone',
        orientation: 'portrait',
        start_url: '/',
        icons: [
          { src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png' },
          { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png' },
          { src: 'maskable-icon-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // .mjs matters: MapLibre's web worker ships as one, and the map cannot draw offline without it.
        globPatterns: ['**/*.{js,mjs,css,html,svg,png,ico,pbf,webmanifest}'],
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/data\//],
        cleanupOutdatedCaches: true,
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
      },
    }),
  ],
  build: { target: 'es2022', chunkSizeWarningLimit: 1200 },
});
