import {
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type FormEvent,
} from 'react'
import {
  ArrowLeft,
  ArrowUpRight,
  ListMusic,
  Grid2X2,
  ArrowDown,
  ArrowUp,
  ListPlus,
  Pencil,
  Play,
  Plus,
  Trash2,
  X,
} from 'lucide-react'
import type { LibrarySnapshot, Track } from '../../shared/types'
import type {
  Playlist,
  PlaylistDetails,
  PlaylistQueueMode,
} from '../../shared/playlists'
import { resolvePlaylist } from '../../shared/playlists'
import { moveQueueEntry, MAX_QUEUE_LENGTH } from '../../shared/queue'
import { playlistDetailsSchema } from '../../shared/validation'
import { errorMessage } from '../utils/errors'
import { TrackMenu, type TrackMenuItem } from './TrackMenu'
import { Cover } from './Cover'
import { formatTime } from './Player'
import { ReorderGrip, useTrackReorder } from './useTrackReorder'

function Modal({
  title,
  busy,
  onClose,
  children,
  className = '',
}: {
  title: string
  busy: boolean
  onClose: () => void
  children: ReactNode
  className?: string
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const id = useId()
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])
  return (
    <dialog
      ref={dialog}
      className={`album-editor ${className}`}
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault()
        if (!busy) onClose()
      }}
    >
      <div className="editor-heading">
        <h2 id={id}>{title}</h2>
        <button
          className="icon-button"
          aria-label="閉じる"
          disabled={busy}
          onClick={onClose}
        >
          <X size={20} />
        </button>
      </div>
      {children}
    </dialog>
  )
}

function PlaylistArtwork({
  library,
  playlist,
}: {
  library: LibrarySnapshot
  playlist: Playlist
}) {
  const albums = [
    ...new Map(
      resolvePlaylist(library, playlist).map(({ album }) => [album.id, album]),
    ).values(),
  ].slice(0, 4)
  return (
    <div
      className={`playlist-artwork ${albums.length > 1 ? 'mosaic' : ''}`}
      aria-hidden="true"
    >
      {albums.length ? (
        (albums.length > 1
          ? Array.from(
              { length: 4 },
              (_, index) => albums[index % albums.length],
            )
          : albums
        ).map((album, index) => (
          <Cover
            key={`${album.id}:${index}`}
            album={album}
            token={library.token}
          />
        ))
      ) : (
        <div className="cover-placeholder">
          <ListMusic strokeWidth={1} />
          <span>{playlist.name}</span>
        </div>
      )}
    </div>
  )
}

