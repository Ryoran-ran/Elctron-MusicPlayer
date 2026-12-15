import {
  PORTABLE_MAX_BYTES,
  portableAudioSchema,
  type PortableAudio,
} from '../../../shared/portable'
import type { PortableAlbumLink } from '../../../shared/portable-album-transfer'
import type { CoverAdjustment } from '../../../shared/cover'
import type { RemoteLibrary } from '../../../shared/remote'
import type { TrackDetails } from '../../../shared/types'
import { savedMetadata } from './saved-metadata'
import { deviceCollectionsSchema, type DeviceCollections } from './collections'
import { readAudioDuration } from '../audio-duration'
import type { AlbumEdit } from './album-edits'

export const PREVIEW_SAMPLE_KEY_PREFIX = 'preview-sample-v1:'
export const ALBUM_EDIT_PREFIX = 'album-edit:'
export const DEVICE_INBOX_SETTING = 'deviceInboxAlbum'
export const DEFAULT_DEVICE_INBOX = 'files'
export const PC_MANAGED_ALBUM_ERROR = 'このアルバムはPCで管理しています。'

export interface SavedTrack {
  key: string
  hash: string
  title: string
  album: string
  bytes: number
  mime: string
  savedAt: string
  metadata?: PortableAudio
  albumTrackCount?: number
  cover?: Blob
  coverSource?: string | null
  localAlbumKey?: string
  transferredFrom?: string
  previousPCRefs?: { albumId: number; trackId: number }[]
  trackNumber?: number
  duration?: number
  edits?: Partial<TrackDetails>
  deletedAt?: string | null
}
export function savedAlbumKey(track: SavedTrack) {
  return track.metadata
    ? `${track.metadata.hostId}:${track.metadata.album.id}`
    : (track.localAlbumKey ?? DEFAULT_DEVICE_INBOX)
}
export interface SavedPair {
  base: string
  token: string
  hostId: string
  name: string
}
const request = <T>(req: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
const complete = (tx: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error ?? new Error('保存を中止しました。'))
    tx.onerror = () => reject(tx.error)
  })
let database: Promise<IDBDatabase> | null = null
export function openLibrary() {
  database ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('dance-portable', 1)
    req.onupgradeneeded = () => {
      for (const [name, keyPath] of [
        ['tracks', 'key'],
        ['media', 'hash'],
        ['settings', 'key'],
        ['pairs', 'base'],
      ])
        if (!req.result.objectStoreNames.contains(name))
          req.result.createObjectStore(name, { keyPath })
    }
    req.onsuccess = () => {
      req.result.onversionchange = () => {
        req.result.close()
        database = null
      }
      resolve(req.result)
    }
    req.onerror = () => {
      database = null
      reject(req.error)
    }
    req.onblocked = () =>
      reject(new Error('他の画面を閉じてから開き直してください。'))
  })
  return database
}
export async function listTracks(): Promise<SavedTrack[]> {
  return request(
    (await openLibrary()).transaction('tracks').objectStore('tracks').getAll(),
  )
}

