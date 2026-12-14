import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import manifest from './package.json' with { type: 'json' }

const base = process.env.PORTABLE_BASE ?? '/'
const { version } = manifest
if (!/^\/(?:[a-zA-Z0-9_-]+\/)*$/.test(base))
  throw new Error('PORTABLE_BASE must be an absolute directory path')
export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  base,
  plugins: [
    react(),
    {
      name: 'portable-offline-shell',
      generateBundle(_options, bundle) {
        const files = [
          './',
          './index.html',
          './manifest.webmanifest',
          './app-icon-180.png',
          './app-icon-192.png',
          './app-icon-512.png',
          ...Object.keys(bundle)
            .filter((file) => /\.(js|css|svg|png|woff2)$/.test(file))
            .map((file) => `./${file}`),
        ]
        const revision = createHash('sha256')
          .update(
            JSON.stringify(bundle, (_key, value) =>
              typeof value === 'function' ? undefined : value,
            ),
          )
          .digest('hex')
          .slice(0, 16)
        const prefix = `dance-portable-${encodeURIComponent(base)}-`
        this.emitFile({
          type: 'asset',
          fileName: 'sw.js',
          source: `
const PREFIX = ${JSON.stringify(prefix)};
const CACHE = PREFIX + ${JSON.stringify(`${version}-${revision}`)};
const FILES = ${JSON.stringify(files)}.map(file => new URL(file, self.location.href).href);
self.addEventListener('install', event => event.waitUntil((async () => {
  const cache = await caches.open(CACHE);
  await cache.addAll(FILES.map(file => new Request(file, { cache: 'reload' })));
})()));
self.addEventListener('activate', event => event.waitUntil((async () => {
  for (const key of await caches.keys()) if (key.startsWith(PREFIX) && key !== CACHE) await caches.delete(key);
  await self.clients.claim();
})()));
self.addEventListener('message', event => { if (event.data === 'APPLY_UPDATE') event.waitUntil(self.skipWaiting()); });
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || !url.pathname.startsWith(new URL('./', self.location.href).pathname)) return;
  const key = event.request.mode === 'navigate' ? new URL('./index.html', self.location.href).href : url.href;
  if (!FILES.includes(key)) return;
  event.respondWith(caches.open(CACHE).then(async cache => (await cache.match(key)) || fetch(event.request)));
});
`,
        })
      },
    },
  ],
  server: {
    port: 4174,
    strictPort: true,
    host: '127.0.0.1',
    fs: { allow: [fileURLToPath(new URL('..', import.meta.url))] },
  },
  build: {
    outDir: fileURLToPath(new URL('../out/portable', import.meta.url)),
    emptyOutDir: true,
  },
})
