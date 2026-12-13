import { BrowserWindow, screen, session } from 'electron'
import { access, readFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { CD_CATALOG_API_PATH } from '../../../shared/cd-catalog'
import {
  EMPTY_PREVIEW_QUERY,
  PREVIEW_VIEWPORTS,
  type PreviewMode,
  type PreviewViewport,
} from '../../../shared/preview'
import {
  cdCatalogRequest,
  fetchCdCatalog,
  fetchCdCatalogCover,
} from './cd-catalog'

const types: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript',
  css: 'text/css',
  png: 'image/png',
  svg: 'image/svg+xml',
  txt: 'text/plain; charset=utf-8',
  webmanifest: 'application/manifest+json',
}

// A dedicated loopback origin and partition keep the built PWA independent of
// both the desktop renderer and the user's browser. No desktop preload is used.
export class PortablePreview {
  private readonly windows = new Map<PreviewMode, BrowserWindow>()
  private server: Server | null = null
  private opening: Promise<void> | null = null
  private closing = Promise.resolve()
  private generation = 0
  readonly origin: string
  constructor(
    private readonly root: string,
    profile: string,
  ) {
    // Stable across restarts, while independent test profiles use different
    // origins and do not contend with an already running development app.
    const port =
      49152 +
      (createHash('sha256').update(profile).digest().readUInt16BE(0) % 16384)
    this.origin = `http://127.0.0.1:${port}`
  }
  get activeOrigin() {
    return this.server ? this.origin : null
  }

  async open(
    viewport: PreviewViewport,
    parent: BrowserWindow,
    mode: PreviewMode,
  ): Promise<void> {
    await this.closing
    while (this.opening) await this.opening
    if (parent.isDestroyed()) throw new Error('アプリの画面が閉じられました。')
    const window = this.windows.get(mode)
    if (window && !window.isDestroyed()) {
      this.resize(window, viewport, parent, mode)
      if (window.isMinimized()) window.restore()
      window.focus()
      return
    }
    this.opening = this.create(viewport, parent, mode)
    try {
      await this.opening
    } finally {
      this.opening = null
    }
  }

  private resize(
    window: BrowserWindow,
    viewport: PreviewViewport,
    parent: BrowserWindow,
    mode: PreviewMode,
  ) {
    const size = PREVIEW_VIEWPORTS[viewport]
    const area = screen.getDisplayMatching(parent.getBounds()).workArea
    window.setContentSize(
      Math.min(size.width, area.width),
      Math.min(size.height, Math.max(480, area.height - 60)),
    )
    const label = mode === 'empty' ? '空のテスト画面' : 'テスト画面'
    window.setTitle(`Portable版 ${label} · ${size.label}`)
  }

