import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'
import { randomBytes } from 'node:crypto'

const developmentNonce = randomBytes(18).toString('base64')

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    build: { rollupOptions: { input: resolve('electron/main/index.ts') } },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: resolve('electron/preload/index.ts'),
        output: { format: 'cjs', entryFileNames: 'index.cjs' },
      },
    },
  },
  renderer: {
    root: '.',
    plugins: [
      react(),
      {
        name: 'development-csp',
        apply: 'serve',
        config: () => ({ html: { cspNonce: developmentNonce } }),
        transformIndexHtml: (html) =>
          html.replace(
            "script-src 'self'",
            `script-src 'self' 'nonce-${developmentNonce}'`,
          ),
      },
    ],
    build: {
      rollupOptions: {
        input: {
          desktop: resolve('index.html'),
          remote: resolve('remote.html'),
        },
      },
    },
  },
})
