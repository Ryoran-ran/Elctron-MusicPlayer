import type { AlbumDetails } from '../../../shared/types'
import type { CoverAdjustment } from '../../../shared/cover'
import {
  ALBUM_EDIT_PREFIX,
  DEFAULT_DEVICE_INBOX,
  DEVICE_INBOX_SETTING,
  digest,
  openLibrary,
  PC_MANAGED_ALBUM_ERROR,
  type SavedTrack,
} from './library'

export interface AlbumEdit {
  title?: string
  details?: Partial<AlbumDetails>
  cover?: Blob
  coverRevision?: string
  adjustment?: CoverAdjustment
  transferId?: string
  managedByPC?: string
  pcAlbumId?: number
}

const audioExtensions = new Map([
  ['audio/mpeg', 'mp3'],
  ['audio/mp4', 'm4a'],
  ['audio/wav', 'wav'],
])

export async function portableAlbumTrackIdentity(track: SavedTrack) {
  const extension = audioExtensions.get(track.mime)
  if (!extension) throw new Error('書き出せない音源形式が含まれています。')
  return {
    name: `track-${await digest(new Blob([track.key]))}.${extension}`,
    hash: track.hash,
  }
}

export async function listAlbumEdits() {
  const db = await openLibrary()
  const store = db.transaction('settings').objectStore('settings')
  const range = IDBKeyRange.bound(
    ALBUM_EDIT_PREFIX,
    `${ALBUM_EDIT_PREFIX}\uffff`,
  )
  const records = await new Promise<{ key: string; value: AlbumEdit }[]>(
    (resolve, reject) => {
      const request = store.getAll(range)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    },
  )
  return new Map(
    records.map(({ key, value }) => [
      key.slice(ALBUM_EDIT_PREFIX.length),
      value,
    ]),
  )
}

export function editAlbum(
  album: string,
  edit: (previous: AlbumEdit) => AlbumEdit,
) {
  return writeAlbumEdit(album, (previous) => {
    if (previous.managedByPC) throw new Error(PC_MANAGED_ALBUM_ERROR)
    return edit(previous)
  })
}

export function handOffAlbumToPC(album: string, hostId: string) {
  return writeAlbumEdit(
    album,
    (previous) => ({
      ...previous,
      managedByPC: previous.managedByPC ?? hostId,
    }),
    true,
  )
}

async function writeAlbumEdit(
  album: string,
  edit: (previous: AlbumEdit) => AlbumEdit,
  rotateInbox = false,
) {
  const db = await openLibrary()
  const tx = db.transaction('settings', 'readwrite')
  const store = tx.objectStore('settings')
  const key = ALBUM_EDIT_PREFIX + album
  await new Promise<void>((resolve, reject) => {
    let failure: unknown
    tx.oncomplete = () => resolve()
    tx.onabort = () =>
      reject(
        failure ??
          tx.error ??
          new Error('アルバム情報を保存できませんでした。'),
      )
    const request = store.get(key)
    request.onsuccess = () => {
      const previous: AlbumEdit = request.result?.value ?? {}
      try {
        const value = edit(previous)
        if (value.cover !== previous.cover)
          value.coverRevision = value.cover ? crypto.randomUUID() : undefined
        store.put({ key, value })
      } catch (error) {
        failure = error
        tx.abort()
      }
    }
    if (rotateInbox) {
      const inbox = store.get(DEVICE_INBOX_SETTING)
      inbox.onsuccess = () => {
        if ((inbox.result?.value ?? DEFAULT_DEVICE_INBOX) === album)
          store.put({
            key: DEVICE_INBOX_SETTING,
            value: `device:${crypto.randomUUID()}`,
          })
      }
    }
  })
}
