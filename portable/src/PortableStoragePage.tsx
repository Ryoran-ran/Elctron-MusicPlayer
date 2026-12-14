import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import { ChevronRight, Folder, Trash2 } from 'lucide-react'
import { RemoteCover, type RemoteAlbum } from '../../src/remote/RemoteCover'
import { PortablePage } from './PortablePage'
import type { LocalClient } from './providers/local-client'
import { PREVIEW_SAMPLE_KEY_PREFIX, type SavedTrack } from './storage/library'

interface StorageFolder {
  key: string
  album: RemoteAlbum
  tracks: SavedTrack[]
  rows: SavedTrack[][]
  bytes: number
  source: string
}

const titleOrder = new Intl.Collator('ja', { numeric: true })

function audioBytes(tracks: readonly SavedTrack[]) {
  const sizes = new Map(tracks.map((track) => [track.hash, track.bytes]))
  return [...sizes.values()].reduce((total, bytes) => total + bytes, 0)
}

function sizeLabel(bytes?: number) {
  if (bytes === undefined) return '取得不可'
  const mib = bytes / 1024 ** 2
  return mib >= 1024
    ? `${(mib / 1024).toFixed(1)} GiB`
    : `${mib.toFixed(1)} MiB`
}

export function PortableStoragePage({
  albums,
  local,
  storage,
  disabled,
  onPersist,
  onRemove,
  onRemoveDeviceAlbum,
  onClose,
  returnFocusRef,
  children,
}: {
  albums?: RemoteAlbum[]
  local: LocalClient
  storage: { usage?: number; quota?: number; persistent?: boolean }
  disabled: boolean
  onPersist: () => void
  onRemove: (
    tracks: SavedTrack[],
    album?: { title: string; count: number },
  ) => void
  onRemoveDeviceAlbum: (key: string, title: string, count: number) => void
  onClose: () => void
  returnFocusRef: RefObject<HTMLElement | null>
  children?: ReactNode
}) {
  const folders = useMemo(() => {
    return (albums ?? [])
      .flatMap((album): StorageFolder[] => {
        const key = local.albumKey(album.id)
        const tracks = album.tracks.flatMap(({ id }) => {
          const track = local.savedTrack(id)
          return track ? [track] : []
        })
        const first = tracks[0]
        if (!key || !first) return []
        const grouped = new Map<number | string, SavedTrack[]>()
        for (const track of tracks) {
          const id = track.metadata?.track.id ?? track.key
          const row = grouped.get(id) ?? []
          row.push(track)
          grouped.set(id, row)
        }
        const source = first.key.startsWith(PREVIEW_SAMPLE_KEY_PREFIX)
          ? 'サンプル'
          : local.albumManagedByPC(key)
            ? 'PCで管理'
            : first.metadata
              ? 'PCから保存'
              : '端末から取り込み'
        return [
          {
            key,
            album,
            tracks,
            rows: [...grouped.values()],
            bytes: audioBytes(tracks),
            source,
          },
        ]
      })
      .sort(
        (a, b) =>
          titleOrder.compare(a.album.title, b.album.title) ||
          titleOrder.compare(a.key, b.key),
      )
  }, [albums, local])
  const [selection, setSelection] = useState<{
    key: string
    title: string
  } | null>(null)
  const folder = folders.find((item) => item.key === selection?.key)
  const selectedTracks = folder?.tracks ?? []
  const deviceAlbum =
    folder &&
    !local.albumManagedByPC(folder.key) &&
    selectedTracks.every((track) => !track.metadata)
  const heading = useRef<HTMLHeadingElement>(null)
  const listTop = useRef(0)
  const returnKey = useRef<string | null>(null)
  const lastFolder = useRef<HTMLButtonElement>(null)
  const totals = useMemo(() => {
    const tracks = folders.flatMap((item) => item.tracks)
    return {
      count: folders.reduce((count, folder) => count + folder.rows.length, 0),
      bytes: audioBytes(tracks),
    }
  }, [folders])

  useLayoutEffect(() => {
    const element = heading.current
    const dialog = element?.closest('dialog')
    if (!element || !dialog) return
    if (selection) {
      dialog.scrollTop = 0
      element.focus({ preventScroll: true })
    } else if (returnKey.current !== null) {
      dialog.scrollTop = listTop.current
      const target = lastFolder.current ?? element
      target.focus({ preventScroll: true })
      returnKey.current = null
    }
  }, [selection])

  return (
    <PortablePage
      title="保存管理"
      backLabel={selection ? '保存アルバム一覧に戻る' : undefined}
      onClose={selection ? () => setSelection(null) : onClose}
      returnFocusRef={returnFocusRef}
    >
      {selection ? (
        <section
          className="portable-storage-folder"
          aria-labelledby="portable-storage-album-title"
        >
          <div className="portable-panel portable-storage-album-heading">
            {folder?.album.coverUrl ? (
              <RemoteCover album={folder.album} />
            ) : (
              <Folder size={24} aria-hidden="true" />
            )}
            <div>
              <h2 id="portable-storage-album-title" ref={heading} tabIndex={-1}>
                {folder?.album.title ?? selection.title}
              </h2>
              <p>
                {folder?.rows.length ?? 0}曲 · {sizeLabel(folder?.bytes ?? 0)}
              </p>
            </div>
          </div>
          {folder && selectedTracks.length ? (
            <div className="portable-panel portable-storage-tracks">
              <ul aria-label="保存した曲">
                {folder.rows.map(([track, ...copies]) => (
                  <li key={track.key}>
                    <span>
                      <strong>{track.title}</strong>
                      <small>
                        {sizeLabel(audioBytes([track, ...copies]))}
                        {track.deletedAt && ' · 削除した曲'}
                      </small>
                    </span>
                    <button
                      aria-label={`${track.title}を端末から削除`}
                      disabled={disabled}
                      onClick={() => onRemove([track, ...copies])}
                    >
                      端末から削除
                    </button>
                  </li>
                ))}
              </ul>
              <button
                className="portable-storage-remove-album"
                disabled={disabled}
                onClick={() => {
                  const { key, album } = folder
                  const count = folder.rows.length
                  if (deviceAlbum) onRemoveDeviceAlbum(key, album.title, count)
                  else onRemove(selectedTracks, { title: album.title, count })
                }}
              >
                <Trash2 size={17} />
                {deviceAlbum ? 'アルバムを削除' : 'アルバムの保存曲を一括削除'}
              </button>
            </div>
          ) : (
            <p className="portable-panel portable-storage-empty" role="status">
              このアルバムに保存した曲はありません。
            </p>
          )}
        </section>
      ) : (
        <>
          <section
            className="portable-panel portable-storage-summary"
            aria-label="保存管理"
          >
            <h2>この端末の保存容量</h2>
            <p>
              <strong>{totals.count}曲を保存済み</strong>
              <span>音源 {sizeLabel(totals.bytes)}</span>
            </p>
            <p>
              推定使用量 {sizeLabel(storage.usage)} ／ 上限{' '}
              {sizeLabel(storage.quota)}
            </p>
            <div className="portable-storage-persistence">
              <p>永続保存 {storage.persistent ? '許可済み' : '未許可'}</p>
              <button disabled={disabled} onClick={onPersist}>
                永続保存をリクエスト
              </button>
            </div>
          </section>
          <section
            className="portable-storage-folders"
            aria-labelledby="portable-storage-folders-title"
          >
            <h2 id="portable-storage-folders-title" ref={heading} tabIndex={-1}>
              保存アルバム
            </h2>
            {folders.length ? (
              <ul>
                {folders.map(({ key, album, rows, bytes, source }) => (
                  <li key={key}>
                    <button
                      aria-label={`${album.title} ${rows.length}曲 · ${sizeLabel(bytes)} · ${source}`}
                      ref={returnKey.current === key ? lastFolder : undefined}
                      onClick={(event) => {
                        listTop.current =
                          event.currentTarget.closest('dialog')?.scrollTop ?? 0
                        returnKey.current = key
                        setSelection({ key, title: album.title })
                      }}
                    >
                      {album.coverUrl ? (
                        <RemoteCover album={album} />
                      ) : (
                        <span className="portable-storage-folder-icon">
                          <Folder size={22} aria-hidden="true" />
                        </span>
                      )}
                      <span className="portable-storage-folder-label">
                        <strong>{album.title}</strong>
                        <small>
                          {rows.length}曲 · {sizeLabel(bytes)} · {source}
                        </small>
                      </span>
                      <ChevronRight
                        className="portable-menu-arrow"
                        size={18}
                        aria-hidden="true"
                      />
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p
                className="portable-panel portable-storage-empty"
                role="status"
              >
                端末に保存した曲はありません。
              </p>
            )}
          </section>
        </>
      )}
      {children}
    </PortablePage>
  )
}