// Convert the existing records into the PC album's saved tracks. Their keys
// and audio blobs stay put so playback and device playlists can follow them.
export async function linkSavedDeviceAlbum(
  key: string,
  transferId: string,
  hostId: string,
  saved: readonly SavedTrack[],
  link: PortableAlbumLink,
  album: RemoteLibrary['albums'][number],
  signal: AbortSignal,
) {
  if (
    link.trackIds.length !== saved.length ||
    new Set(link.trackIds).size !== saved.length
  )
    return false
  const albumTracks = new Map(album.tracks.map((track) => [track.id, track]))
  const albumMetadata = {
    id: album.id,
    title: album.title,
    artist: album.artist,
    tags: album.tags,
    memo: album.memo ?? '',
    coverAdjustment: album.coverAdjustment,
  }
  const aliases = new Map(
    saved.map((record, index) => [
      record.key,
      { hash: record.hash, id: link.trackIds[index] },
    ]),
  )
  const db = await openLibrary()
  signal.throwIfAborted()
  const tx = db.transaction(['settings', 'tracks'], 'readwrite')
  const done = complete(tx)
  const abort = () => tx.abort()
  signal.addEventListener('abort', abort, { once: true })
  const settings = tx.objectStore('settings')
  const tracks = tx.objectStore('tracks')
  const editKey = ALBUM_EDIT_PREFIX + key
  const edit = settings.get(editKey)
  const inbox = settings.get(DEVICE_INBOX_SETTING)
  const all = tracks.getAll()
  let changed = false
  all.onsuccess = () => {
    const previous = edit.result?.value as AlbumEdit | undefined
    if (
      previous?.transferId !== transferId ||
      previous.pcAlbumId ||
      (previous.managedByPC && previous.managedByPC !== hostId)
    )
      return
    const records = (all.result as SavedTrack[]).filter(
      (track) =>
        !track.metadata && !track.deletedAt && savedAlbumKey(track) === key,
    )
    if (
      records.length !== saved.length ||
      records.some((record) => aliases.get(record.key)?.hash !== record.hash)
    )
      return
    const linked = records.map((record) => {
      const id = aliases.get(record.key)!.id
      const track = albumTracks.get(id)
      return portableAudioSchema.safeParse({
        hostId,
        hash: record.hash,
        bytes: record.bytes,
        mime: record.mime,
        album: albumMetadata,
        track: {
          id,
          title: track?.title ?? record.edits?.title ?? record.title,
          artist: track?.artist ?? record.edits?.artist ?? '',
          memo: track?.memo ?? record.edits?.memo ?? '',
          tags: track?.tags ?? record.edits?.tags ?? [],
          duration: track ? track.duration : (record.duration ?? null),
          bpm: track ? (track.bpm ?? null) : (record.edits?.bpm ?? null),
          trackNumber:
            track?.trackNumber ??
            record.edits?.trackNumber ??
            record.trackNumber ??
            0,
        },
      })
    })
    if (!linked.every((item) => item.success)) return
    for (const [index, record] of records.entries()) {
      const metadata = linked[index].data
      tracks.put({
        ...record,
        transferredFrom: key,
        album: album.title,
        title: metadata.track.title,
        metadata,
        edits: undefined,
        albumTrackCount: link.total,
        cover: previous.cover ?? record.cover,
      } satisfies SavedTrack)
    }
    settings.put({
      key: editKey,
      value: {
        ...previous,
        managedByPC: hostId,
        pcAlbumId: link.albumId,
      } satisfies AlbumEdit,
    })
    if ((inbox.result?.value ?? DEFAULT_DEVICE_INBOX) === key)
      settings.put({
        key: DEVICE_INBOX_SETTING,
        value: `device:${crypto.randomUUID()}`,
      })
    changed = true
  }
  try {
    await done
    return changed
  } finally {
    signal.removeEventListener('abort', abort)
  }
}
export async function updateSavedMetadata(
  hostId: string,
  library: RemoteLibrary,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  const db = await openLibrary()
  signal.throwIfAborted()
  const albums = new Map(library.albums.map((album) => [album.id, album]))
  const links = new Map(
    library.portableTrackLinks?.map((link) => [link.fromTrackId, link]),
  )
  const tx = db.transaction(['tracks', 'settings'], 'readwrite')
  const done = complete(tx)
  const abort = () => tx.abort()
  signal.addEventListener('abort', abort, { once: true })
  let changed = false
  const store = tx.objectStore('tracks')
  const settings = tx.objectStore('settings')
  const all = store.getAll()
  all.onsuccess = () => {
    for (const track of all.result as SavedTrack[]) {
      const metadata = track.metadata
      if (metadata?.hostId !== hostId) continue
      const link = links.get(metadata.track.id)
      let updated = track
      if (link?.hash === track.hash && link.fromAlbumId === metadata.album.id) {
        updated = {
          ...track,
          previousPCRefs: [
            ...(track.previousPCRefs ?? []),
            { albumId: metadata.album.id, trackId: metadata.track.id },
          ],
          metadata: {
            ...metadata,
            album: { ...metadata.album, id: link.albumId },
            track: { ...metadata.track, id: link.trackId },
          },
        }
        if (track.transferredFrom && link.albumId !== metadata.album.id) {
          const key = ALBUM_EDIT_PREFIX + track.transferredFrom
          const current = settings.get(key)
          current.onsuccess = () => {
            const edit = current.result?.value as AlbumEdit | undefined
            if (
              edit?.managedByPC === hostId &&
              edit.pcAlbumId === metadata.album.id
            )
              settings.put({ key, value: { ...edit, pcAlbumId: link.albumId } })
          }
        }
      }
      const album = albums.get(updated.metadata!.album.id)
      const next = album ? savedMetadata(updated, album) : updated
      if (next !== track) {
        store.put(next)
        changed = true
      }
    }
  }
  try {
    await done
    return changed
  } finally {
    signal.removeEventListener('abort', abort)
  }
}
// Read and update only records that still exist inside one transaction. A late
// image response must never recreate a deleted song or overwrite its audio.
export async function updateSavedAlbumArtwork(
  hostId: string,
  albumId: number,
  source: string | null,
  cover: Blob | undefined,
  adjustment: CoverAdjustment,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  const db = await openLibrary()
  signal.throwIfAborted()
  const tx = db.transaction('tracks', 'readwrite')
  const done = complete(tx)
  const abort = () => tx.abort()
  signal.addEventListener('abort', abort, { once: true })
  const store = tx.objectStore('tracks')
  const all = store.getAll()
  all.onsuccess = () => {
    for (const track of all.result as SavedTrack[]) {
      if (
        track.metadata?.hostId !== hostId ||
        track.metadata.album.id !== albumId
      )
        continue
      store.put({
        ...track,
        cover,
        coverSource: source,
        metadata: {
          ...track.metadata,
          album: { ...track.metadata.album, coverAdjustment: adjustment },
        },
      } satisfies SavedTrack)
    }
  }
  try {
    await done
  } finally {
    signal.removeEventListener('abort', abort)
  }
}
export async function mediaBlob(hash: string): Promise<Blob> {
  const value = await request(
    (await openLibrary()).transaction('media').objectStore('media').get(hash),
  )
  if (!value?.blob)
    throw new Error('保存した音源が見つかりません。再取り込みしてください。')
  return value.blob
}
export async function getSetting<T>(key: string): Promise<T | undefined> {
  const value = await request(
    (await openLibrary())
      .transaction('settings')
      .objectStore('settings')
      .get(key),
  )
  return value?.value as T | undefined
}
export async function setSetting(key: string, value: unknown) {
  const tx = (await openLibrary()).transaction('settings', 'readwrite')
  const done = complete(tx)
  tx.objectStore('settings').put({ key, value })
  await done
}
export async function pairs(): Promise<SavedPair[]> {
  return request(
    (await openLibrary()).transaction('pairs').objectStore('pairs').getAll(),
  )
}
export async function savePair(pair: SavedPair) {
  const tx = (await openLibrary()).transaction(
    ['pairs', 'settings'],
    'readwrite',
  )
  const done = complete(tx)
  tx.objectStore('pairs').put(pair)
  tx.objectStore('settings').put({ key: 'pc', value: pair.base })
  await done
}
export async function forgetPair(base: string) {
  const tx = (await openLibrary()).transaction('pairs', 'readwrite')
  const done = complete(tx)
  tx.objectStore('pairs').delete(base)
  await done
}
export async function digest(blob: Blob) {
  return [
    ...new Uint8Array(
      await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()),
    ),
  ]
    .map((n) => n.toString(16).padStart(2, '0'))
    .join('')
}
export async function audioType(blob: Blob, filename: string) {
  const b = new Uint8Array(await blob.slice(0, 12).arrayBuffer())
  const text = new TextDecoder().decode(b)
  if (
    /\.wav$/i.test(filename) &&
    text.startsWith('RIFF') &&
    text.slice(8, 12) === 'WAVE'
  )
    return 'audio/wav'
  if (/\.m4a$/i.test(filename) && text.slice(4, 8) === 'ftyp')
    return 'audio/mp4'
  if (
    /\.mp3$/i.test(filename) &&
    (text.startsWith('ID3') || (b[0] === 255 && (b[1] & 224) === 224))
  )
    return 'audio/mpeg'
  throw new Error('MP3・M4A・WAVの音源ファイルを選択してください。')
}
type AudioDetails = Omit<SavedTrack, 'hash' | 'bytes' | 'savedAt'>