export function PlaylistView({
  library,
  selectedId,
  onSelect,
  busy,
  onNew,
  onRename,
  onAdd,
  onDelete,
  onSave,
  onQueue,
  selectOnly,
  onBack,
  trackMenuItems,
}: {
  library: LibrarySnapshot
  selectedId: number | null
  onSelect: (id: number) => void
  busy: boolean
  onNew: () => void
  onRename: (playlist: Playlist) => void
  onAdd: (id: number) => void
  onDelete: (playlist: Playlist) => void
  onSave: (id: number | null, details: PlaylistDetails) => Promise<void>
  onQueue: (
    id: number,
    mode: PlaylistQueueMode,
    entryId?: string,
    autoplay?: boolean,
  ) => Promise<void>
  selectOnly: boolean
  onBack: () => void
  trackMenuItems: (track: Track) => TrackMenuItem[]
}) {
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const selected = library.playlists.find((item) => item.id === selectedId)
  const resolved = selected ? resolvePlaylist(library, selected) : []
  const reorder = useTrackReorder({
    entries: selected?.entries ?? [],
    disabled: busy,
    onSave: async (entries) => {
      if (selected) await onSave(selected.id, { name: selected.name, entries })
    },
  })
  const playable = resolved.some(
    (entry) => !entry.track.missing && !entry.track.deletedAt,
  )
  async function run(action: () => Promise<void>, success?: string) {
    if (busy) return
    setError(null)
    setMessage(null)
    try {
      await action()
      if (success) setMessage(success)
    } catch (failure) {
      setError(errorMessage(failure))
    }
  }
  return (
    <section className="playlist-page" aria-label="プレイリスト">
      {reorder.error && (
        <div className="notice" role="alert">
          {reorder.error}
        </div>
      )}
      <p className="sr-only" aria-live="polite">
        {reorder.message}
      </p>
      {error && (
        <div className="notice" role="alert">
          {error}
        </div>
      )}
      {message && (
        <p className="import-summary" role="status">
          {message}
        </p>
      )}
      {!selected ? (
        <>
          <div className="page-heading">
            <div>
              <span className="eyebrow accent">YOUR PLAYLIST COLLECTION</span>
              <h1>
                わたしのプレイリスト<span className="heading-dot">.</span>
              </h1>
              <p>お気に入りの曲順を、いつでもここから。</p>
            </div>
            <button className="button primary" disabled={busy} onClick={onNew}>
              <Plus size={16} />
              新しく作る
            </button>
          </div>
          <div className="collection-toolbar">
            <div>
              <span className="collection-label">
                <Grid2X2 size={17} />
                すべてのプレイリスト
              </span>
              <span className="collection-count">
                {library.playlists.length}件
              </span>
            </div>
            <span className="sort-label">名前順</span>
          </div>
          {library.playlists.length ? (
            <div className="album-grid" aria-label="プレイリスト一覧">
              {library.playlists.map((playlist) => (
                <button
                  className="album-card"
                  key={playlist.id}
                  aria-label={playlist.name}
                  onClick={() => onSelect(playlist.id)}
                >
                  <div className="album-art">
                    <PlaylistArtwork library={library} playlist={playlist} />
                    <span className="album-open">
                      <ArrowUpRight size={22} />
                    </span>
                  </div>
                  <strong title={playlist.name}>{playlist.name}</strong>
                  <span className="album-caption">
                    {playlist.entries.length}曲 · プレイリスト
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <div className="empty-state">
              <div className="empty-icon">
                <ListMusic size={48} strokeWidth={1.25} />
              </div>
              <h2>プレイリストを、ここから。</h2>
              <p>
                プレイリストはまだありません。
                <br />
                「新しく作る」や、キュー画面の「プレイリストに保存」から作成できます。
              </p>
            </div>
          )}
        </>
      ) : (
        <>
          <button className="back-link" onClick={onBack}>
            <ArrowLeft size={16} />
            プレイリスト一覧に戻る
          </button>
          <section className="album-detail" aria-label="プレイリストの内容">
            <div className="cover-drop">
              <PlaylistArtwork library={library} playlist={selected} />
            </div>
            <div className="album-information">
              <span className="eyebrow accent">YOUR PLAYLIST COLLECTION</span>
              <div className="album-title-row">
                <h1>{selected.name}</h1>
                <button
                  className="button secondary"
                  aria-label="プレイリスト名を変更"
                  disabled={busy}
                  onClick={() => onRename(selected)}
                >
                  <Pencil size={16} />
                  名前を変更
                </button>
              </div>
              <p>プレイリスト</p>
              <div className="album-stats">
                <ListMusic size={16} />
                <span>{selected.entries.length}曲</span>
                <span>·</span>
                <span>
                  {formatTime(
                    resolved.reduce(
                      (sum, entry) => sum + (entry.track.duration ?? 0),
                      0,
                    ),
                  )}
                </span>
              </div>
              <div className="playlist-toolbar">
                <button
                  className="button primary"
                  disabled={busy || !playable}
                  title="現在のキューを置き換えて、先頭から連続再生します"
                  onClick={() =>
                    void run(() => onQueue(selected.id, 'replace'))
                  }
                >
                  <Play size={15} />
                  置き換えて再生
                </button>
                <button
                  className="button secondary"
                  disabled={busy || !playable}
                  onClick={() =>
                    void run(
                      () => onQueue(selected.id, 'append'),
                      'キューに追加しました。',
                    )
                  }
                >
                  <ListPlus size={15} />
                  キューに追加
                </button>
              </div>
            </div>
          </section>
          <div className="track-heading">
            <h2>収録曲</h2>
            <div className="track-tools">
              <button
                className="button secondary"
                disabled={busy}
                onClick={() => onDelete(selected)}
              >
                <Trash2 size={15} />
                プレイリストを削除
              </button>
              <button
                className="button primary"
                disabled={busy || selected.entries.length >= MAX_QUEUE_LENGTH}
                onClick={() => onAdd(selected.id)}
              >
                <Plus size={16} />
                曲を追加
              </button>
            </div>
          </div>
          <table
            className="track-table playlist-entries"
            aria-label="プレイリストの曲"
          >
            <thead>
              <tr>
                <th className="reorder-column">
                  <span className="sr-only">並べ替え</span>
                </th>
                <th className="number-column">#</th>
                <th>曲名 / アルバム</th>
                <th className="time-column">時間</th>
                <th className="action-column">
                  <span className="sr-only">操作</span>
                </th>
              </tr>
            </thead>
            <tbody ref={reorder.containerRef}>
              {resolved.map((entry, index) => {
                const unavailable =
                  entry.track.missing || !!entry.track.deletedAt
                return (
                  <tr
                    key={entry.id}
                    className={unavailable ? 'missing' : ''}
                    {...reorder.rowProps(entry.id)}
                  >
                    <td className="reorder-column">
                      <ReorderGrip
                        label={`プレイリストの${index + 1}番目の曲をドラッグして並べ替え`}
                        {...reorder.handleProps(entry.id)}
                      />
                    </td>
                    <td className="number-column">
                      {String(index + 1).padStart(2, '0')}
                    </td>
                    <td>
                      <button
                        className="track-title"
                        data-playback-shortcut
                        aria-keyshortcuts="Space"
                        aria-label={
                          selectOnly ? `${index + 1}番目の曲を選択` : undefined
                        }
                        disabled={busy || unavailable}
                        onClick={() =>
                          void run(() =>
                            onQueue(
                              selected.id,
                              'replace',
                              entry.id,
                              !selectOnly,
                            ),
                          )
                        }
                      >
                        <strong>{entry.track.title}</strong>
                        <span>{entry.album.title}</span>
                        {unavailable && (
                          <span className="playlist-unavailable">
                            {entry.track.deletedAt
                              ? 'ライブラリから削除済み'
                              : 'ファイルが見つかりません'}
                          </span>
                        )}
                      </button>
                    </td>
                    <td className="time-column">
                      {formatTime(entry.track.duration)}
                    </td>
                    <td>
                      <div className="track-actions">
                        <button
                          className="track-play"
                          data-playback-shortcut
                          aria-keyshortcuts="Space"
                          aria-label={`${index + 1}番目の曲を再生`}
                          title="キューを置き換えて、この曲から再生"
                          disabled={busy || unavailable}
                          onClick={() =>
                            void run(() =>
                              onQueue(selected.id, 'replace', entry.id),
                            )
                          }
                        >
                          <Play size={17} fill="currentColor" />
                        </button>
                        <TrackMenu
                          label={`${index + 1}番目のプレイリスト曲の操作`}
                          disabled={busy}
                          items={[
                            ...trackMenuItems(entry.track),
                            {
                              label: '上へ移動',
                              ariaLabel: `${index + 1}番目の曲を上へ移動`,
                              icon: <ArrowUp size={16} />,
                              disabled: index === 0,
                              onSelect: () =>
                                void run(() =>
                                  onSave(selected.id, {
                                    name: selected.name,
                                    entries: moveQueueEntry(
                                      selected.entries,
                                      entry.id,
                                      -1,
                                    ),
                                  }),
                                ),
                            },
                            {
                              label: '下へ移動',
                              ariaLabel: `${index + 1}番目の曲を下へ移動`,
                              icon: <ArrowDown size={16} />,
                              disabled: index === selected.entries.length - 1,
                              onSelect: () =>
                                void run(() =>
                                  onSave(selected.id, {
                                    name: selected.name,
                                    entries: moveQueueEntry(
                                      selected.entries,
                                      entry.id,
                                      1,
                                    ),
                                  }),
                                ),
                            },
                            {
                              label: 'プレイリストから外す',
                              ariaLabel: `${index + 1}番目の曲をプレイリストから外す`,
                              icon: <X size={16} />,
                              danger: true,
                              onSelect: () =>
                                void run(() =>
                                  onSave(selected.id, {
                                    name: selected.name,
                                    entries: selected.entries.filter(
                                      (item) => item.id !== entry.id,
                                    ),
                                  }),
                                ),
                            },
                          ]}
                        />
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          {!resolved.length && (
            <p className="empty-tracks">
              曲がありません。「曲を追加」からアルバム内の曲をまとめて選べます。
            </p>
          )}
          <p className="queue-help">
            左端の持ち手をドラッグして並べ替えます。画面の端では自動スクロールします。順番は自動保存し、プレイリストを編集しても音源と現在のキューは残ります。
            {selectOnly
              ? '曲名を押すとキューを置き換えてその曲を選択し、▶で連続再生を開始します。'
              : '曲名や再生ボタンではキューを置き換え、その曲から連続再生します。'}
          </p>
        </>
      )}
    </section>
  )
}

export function PlaylistNameDialog({
  draft,
  onSave,
  onClose,
}: {
  draft: { id: number | null; details: PlaylistDetails }
  onSave: (id: number | null, details: PlaylistDetails) => Promise<void>
  onClose: () => void
}) {
  const [name, setName] = useState(draft.details.name)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving) return
    const result = playlistDetailsSchema.safeParse({
      name,
      entries: draft.details.entries,
    })
    if (!result.success) {
      setError(result.error.issues[0].message)
      return
    }
    setSaving(true)
    setError(null)
    try {
      await onSave(draft.id, result.data)
      onClose()
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setSaving(false)
    }
  }
  return (
    <Modal
      title={draft.id === null ? 'プレイリストを作成' : 'プレイリスト名を変更'}
      busy={saving}
      onClose={onClose}
    >
      <p className="editor-description">
        {draft.details.entries.length}
        曲の順番を保存します。音源や現在のキューは変更しません。
      </p>
      {error && (
        <div className="notice" role="alert">
          {error}
        </div>
      )}
      <form onSubmit={(event) => void submit(event)}>
        <fieldset disabled={saving}>
          <label htmlFor="playlist-name">プレイリスト名</label>
          <input
            id="playlist-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={100}
            required
            autoFocus
            placeholder="例：初級クラス、クリスマスデモ"
            autoComplete="off"
          />
        </fieldset>
        <div className="editor-actions">
          <button
            className="button secondary"
            type="button"
            disabled={saving}
            onClick={onClose}
          >
            キャンセル
          </button>
          <button className="button primary" disabled={saving || !name.trim()}>
            保存する
          </button>
        </div>
      </form>
    </Modal>
  )
}

export function PlaylistAddDialog({
  library,
  initialTrackIds,
  initialPlaylistId,
  onSave,
  onClose,
}: {
  library: LibrarySnapshot
  initialTrackIds?: number[]
  initialPlaylistId?: number
  onSave: (id: number | null, details: PlaylistDetails) => Promise<void>
  onClose: () => void
}) {
  const tracks = library.albums.flatMap((album) =>
    album.tracks.map((track) => ({ album, track })),
  )
  const [trackIds, setTrackIds] = useState<number[]>(initialTrackIds ?? [])
  const [albumId, setAlbumId] = useState(
    tracks.find(({ track }) => initialTrackIds?.includes(track.id))?.album.id ??
      0,
  )
  const visible = tracks.filter(({ album }) => !albumId || album.id === albumId)
  const chosen = tracks.filter(
    ({ track }) => trackIds.includes(track.id) && !track.missing,
  )
  const [playlistId, setPlaylistId] = useState(
    initialPlaylistId ?? library.playlists[0]?.id ?? 0,
  )
  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const playlist = library.playlists.find((item) => item.id === playlistId)
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving || !chosen.length) return
    const result = playlistDetailsSchema.safeParse({
      name: playlist?.name ?? name,
      entries: [
        ...(playlist?.entries ?? []),
        ...chosen.map(({ track }) => ({
          id: crypto.randomUUID(),
          trackId: track.id,
        })),
      ],
    })
    if (!result.success) {
      setError(result.error.issues[0].message)
      return
    }
    setSaving(true)
    setError(null)
    try {
      await onSave(playlist?.id ?? null, result.data)
      onClose()
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setSaving(false)
    }
  }
  return (
    <Modal
      title="プレイリストに曲を追加"
      busy={saving}
      onClose={onClose}
      className="playlist-add-dialog"
    >
      <p className="editor-description">
        アルバム内の曲を複数選んで、曲順にまとめて追加できます。同じ曲も複数回追加できます。
      </p>
      {error && (
        <div className="notice" role="alert">
          {error}
        </div>
      )}
      <form onSubmit={(event) => void submit(event)}>
        <fieldset disabled={saving}>
          <label htmlFor="playlist-add-album">曲を探すアルバム</label>
          <select
            id="playlist-add-album"
            value={albumId}
            onChange={(event) => setAlbumId(Number(event.target.value))}
          >
            <option value={0}>すべてのアルバム</option>
            {library.albums.map((album) => (
              <option key={album.id} value={album.id}>
                {album.title}
              </option>
            ))}
          </select>
          <div className="track-selection-tools">
            <strong>{chosen.length}曲を選択中</strong>
            <button
              className="button secondary"
              type="button"
              onClick={() =>
                setTrackIds((ids) => [
                  ...new Set([
                    ...ids,
                    ...visible
                      .filter(({ track }) => !track.missing)
                      .map(({ track }) => track.id),
                  ]),
                ])
              }
            >
              表示中の曲をすべて選択
            </button>
            <button
              className="button secondary"
              type="button"
              onClick={() => setTrackIds([])}
            >
              選択を解除
            </button>
          </div>
          <div
            className="playlist-track-picker"
            role="group"
            aria-label="追加する曲"
          >
            {visible.map(({ album, track }) => (
              <label key={track.id} className="playlist-track-option">
                <input
                  type="checkbox"
                  aria-label={`${track.title}（${album.title}）を選択`}
                  checked={trackIds.includes(track.id) && !track.missing}
                  disabled={track.missing}
                  onChange={(event) =>
                    setTrackIds((ids) =>
                      event.target.checked
                        ? [...ids, track.id]
                        : ids.filter((id) => id !== track.id),
                    )
                  }
                />
                <span>
                  <strong>{track.title}</strong>
                  <small>
                    {album.title}
                    {track.missing ? ' · ファイルが見つかりません' : ''}
                  </small>
                </span>
                <span>{formatTime(track.duration)}</span>
              </label>
            ))}
            {!visible.length && (
              <p className="empty-tracks">このアルバムには曲がありません。</p>
            )}
          </div>
          <label htmlFor="playlist-add-target">追加先のプレイリスト</label>
          <select
            id="playlist-add-target"
            value={playlistId}
            onChange={(event) => setPlaylistId(Number(event.target.value))}
          >
            {library.playlists.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
            <option value={0}>新しいプレイリストを作成</option>
          </select>
          {!playlist && (
            <>
              <label htmlFor="playlist-add-name">プレイリスト名</label>
              <input
                id="playlist-add-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={100}
                required
                autoComplete="off"
              />
            </>
          )}
        </fieldset>
        <div className="editor-actions">
          <button
            className="button secondary"
            type="button"
            disabled={saving}
            onClick={onClose}
          >
            キャンセル
          </button>
          <button
            className="button primary"
            disabled={saving || !chosen.length || (!playlist && !name.trim())}
          >
            追加する
          </button>
        </div>
      </form>
    </Modal>
  )
}

export function PlaylistDeleteDialog({
  playlist,
  onDelete,
  onClose,
}: {
  playlist: Playlist
  onDelete: () => Promise<void>
  onClose: () => void
}) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function remove() {
    if (saving) return
    setSaving(true)
    setError(null)
    try {
      await onDelete()
      onClose()
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setSaving(false)
    }
  }
  return (
    <Modal title="プレイリストを削除しますか？" busy={saving} onClose={onClose}>
      <p className="delete-track-title">{playlist.name}</p>
      <p className="editor-description">
        このプレイリストを削除します。音源と現在のキューは残ります。
      </p>
      {error && (
        <div className="notice" role="alert">
          {error}
        </div>
      )}
      <div className="editor-actions">
        <button
          className="button secondary"
          disabled={saving}
          onClick={onClose}
        >
          キャンセル
        </button>
        <button
          className="button danger"
          disabled={saving}
          onClick={() => void remove()}
        >
          削除する
        </button>
      </div>
    </Modal>
  )
}
