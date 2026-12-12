import { createServer } from 'node:http'
import { createServer as createSecureServer } from 'node:https'
import { readFile } from 'node:fs/promises'
import { fileURLToPath, URL } from 'node:url'
import path from 'node:path'

const root = fileURLToPath(new URL('../../out/portable/', import.meta.url))
const base = process.env.PORTABLE_BASE ?? '/'
if (!/^\/(?:[a-zA-Z0-9_-]+\/)*$/.test(base))
  throw new Error('Invalid PORTABLE_BASE')
const types = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript',
  css: 'text/css',
  png: 'image/png',
  svg: 'image/svg+xml',
  txt: 'text/plain; charset=utf-8',
  webmanifest: 'application/manifest+json',
}
const listener = (request, response) => {
  void (async () => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    const relative = url.pathname.startsWith(base)
      ? url.pathname.slice(base.length)
      : '!'
    const file = relative === '' ? 'index.html' : relative
    if (
      request.method !== 'GET' ||
      !/^(?:index\.html|sw\.js|(?:jsqr|zipjs)-LICENSE\.txt|manifest\.webmanifest|app-icon-\d+\.png|assets\/[a-zA-Z0-9_.-]+\.(?:js|css|svg|png))$/.test(
        file,
      )
    ) {
      response.writeHead(404)
      response.end()
      return
    }
    const bytes = await readFile(path.join(root, file))
    response.writeHead(200, {
      'Content-Type':
        types[file.split('.').pop()] ?? 'application/octet-stream',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    })
    response.end(bytes)
  })().catch(() => {
    if (!response.headersSent) response.writeHead(404)
    response.end()
  })
}
const cert = process.env.DANCE_PWA_CERT
const key = process.env.DANCE_PWA_KEY
if (!!cert !== !!key)
  throw new Error('DANCE_PWA_CERT and DANCE_PWA_KEY must both be set')
const server = cert
  ? createSecureServer(
      { cert: await readFile(cert), key: await readFile(key) },
      listener,
    )
  : createServer(listener)
const port = Number(process.env.PORTABLE_PORT ?? 4174)
const host = process.env.PORTABLE_HOST ?? '127.0.0.1'
server.listen(port, host, () =>
  console.log(
    `Portable PWA: ${cert ? 'https' : 'http'}://${host}:${port}${base}`,
  ),
)
