import type { RemoteLibrary } from '../../../shared/remote'
import {
  linkSavedDeviceAlbum,
  updateSavedAlbumArtwork,
  updateSavedMetadata,
  type SavedTrack,
} from '../storage/library'
import { portableAlbumTrackIdentity } from '../storage/album-edits'
import type { LocalClient } from './local-client'
import type { RemoteProvider } from './remote'

// Follow library changes, never playback ticks. Text and image updates are
// independent so a slow/failed cover cannot prevent metadata from being saved.
export class SavedLibrarySync {
  private source: RemoteLibrary | null | undefined
  private saved: RemoteLibrary | null | undefined
  private host: string | undefined
  private connected = false
  private controller: AbortController | null = null
  private disposed = false
  constructor(
    private remote: RemoteProvider,
    private local: LocalClient,
  ) {}
  request() {
    if (this.disposed) return
    const { library, connected } = this.remote.snapshot()
    const saved = this.local.snapshot().library
    const host = this.remote.pair?.hostId
    if (
      library === this.source &&
      saved === this.saved &&
      host === this.host &&
      connected === this.connected
    )
      return
    this.source = library
    this.saved = saved
    this.host = host
    this.connected = connected
    this.controller?.abort()
    this.controller = null
    if (!connected || !library || !saved || !host) return
    const controller = new AbortController()
    this.controller = controller
    const records = saved.albums.flatMap((album) =>
      album.tracks.flatMap((track) => {
        const record = this.local.savedTrack(track.id)
        return record?.metadata?.hostId === host ? [record] : []
      }),
    )
    void updateSavedMetadata(host, library, controller.signal)
      .then((changed) =>
        changed && !this.disposed ? this.local.reconnect() : undefined,
      )
      .catch(() => {})
    void this.sync(library, records, host, controller.signal)
    void this.linkTransferredAlbums(library, saved, host, controller.signal)
  }
  private async linkTransferredAlbums(
    library: RemoteLibrary,
    saved: RemoteLibrary,
    host: string,
    signal: AbortSignal,
  ) {
    let changed = false
    for (const album of saved.albums) {
      if (signal.aborted) break
      const key = this.local.albumKey(album.id)
      const edit = key && this.local.albumEdit(key)
      if (
        !key ||
        !edit ||
        !edit.transferId ||
        edit.pcAlbumId ||
        (edit.managedByPC && edit.managedByPC !== host)
      )
        continue
      const tracks = album.tracks.flatMap(({ id }) => {
        const record = this.local.savedTrack(id)
        return record && !record.metadata && !record.deletedAt ? [record] : []
      })
      if (!tracks.length) continue
      try {
        const link = await this.remote.findAlbumLink(
          {
            transferId: edit.transferId,
            title: album.title,
            allowContentMatch: edit.managedByPC === host,
            tracks: await Promise.all(tracks.map(portableAlbumTrackIdentity)),
          },
          signal,
        )
        const parent =
          link && library.albums.find(({ id }) => id === link.albumId)
        if (link && parent && link.total === parent.tracks.length)
          changed =
            (await linkSavedDeviceAlbum(
              key,
              edit.transferId,
              host,
              tracks,
              link,
              parent,
              signal,
            )) || changed
      } catch {
        // Older PCs and interrupted connections keep the existing saved tracks.
        if (signal.aborted) break
      }
    }
    if (changed && !this.disposed) await this.local.reconnect().catch(() => {})
  }
  private async sync(
    library: RemoteLibrary,
    records: SavedTrack[],
    host: string,
    signal: AbortSignal,
  ) {
    let changed = false
    try {
      for (const album of library.albums) {
        signal.throwIfAborted()
        const saved = records.filter(
          (record) => record.metadata?.album.id === album.id,
        )
        if (!saved.length) continue
        const source = album.coverUrl ?? null
        const adjustment = album.coverAdjustment
        if (
          saved.every(
            (record) =>
              record.coverSource === source &&
              (!source || !!record.cover) &&
              JSON.stringify(record.metadata?.album.coverAdjustment) ===
                JSON.stringify(adjustment),
          )
        )
          continue
        try {
          const cover = source
            ? (saved.find((record) => record.coverSource === source)?.cover ??
              (await this.remote.loadCover(source, signal)))
            : undefined
          signal.throwIfAborted()
          await updateSavedAlbumArtwork(
            host,
            album.id,
            source,
            cover,
            adjustment,
            signal,
          )
          changed = true
        } catch {
          // Keep the previous jacket on transfer/storage failures; retry on the
          // next reconnect or library change without interrupting playback.
          signal.throwIfAborted()
        }
      }
    } catch {
      // A disconnect, changed library/PC or disposal cancels stale requests.
    } finally {
      if (changed && !this.disposed)
        await this.local.reconnect().catch(() => {})
    }
  }
  dispose() {
    this.disposed = true
    this.controller?.abort()
  }
}
