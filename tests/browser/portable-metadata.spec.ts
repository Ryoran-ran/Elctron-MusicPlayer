import { test, expect, webkit } from '@playwright/test'
import { build } from 'esbuild'
import type * as Storage from '../../portable/src/storage/library'
import type { RemoteLibrary } from '../../shared/remote'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

declare global {
  interface Window {
    MetadataStorage: typeof Storage
  }
}

test('saved metadata transactions isolate PCs, preserve media and local files, cancel safely and never recreate deleted songs', async () => {
  const profile = await mkdtemp(path.join(tmpdir(), 'dance-metadata-webkit-'))
  const browser = await webkit.launchPersistentContext(profile)
  try {
    const page = await browser.newPage()
    await page.route('https://metadata.test/**', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: '<title>metadata</title>',
      }),
    )
    await page.goto('https://metadata.test/')
    const bundle = await build({
      entryPoints: ['portable/src/storage/library.ts'],
      bundle: true,
      platform: 'browser',
      format: 'iife',
      globalName: 'MetadataStorage',
      write: false,
    })
    await page.addScriptTag({ content: bundle.outputFiles[0].text })
    const result = await page.evaluate(async () => {
      let step = 'initialize'
      let storageError = ''
      try {
        const api = window.MetadataStorage
        const db = await api.openLibrary()
        db.addEventListener('error', (event) => {
          const error = (event.target as IDBRequest).error
          storageError = `${error?.name}: ${error?.message}`
        })
        db.addEventListener('abort', (event) => {
          const error = (event.target as IDBTransaction).error
          storageError = `${error?.name}: ${error?.message}`
        })
        const blob = new Blob(['unchanged audio'], { type: 'audio/wav' })
        const hash = await api.digest(blob)
        const adjustment = { x: 50, y: 50, zoom: 1, rotation: 0 }
        const metadata = (hostId: string) => ({
          hostId,
          hash,
          bytes: blob.size,
          mime: 'audio/wav' as const,
          album: {
            id: 1,
            title: 'Old album',
            artist: '',
            memo: 'Old memo',
            tags: [],
            coverAdjustment: adjustment,
          },
          track: {
            id: 1,
            title: 'Old song',
            artist: '',
            memo: '',
            tags: [],
            duration: 30,
            trackNumber: 1,
          },
        })
        step = 'store A'
        await api.storeAudio(blob, {
          key: 'A',
          title: 'Old song',
          album: 'Old album',
          mime: 'audio/wav',
          metadata: metadata('A'),
        })
        await api.storeAudio(blob, {
          key: 'B',
          title: 'Other PC',
          album: 'Old album',
          mime: 'audio/wav',
          metadata: metadata('B'),
        })
        await api.storeAudio(blob, {
          key: 'file',
          title: 'Local file',
          album: 'Old album',
          mime: 'audio/wav',
        })
        step = 'list originals'
        const original = await api.listTracks()
        const library: RemoteLibrary = {
          albums: [
            {
              id: 1,
              title: 'Renamed',
              artist: 'Band',
              memo: 'Album memo',
              tags: ['party'],
              coverUrl: null,
              coverAdjustment: adjustment,
              tracks: [
                {
                  id: 1,
                  title: 'Updated',
                  artist: 'Singer',
                  memo: 'Track memo',
                  trackNumber: 7,
                  tags: ['waltz'],
                  duration: 30,
                  missing: false,
                },
              ],
            },
          ],
          queue: [],
          playlists: [],
          groups: [],
        }
        step = 'first update'
        const changed = await api.updateSavedMetadata(
          'A',
          library,
          new AbortController().signal,
        )
        const saved = await api.listTracks()
        step = 'unchanged update'
        const unchanged = await api.updateSavedMetadata(
          'A',
          library,
          new AbortController().signal,
        )
        const controller = new AbortController()
        controller.abort()
        let aborted = false
        try {
          await api.updateSavedMetadata('A', library, controller.signal)
        } catch {
          aborted = true
        }
        step = 'concurrent delete'
        await Promise.all([
          api.deleteTrack('A'),
          api.updateSavedMetadata('A', library, new AbortController().signal),
        ])
        step = 'read retained media'
        const retained = (await api.listTracks()).map((track) => track.key)
        step = 'edit, duplicate and purge a device import'
        const file = new File(['RIFF0000WAVE'], 'Lesson.wav', {
          type: 'audio/wav',
        })
        const album = { key: 'device:folder', title: 'Lessons', trackNumber: 1 }
        const imported = await api.importFile(file, album)
        await api.editTracks([imported.key], (track) => ({
          ...track,
          edits: { title: 'Edited lesson' },
          deletedAt: new Date().toISOString(),
        }))
        const duplicate = await api.importFile(file, album)
        const entries = [
          {
            id: crypto.randomUUID(),
            key: `track:${imported.key}`,
            title: 'Edited lesson',
            album: 'Lessons',
          },
          {
            id: crypto.randomUUID(),
            key: 'track:B',
            title: 'Other PC',
            album: 'Old album',
          },
        ]
        await api.setSetting('deviceCollections', {
          version: 1,
          groups: [],
          playlists: [{ id: crypto.randomUUID(), name: 'Playlist', entries }],
        })
        const { collections: afterPurge } = await api.purgeDeviceTrack(
          imported.key,
        )
        const purged = !(await api.listTracks()).some(
          (track) => track.key === imported.key,
        )
        step = 'purge a device album'
        await api.importFile(file, album)
        const editKey = api.ALBUM_EDIT_PREFIX + album.key
        await api.setSetting(editKey, { title: album.title, cover: blob })
        await api.setSetting('deviceCollections', {
          version: 1,
          playlists: [{ id: crypto.randomUUID(), name: 'Playlist', entries }],
          groups: [
            {
              id: crypto.randomUUID(),
              name: 'Group',
              albums: [
                { key: `album:${album.key}`, title: album.title },
                { key: 'album:files', title: 'Other album' },
              ],
            },
          ],
        })
        const { collections: afterAlbumPurge } = await api.purgeDeviceAlbum(
          album.key,
        )
        return {
          changed,
          unchanged,
          aborted,
          saved: saved.map((track) => ({
            key: track.key,
            title: track.title,
            album: track.album,
            hash: track.hash,
            savedAt: track.savedAt,
            memo: track.metadata?.album.memo,
          })),
          original: original.map((track) => ({
            key: track.key,
            hash: track.hash,
            savedAt: track.savedAt,
          })),
          retained,
          duplicateEdit: duplicate.edits?.title,
          purged,
          remainingPlaylistKeys: afterPurge?.playlists[0].entries.map(
            (entry) => entry.key,
          ),
          tracksAfterAlbumPurge: (await api.listTracks()).map(
            (track) => track.key,
          ),
          albumEditRemoved: (await api.getSetting(editKey)) === undefined,
          albumPlaylistKeys: afterAlbumPurge?.playlists[0].entries.map(
            (entry) => entry.key,
          ),
          remainingGroupAlbums: afterAlbumPurge?.groups[0].albums.map(
            (item) => item.key,
          ),
          mediaHash: await api.digest(await api.mediaBlob(hash)),
          hash,
        }
      } catch (error) {
        await new Promise((resolve) => setTimeout(resolve, 0))
        throw new Error(
          `${step}: ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)} ${storageError}`,
        )
      }
    })
    expect(result.changed).toBe(true)
    expect(result.unchanged).toBe(false)
    expect(result.aborted).toBe(true)
    expect(result.saved.find((track) => track.key === 'A')).toMatchObject({
      title: 'Updated',
      album: 'Renamed',
      memo: 'Album memo',
    })
    expect(result.saved.find((track) => track.key === 'B')).toMatchObject({
      title: 'Other PC',
      album: 'Old album',
      memo: 'Old memo',
    })
    expect(result.saved.find((track) => track.key === 'file')).toMatchObject({
      title: 'Local file',
      album: 'Old album',
    })
    expect(
      result.saved.map(({ key, hash, savedAt }) => ({ key, hash, savedAt })),
    ).toEqual(result.original)
    expect(result.retained).toEqual(['B', 'file'])
    expect(result.duplicateEdit).toBe('Edited lesson')
    expect(result.purged).toBe(true)
    expect(result.remainingPlaylistKeys).toEqual(['track:B'])
    expect(result.tracksAfterAlbumPurge).toEqual(['B', 'file'])
    expect(result.albumEditRemoved).toBe(true)
    expect(result.albumPlaylistKeys).toEqual(['track:B'])
    expect(result.remainingGroupAlbums).toEqual(['album:files'])
    expect(result.mediaHash).toBe(result.hash)
  } finally {
    await browser.close()
    await rm(profile, { recursive: true, force: true })
  }
})