  private async start() {
    if (this.server) return
    await access(path.join(this.root, 'index.html')).catch(() => {
      throw new Error(
        'Portable版のビルドが見つかりません。npm run portable:build を実行してください。',
      )
    })
    const server = createServer((request, response) => {
      void (async () => {
        const url = new URL(request.url ?? '/', this.origin)
        if (
          request.headers.host !== new URL(this.origin).host ||
          request.method !== 'GET'
        ) {
          response.writeHead(404).end()
          return
        }
        if (url.pathname === CD_CATALOG_API_PATH) {
          if (request.headers['sec-fetch-site'] !== 'same-origin') {
            response.writeHead(403).end()
            return
          }
          const send = (status: number, payload: object) =>
            response
              .writeHead(status, {
                'Content-Type': 'application/json; charset=utf-8',
                'Cache-Control': 'no-store',
                'X-Content-Type-Options': 'nosniff',
              })
              .end(JSON.stringify(payload))
          const query = cdCatalogRequest(url.searchParams)
          if (!query) {
            send(400, {
              message: 'CDの品番または曲目ページを確認してください。',
            })
            return
          }
          const { reference, cover } = query
          try {
            send(
              200,
              cover
                ? { image: await fetchCdCatalogCover(reference, cover) }
                : { html: await fetchCdCatalog(reference) },
            )
          } catch (error) {
            send(502, {
              message:
                error instanceof Error
                  ? error.message
                  : '曲目表を取得できませんでした。',
            })
          }
          return
        }
        const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1)
        if (
          (url.search &&
            !(url.pathname === '/' && url.search === EMPTY_PREVIEW_QUERY)) ||
          !/^(?:index\.html|sw\.js|manifest\.webmanifest|(?:jsqr|zipjs)-LICENSE\.txt|app-icon-\d+\.png|assets\/[a-zA-Z0-9_.-]+\.(?:js|css|svg|png|woff2))$/.test(
            file,
          )
        ) {
          response.writeHead(404).end()
          return
        }
        const bytes = await readFile(path.join(this.root, file))
        response
          .writeHead(200, {
            'Content-Type':
              types[path.extname(file).slice(1)] ?? 'application/octet-stream',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
          })
          .end(
            file === 'index.html'
              ? bytes
                  .toString('utf8')
                  .replace('<html', '<html data-portable-preview="true"')
              : bytes,
          )
      })().catch(() => {
        if (!response.headersSent) response.writeHead(404)
        response.end()
      })
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', () =>
        reject(
          new Error(
            'テスト画面の待ち受けを開始できません。他のテスト画面を終了して再試行してください。',
          ),
        ),
      )
      server.listen(Number(new URL(this.origin).port), '127.0.0.1', resolve)
    })
    this.server = server
  }

  private async create(
    viewport: PreviewViewport,
    parent: BrowserWindow,
    mode: PreviewMode,
  ) {
    const generation = this.generation
    const previewURL = `${this.origin}/${mode === 'empty' ? EMPTY_PREVIEW_QUERY : ''}`
    await this.start()
    if (generation !== this.generation || parent.isDestroyed()) {
      await this.close()
      return
    }
    const previewSession = session.fromPartition(
      mode === 'empty'
        ? `portable-empty-preview-${randomUUID()}`
        : 'persist:portable-preview',
    )
    const networkPermissions = new Set([
      'local-network-access',
      'local-network',
      'loopback-network',
    ])
    previewSession.setPermissionRequestHandler(
      (contents, permission, callback) =>
        callback(
          contents.getURL().startsWith(previewURL) &&
            networkPermissions.has(permission),
        ),
    )
    previewSession.setPermissionCheckHandler(
      (contents, permission) =>
        !!contents &&
        contents.getURL().startsWith(previewURL) &&
        networkPermissions.has(permission),
    )
    const window = new BrowserWindow({
      width: 430,
      height: 840,
      minWidth: 320,
      minHeight: 480,
      backgroundColor: '#f7f8fc',
      show: false,
      webPreferences: {
        session: previewSession,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webSecurity: true,
      },
    })
    this.windows.set(mode, window)
    window.on('page-title-updated', (event) => event.preventDefault())
    this.resize(window, viewport, parent, mode)
    window.setMenuBarVisibility(false)
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.webContents.on('will-navigate', (event) => {
      if (event.url !== previewURL) event.preventDefault()
    })
    window.webContents.on('will-attach-webview', (event) =>
      event.preventDefault(),
    )
    window.on('closed', () => {
      if (this.windows.get(mode) === window) this.windows.delete(mode)
      if (mode === 'empty')
        void previewSession.clearStorageData().catch(() => {})
    })
    try {
      await window.loadURL(previewURL)
      if (!window.isDestroyed()) window.show()
    } catch {
      if (!window.isDestroyed()) window.destroy()
      if (!this.windows.size) await this.close()
      throw new Error('Portable版のテスト画面を開けませんでした。')
    }
  }

  close(): Promise<void> {
    this.generation++
    for (const window of this.windows.values()) {
      if (!window.isDestroyed()) window.destroy()
    }
    this.windows.clear()
    const server = this.server
    this.server = null
    this.closing = this.closing.then(
      () =>
        new Promise<void>((resolve) => {
          if (!server) {
            resolve()
            return
          }
          server.close(() => resolve())
          server.closeAllConnections()
        }),
    )
    return this.closing
  }
}
