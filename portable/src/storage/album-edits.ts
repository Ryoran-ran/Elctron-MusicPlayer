import type { AlbumDetails } from '../../../shared/types'
import type { CoverAdjustment } from '../../../shared/cover'
import { ALBUM_EDIT_PREFIX, openLibrary } from './library'

export interface AlbumEdit {
  title?: string
  details?: Partial<AlbumDetails>
  cover?: Blob
  coverRevision?: string
  adjustment?: CoverAdjustment
  transferId?: string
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

export async function editAlbum(
  album: string,
  edit: (previous: AlbumEdit) => AlbumEdit,
) {
  const db = await openLibrary()
  const tx = db.transaction('settings', 'readwrite')
  const store = tx.objectStore('settings')
  const key = ALBUM_EDIT_PREFIX + album
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onabort = () =>
      reject(tx.error ?? new Error('アルバム情報を保存できませんでした。'))
    const request = store.get(key)
    request.onsuccess = () => {
      const previous: AlbumEdit = request.result?.value ?? {}
      const value = edit(previous)
      if (value.cover !== previous.cover)
        value.coverRevision = value.cover ? crypto.randomUUID() : undefined
      store.put({ key, value })
    }
  })
}
