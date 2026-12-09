import { useEffect, useId, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  GripVertical,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react'
import type {
  CollectionEntry,
  CollectionKind,
  CollectionManager,
  CollectionSnapshot,
} from './collections'
import { RemoteCover } from './RemoteCover'
import { useRemoteActionMenu } from './useRemoteActionMenu'
import { useTrackReorder } from '../components/useTrackReorder'
import {
  PlaylistDestinations,
  type PlaylistDestination,
} from '../components/PlaylistDestinations'
import { MAX_QUEUE_LENGTH } from '../../shared/queue'

export interface CollectionDraft {
  kind: CollectionKind
  id: number | null
}

export function RemotePlaylistAdd({
  track,
  manager,
  onClose,
  onAdded,
}: {
  track: { id: number; title: string; trigger: HTMLElement }
  manager: CollectionManager
  onClose: () => void
  onAdded: () => void
}) {
  const { playlists } = manager.snapshot()
  const [destination, setDestination] = useState<PlaylistDestination>(
    playlists.length ? null : 'new',
  )
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useId()
  const valid = destination === 'new' ? !!name.trim() : !!destination

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => {
      element?.close()
      track.trigger.focus({ preventScroll: true })
    }
  }, [track.trigger])

  async function submit() {
    if (busy || !valid) return
    setBusy(true)
    setError(null)
    try {
      const current = manager.snapshot()
      const song = current.albums
        .flatMap((album) => album.tracks)
        .find((item) => item.trackId === track.id)
      if (!song) throw new Error('追加する曲を端末に保存してください。')
      const target =
        destination === 'new'
          ? { id: null, name, entries: [] }
          : current.playlists.find((playlist) => playlist.id === destination)
      if (!target) throw new Error('追加先のプレイリストが見つかりません。')
      await manager.savePlaylist(target.id, {
        name: target.name,
        entries: [
          ...target.entries,
          { id: crypto.randomUUID(), key: song.key },
        ],
      })
      onAdded()
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : 'プレイリストに追加できませんでした。',
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <dialog
      ref={dialog}
      className="remote-collection-editor remote-playlist-add-dialog"
      aria-labelledby={heading}
      onCancel={(event) => {
        event.preventDefault()
        if (!busy) onClose()
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <header>
          <h2 id={heading}>端末のプレイリストに追加</h2>
        </header>
        <div className="remote-collection-editor-body">
          <strong>{track.title}</strong>
          {error && (
            <p className="remote-error" role="alert">
              {error}
            </p>
          )}
          {playlists.length > 0 && (
            <PlaylistDestinations
              playlists={playlists}
              value={destination}
              onChange={setDestination}
              disabled={busy}
            />
          )}
          {destination === 'new' && (
            <label className="remote-collection-name">
              プレイリスト名
              <input
                value={name}
                onChange={(event) => setName(event.target.value)}
                disabled={busy}
                maxLength={100}
                required
              />
            </label>
          )}
        </div>
        <footer>
          <button type="button" disabled={busy} onClick={onClose}>
            キャンセル
          </button>
          <button
            type="submit"
            className="remote-primary"
            disabled={busy || !valid}
          >
            {busy ? '追加中…' : '追加する'}
          </button>
        </footer>
      </form>
    </dialog>
  )
}

export function RemoteCollectionActions({
  name,
  kind,
  busy,
  onEdit,
  onDelete,
}: {
  name: string
  kind: CollectionKind
  busy: boolean
  onEdit: () => void
  onDelete: () => void
}) {
  const details = useRemoteActionMenu()
  return (
    <details
      ref={details}
      className="remote-track-actions remote-album-actions"
    >
      <summary role="button" aria-label={`${name}のリスト操作`}>
        <MoreHorizontal size={21} />
      </summary>
      <div className="remote-track-menu">
        <button
          disabled={busy}
          onClick={() => {
            details.current!.open = false
            onEdit()
          }}
        >
          <Pencil size={18} />
          情報・内容を編集
        </button>
        <hr />
        <button
          className="remote-danger"
          disabled={busy}
          onClick={() => {
            details.current!.open = false
            onDelete()
          }}
        >
          <Trash2 size={18} />
          {kind === 'groups' ? 'グループを削除' : 'プレイリストを削除'}
        </button>
      </div>
    </details>
  )
}

export function RemoteCollectionEditor({
  draft,
  snapshot,
  activeEntryId,
  onClose,
  onSave,
}: {
  draft: CollectionDraft
  snapshot: CollectionSnapshot
  activeEntryId: string | null
  onClose: () => void
  onSave: (details: {
    name: string
    entries: { id: string; key: string }[]
    albumKeys: string[]
  }) => Promise<void>
}) {
  const playlist = snapshot.playlists.find((item) => item.id === draft.id)
  const group = snapshot.groups.find((item) => item.id === draft.id)
  const [name, setName] = useState(
    (draft.kind === 'playlists' ? playlist : group)?.name ?? '',
  )
  const [entries, setEntries] = useState<CollectionEntry[]>(
    playlist?.entries ?? [],
  )
  const [albumKeys, setAlbumKeys] = useState(
    new Set(group?.albums.map((album) => album.key)),
  )
  const [checked, setChecked] = useState(new Set<string>())
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const heading = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const reorder = useTrackReorder({
    entries: entries.map((entry) => ({ id: entry.id, trackId: entry.trackId })),
    disabled: busy,
    holdDelay: 400,
    onSave: async (next) =>
      setEntries((current) =>
        next.flatMap((entry) => {
          const item = current.find((item) => item.id === entry.id)
          return item ? [item] : []
        }),
      ),
  })
  useEffect(() => {
    const focus = document.activeElement
    const element = dialog.current
    element?.showModal()
    return () => {
      element?.close()
      if (focus instanceof HTMLElement && focus.isConnected) focus.focus()
    }
  }, [])
  const tracks = snapshot.albums.flatMap((album) => album.tracks)
  const normalize = (value: string) => value.normalize('NFKC').toLowerCase()
  const match = (value: string) =>
    normalize(value).includes(normalize(query).trim())
  const candidates = tracks.filter(
    (track) => match(track.title) || match(track.album),
  )
  const albums = [
    ...snapshot.albums.map((item) => ({
      key: item.key,
      title: item.album.title,
      album: item.album,
    })),
    ...(group?.albums ?? [])
      .filter(
        (item) => !snapshot.albums.some((album) => album.key === item.key),
      )
      .map((item) => ({ ...item, album: undefined })),
  ].filter((album) => match(album.title))
  function move(id: string, step: -1 | 1) {
    setEntries((items) => {
      const index = items.findIndex((item) => item.id === id)
      const to = index + step
      if (index < 0 || to < 0 || to >= items.length) return items
      const next = [...items]
      ;[next[index], next[to]] = [next[to], next[index]]
      return next
    })
  }
  async function submit() {
    if (busy) return
    const pending =
      draft.kind === 'playlists'
        ? tracks.filter((track) => checked.has(track.key))
        : []
    if (entries.length + pending.length > MAX_QUEUE_LENGTH) {
      setError(`プレイリストは${MAX_QUEUE_LENGTH}曲までです。`)
      return
    }
    if (
      draft.kind === 'playlists' &&
      activeEntryId &&
      playlist?.entries.some((entry) => entry.id === activeEntryId) &&
      !entries.some((entry) => entry.id === activeEntryId) &&
      !confirm(
        '再生中の曲をプレイリストから外すと、この端末の再生を停止します。保存しますか？',
      )
    )
      return
    setBusy(true)
    setError(null)
    try {
      await onSave({
        name,
        entries: [
          ...entries.map(({ id, key }) => ({ id, key })),
          ...pending.map(({ key }) => ({ id: crypto.randomUUID(), key })),
        ],
        albumKeys: [...albumKeys],
      })
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : 'リストを保存できませんでした。',
      )
    } finally {
      setBusy(false)
    }
  }
  const label = draft.kind === 'groups' ? 'グループ' : 'プレイリスト'
  return (
    <dialog
      ref={dialog}
      className="remote-collection-editor"
      aria-labelledby={heading}
      onCancel={(event) => {
        event.preventDefault()
        if (!busy) onClose()
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <header>
          <h2 id={heading}>
            端末の{label}を{draft.id === null ? '作成' : '編集'}
          </h2>
          <button
            type="button"
            className="remote-icon"
            aria-label="編集を閉じる"
            disabled={busy}
            onClick={onClose}
          >
            <X size={21} />
          </button>
        </header>
        <div className="remote-collection-editor-body">
          {error && (
            <p className="remote-error" role="alert">
              {error}
            </p>
          )}
          <label className="remote-collection-name">
            {label}名
            <input
              autoFocus
              required
              maxLength={100}
              value={name}
              disabled={busy}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          {draft.kind === 'playlists' && (
            <>
              <h3>登録する曲（{entries.length}曲）</h3>
              <ol
                className="remote-collection-entries"
                ref={reorder.containerRef}
                aria-label="プレイリストの曲順"
              >
                {entries.map((entry, index) => (
                  <li key={entry.id} {...reorder.rowProps(entry.id)}>
                    <button
                      type="button"
                      className="remote-queue-grip"
                      aria-label={`${index + 1}番目の曲を長押しして並べ替え`}
                      {...reorder.handleProps(entry.id)}
                      onContextMenu={(event) => event.preventDefault()}
                    >
                      <GripVertical size={16} />
                    </button>
                    <span>
                      <strong>{entry.title}</strong>
                      <small>
                        {tracks.some((track) => track.key === entry.key)
                          ? entry.album
                          : `${entry.album} · 端末に未保存`}
                      </small>
                    </span>
                    <button
                      type="button"
                      className="remote-icon"
                      aria-label={`${index + 1}番目の曲を上へ移動`}
                      disabled={busy || index === 0}
                      onClick={() => move(entry.id, -1)}
                    >
                      <ArrowUp size={17} />
                    </button>
                    <button
                      type="button"
                      className="remote-icon"
                      aria-label={`${index + 1}番目の曲を下へ移動`}
                      disabled={busy || index === entries.length - 1}
                      onClick={() => move(entry.id, 1)}
                    >
                      <ArrowDown size={17} />
                    </button>
                    <button
                      type="button"
                      className="remote-icon"
                      aria-label={`${index + 1}番目の曲をリストから外す`}
                      disabled={busy}
                      onClick={() =>
                        setEntries((items) =>
                          items.filter((item) => item.id !== entry.id),
                        )
                      }
                    >
                      <X size={17} />
                    </button>
                  </li>
                ))}
              </ol>
              {!entries.length && (
                <p className="remote-collection-help">
                  下から保存済みの曲を選んで追加できます。
                </p>
              )}
              {reorder.message && (
                <p className="remote-collection-help" role="status">
                  {reorder.message}
                </p>
              )}
            </>
          )}
          <label className="remote-collection-search">
            <Search size={18} />
            <input
              type="search"
              aria-label={
                draft.kind === 'groups'
                  ? '保存済みアルバムを検索'
                  : '保存済みの曲を検索'
              }
              placeholder="曲名・アルバム名で検索"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          {draft.kind === 'groups' ? (
            <>
              <p className="remote-collection-help">
                {albumKeys.size}枚を選択中
              </p>
              <div
                className="remote-collection-candidates"
                role="group"
                aria-label="追加するアルバム"
              >
                {albums.map((item) => (
                  <label key={item.key}>
                    <input
                      type="checkbox"
                      checked={albumKeys.has(item.key)}
                      disabled={busy}
                      onChange={(event) =>
                        setAlbumKeys((old) => {
                          const next = new Set(old)
                          if (event.target.checked) next.add(item.key)
                          else next.delete(item.key)
                          return next
                        })
                      }
                    />
                    <RemoteCover album={item.album} />
                    <span>
                      <strong>{item.title}</strong>
                      {!item.album && <small>端末に保存曲がありません</small>}
                    </span>
                  </label>
                ))}
              </div>
            </>
          ) : (
            <>
              <div className="remote-collection-pick-actions">
                <span>{checked.size}曲を選択中</span>
                <button
                  type="button"
                  disabled={busy || !candidates.length}
                  onClick={() =>
                    setChecked(
                      (old) =>
                        new Set([
                          ...old,
                          ...candidates.map((track) => track.key),
                        ]),
                    )
                  }
                >
                  表示中を選択
                </button>
                <button
                  type="button"
                  disabled={busy || !checked.size}
                  onClick={() => setChecked(new Set())}
                >
                  選択を解除
                </button>
              </div>
              <div
                className="remote-collection-candidates"
                role="group"
                aria-label="追加する曲"
              >
                {candidates.map((track) => (
                  <label key={track.key}>
                    <input
                      type="checkbox"
                      checked={checked.has(track.key)}
                      disabled={busy}
                      onChange={(event) =>
                        setChecked((old) => {
                          const next = new Set(old)
                          if (event.target.checked) next.add(track.key)
                          else next.delete(track.key)
                          return next
                        })
                      }
                    />
                    <span>
                      <strong>{track.title}</strong>
                      <small>{track.album}</small>
                    </span>
                  </label>
                ))}
              </div>
              <button
                type="button"
                className="remote-collection-add"
                disabled={
                  busy ||
                  !checked.size ||
                  entries.length + checked.size > MAX_QUEUE_LENGTH
                }
                onClick={() => {
                  setEntries((old) => [
                    ...old,
                    ...tracks
                      .filter((track) => checked.has(track.key))
                      .map((track) => ({ ...track, id: crypto.randomUUID() })),
                  ])
                  setChecked(new Set())
                }}
              >
                <Plus size={17} />
                選択した曲を追加
              </button>
            </>
          )}
          {!(draft.kind === 'groups' ? albums : candidates).length && (
            <p className="remote-collection-help">
              該当する保存済みの{draft.kind === 'groups' ? 'アルバム' : '曲'}
              がありません。
            </p>
          )}
        </div>
        <footer>
          <button type="button" disabled={busy} onClick={onClose}>
            キャンセル
          </button>
          <button
            type="submit"
            className="remote-primary"
            disabled={busy || !name.trim()}
          >
            {busy ? '保存中…' : '保存する'}
          </button>
        </footer>
      </form>
    </dialog>
  )
}