export async function storeAudio(
  blob: Blob,
  details: AudioDetails | ((hash: string) => AudioDetails),
  expectedHash?: string,
  signal?: AbortSignal,
  keepExisting = false,
) {
  signal?.throwIfAborted()
  if (!blob.size || blob.size > PORTABLE_MAX_BYTES)
    throw new Error('技術検証では1曲128MiB以下を使用してください。')
  const estimate = await navigator.storage?.estimate?.()
  if (
    estimate?.quota &&
    estimate.usage !== undefined &&
    estimate.quota - estimate.usage < blob.size
  )
    throw new Error('保存容量が不足しています。既存の音源は変更していません。')
  const hash = await digest(blob)
  signal?.throwIfAborted()
  if (expectedHash && expectedHash !== hash)
    throw new Error('音源の検証に失敗しました。保存していません。')
  const db = await openLibrary()
  signal?.throwIfAborted()
  const tx = db.transaction(['tracks', 'media', 'settings'], 'readwrite')
  const done = complete(tx)
  const abort = () => tx.abort()
  signal?.addEventListener('abort', abort, { once: true })
  const saved: SavedTrack = {
    ...(typeof details === 'function' ? details(hash) : details),
    hash,
    bytes: blob.size,
    savedAt: new Date().toISOString(),
  }
  try {
    const tracks = tx.objectStore('tracks')
    let existing: SavedTrack | undefined
    let managed = false
    const put = () => {
      tx.objectStore('media').put({
        hash,
        blob: new Blob([blob], { type: saved.mime }),
      })
      tracks.put(saved)
    }
    const write = () => {
      if (!keepExisting) {
        put()
        return
      }
      const lookup = tracks.get(saved.key)
      lookup.onsuccess = () => {
        existing = lookup.result
        if (!existing) put()
      }
    }
    if (saved.metadata) write()
    else {
      const lookup = tx
        .objectStore('settings')
        .get(ALBUM_EDIT_PREFIX + savedAlbumKey(saved))
      lookup.onsuccess = () => {
        managed = !!lookup.result?.value.managedByPC
        if (!managed) write()
      }
    }
    await done
    if (managed) throw new Error(PC_MANAGED_ALBUM_ERROR)
    return existing ?? saved
  } catch (error) {
    await done.catch(() => {})
    throw error
  } finally {
    signal?.removeEventListener('abort', abort)
  }
}
export async function importFile(
  file: File,
  album?: { key: string; title: string; trackNumber: number },
  signal?: AbortSignal,
) {
  if (!file.size || file.size > PORTABLE_MAX_BYTES)
    throw new Error('技術検証では1曲128MiB以下を使用してください。')
  const mime = await audioType(file, file.name)
  const duration = await readAudioDuration(
    new Blob([file], { type: mime }),
    signal,
  ).catch(() => null)
  const title = file.name
    .replace(/\.[^.]+$/, '')
    .trim()
    .slice(0, 200)
  const inbox = album
    ? undefined
    : await getSetting<string>(DEVICE_INBOX_SETTING)
  const albumKey = album?.key ?? inbox
  return storeAudio(
    file,
    (hash) => ({
      key: album
        ? `file:${album.key}:${hash}:${file.name}`
        : inbox
          ? `file:${inbox}:${hash}`
          : `file:${hash}`,
      title: title || file.name.slice(0, 200),
      album: album?.title ?? '端末から取り込み',
      mime,
      duration: duration ?? undefined,
      localAlbumKey: albumKey,
      trackNumber: album?.trackNumber,
    }),
    undefined,
    signal,
    true,
  )
}
export async function saveImportedDuration(
  key: string,
  hash: string,
  duration: number,
) {
  const tx = (await openLibrary()).transaction('tracks', 'readwrite')
  const done = complete(tx)
  const tracks = tx.objectStore('tracks')
  const lookup = tracks.get(key)
  let changed = false
  lookup.onsuccess = () => {
    const track = lookup.result as SavedTrack | undefined
    if (
      track?.hash !== hash ||
      track.metadata ||
      track.deletedAt ||
      track.duration
    )
      return
    tracks.put({ ...track, duration })
    changed = true
  }
  await done
  return changed
}
export async function editTracks(
  keys: readonly string[],
  edit: (track: SavedTrack) => SavedTrack,
) {
  if (!keys.length) throw new Error('端末に保存した曲が見つかりません。')
  const db = await openLibrary()
  const tx = db.transaction(['tracks', 'settings'], 'readwrite')
  const done = complete(tx)
  const tracks = tx.objectStore('tracks')
  const settings = tx.objectStore('settings')
  let editError: unknown
  for (const key of new Set(keys)) {
    const entry = tracks.get(key)
    entry.onsuccess = () => {
      const track = entry.result as SavedTrack | undefined
      if (!track || track.metadata) {
        editError = new Error('端末で取り込んだ曲が見つかりません。')
        tx.abort()
        return
      }
      const ownership = settings.get(ALBUM_EDIT_PREFIX + savedAlbumKey(track))
      ownership.onsuccess = () => {
        try {
          if (ownership.result?.value.managedByPC)
            throw new Error(PC_MANAGED_ALBUM_ERROR)
          tracks.put(edit(track))
        } catch (error) {
          editError = error
          tx.abort()
        }
      }
    }
  }
  try {
    await done
  } catch (error) {
    throw editError ?? error
  }
}
export async function deleteTrack(key: string) {
  return deleteTracks([key])
}
export async function purgeDeviceTrack(key: string) {
  return purgeDeviceTracks([key])
}
export async function purgeDeviceTracks(
  keys: readonly string[],
  expectedAlbumKey?: string,
) {
  return removeTracks({ keys, deletedOnly: true, expectedAlbumKey })
}
export async function purgeDeviceAlbum(albumKey: string) {
  if (albumKey !== 'files' && !albumKey.startsWith('device:'))
    throw new Error('端末で取り込んだアルバムを選んでください。')
  return removeTracks({ albumKey })
}
export async function deleteTracks(keys: readonly string[]) {
  return removeTracks({ keys })
}
async function removeTracks(
  selection:
    | {
        keys: readonly string[]
        deletedOnly?: boolean
        expectedAlbumKey?: string
      }
    | { albumKey: string },
) {
  const albumKey = 'albumKey' in selection ? selection.albumKey : undefined
  const keys = new Set('keys' in selection ? selection.keys : [])
  const deletedOnly = 'deletedOnly' in selection && selection.deletedOnly
  const expectedAlbumKey =
    'expectedAlbumKey' in selection ? selection.expectedAlbumKey : undefined
  const purge = albumKey !== undefined || deletedOnly
  if (albumKey === undefined && !keys.size)
    return { keys: [], collections: undefined }
  const db = await openLibrary()
  const stores = purge ? ['tracks', 'media', 'settings'] : ['tracks', 'media']
  const tx = db.transaction(stores, 'readwrite')
  const done = complete(tx)
  const tracks = tx.objectStore('tracks')
  let nextCollections: DeviceCollections | undefined
  let removedKeys: string[] = []
  let rejection: string | undefined
  const deviceAlbumKey = albumKey ?? expectedAlbumKey
  if (purge && deviceAlbumKey !== undefined) {
    const ownership = tx
      .objectStore('settings')
      .get(ALBUM_EDIT_PREFIX + deviceAlbumKey)
    ownership.onsuccess = () => {
      if (ownership.result?.value.managedByPC) {
        rejection = PC_MANAGED_ALBUM_ERROR
        tx.abort()
      }
    }
  }
  const all = tracks.getAll()
  all.onsuccess = () => {
    const saved = all.result as SavedTrack[]
    const removed = saved.filter((track) =>
      albumKey === undefined
        ? keys.has(track.key)
        : !track.metadata && savedAlbumKey(track) === albumKey,
    )
    if (
      deletedOnly &&
      (removed.length !== keys.size ||
        removed.some(
          (track) =>
            track.metadata ||
            !track.deletedAt ||
            (expectedAlbumKey !== undefined &&
              savedAlbumKey(track) !== expectedAlbumKey),
        ))
    ) {
      rejection = '削除した曲が見つかりません。'
      tx.abort()
      return
    }
    const selected = new Set(removed.map((track) => track.key))
    removedKeys = [...selected]
    const retainedHashes = new Set(
      saved
        .filter((track) => !selected.has(track.key))
        .map((track) => track.hash),
    )
    const removedHashes = new Set(removed.map((track) => track.hash))
    for (const key of selected) tracks.delete(key)
    for (const hash of removedHashes)
      if (!retainedHashes.has(hash)) tx.objectStore('media').delete(hash)
    if (!purge) return
    const settings = tx.objectStore('settings')
    if (albumKey !== undefined) settings.delete(ALBUM_EDIT_PREFIX + albumKey)
    const collectionKey = 'deviceCollections'
    const setting = settings.get(collectionKey)
    const trackKeys = new Set(removed.map((track) => `track:${track.key}`))
    setting.onsuccess = () => {
      if (!setting.result) return
      const parsed = deviceCollectionsSchema.safeParse(setting.result.value)
      if (!parsed.success) {
        rejection = '端末のリストを読み込めなかったため、削除を中止しました。'
        tx.abort()
        return
      }
      const playlists = parsed.data.playlists.map((playlist) => ({
        ...playlist,
        entries: playlist.entries.filter((entry) => !trackKeys.has(entry.key)),
      }))
      const groups =
        albumKey === undefined
          ? parsed.data.groups
          : parsed.data.groups.map((group) => ({
              ...group,
              albums: group.albums.filter(
                (album) => album.key !== `album:${albumKey}`,
              ),
            }))
      nextCollections = { ...parsed.data, playlists, groups }
      settings.put({ key: collectionKey, value: nextCollections })
    }
  }
  try {
    await done
    return { keys: removedKeys, collections: nextCollections }
  } catch (error) {
    if (rejection) throw new Error(rejection)
    throw error
  }
}
