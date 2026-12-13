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
  Pencil,
  Play,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react'
import type { LibrarySnapshot, Track } from '../../shared/types'
import type { Playlist, PlaylistDetails } from '../../shared/playlists'
import type { TempoUnit } from '../../shared/tempo'
import { resolvePlaylist } from '../../shared/playlists'
import { moveQueueEntry, MAX_QUEUE_LENGTH } from '../../shared/queue'
import { playlistDetailsSchema } from '../../shared/validation'
import { otherTrackTags, trackTagHeading } from '../../shared/tags'
import { errorMessage } from '../utils/errors'
import { TrackMenu, type TrackMenuItem } from './TrackMenu'
import { TrackBpm } from './TrackBpm'
import { TrackTagTitle } from './TrackOtherTags'
import { Cover } from './Cover'
import { formatTime } from './Player'
import { ReorderGrip, useTrackReorder } from './useTrackReorder'
import {
  PlaylistDestinations,
  type PlaylistDestination,
} from './PlaylistDestinations'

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
  onPlay,
  selectOnly,
  tagPriority,
  tempoUnit,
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
  onPlay: (playlist: Playlist, entryId?: string, autoplay?: boolean) => void
  selectOnly: boolean
  tagPriority: boolean
  tempoUnit: TempoUnit
  onBack: () => void
  trackMenuItems: (track: Track) => TrackMenuItem[]
}) {
  const [error, setError] = useState<string | null>(null)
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
  async function run(action: () => void | Promise<void>) {
    if (busy) return
    setError(null)
    try {
      await action()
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
                「新しく作る」からプレイリストを作成できます。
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
                  onClick={() => void run(() => onPlay(selected))}
                >
                  <Play size={15} />
                  プレイリストを再生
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
                <th>{tagPriority ? 'タグ / 曲名' : '曲名 / アルバム'}</th>
                <th className="time-column">時間</th>
                <th className="action-column">
                  <span className="sr-only">操作</span>
                </th>
              </tr>
            </thead>
            <tbody ref={reorder.containerRef}>
              {resolved.map((entry, index) => {
                const tagHeading = trackTagHeading(
                  entry.track.tags,
                  tagPriority,
                )
                const unavailableStatus = entry.track.deletedAt
                  ? 'ライブラリから削除済み'
                  : entry.track.missing
                    ? 'ファイルが見つかりません'
                    : null
                const unavailable = unavailableStatus !== null
                return (
                  <tr
                    key={entry.id}
                    className={`${unavailable ? 'missing' : ''}${tagHeading ? ' track-tag-priority' : ''}`}
                    data-tag-priority={tagPriority || undefined}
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
                        title={tagPriority ? entry.album.title : undefined}
                        aria-label={
                          selectOnly ? `${index + 1}番目の曲を選択` : undefined
                        }
                        disabled={busy || unavailable}
                        onClick={() =>
                          void run(() =>
                            onPlay(selected, entry.id, !selectOnly),
                          )
                        }
                      >
                        {tagHeading && (
                          <strong title={tagHeading}>{tagHeading}</strong>
                        )}
                        <TrackTagTitle
                          title={entry.track.title}
                          otherTagCount={
                            tagPriority
                              ? otherTrackTags(entry.track.tags).length
                              : 0
                          }
                          primary={!tagHeading}
                          status={tagPriority ? unavailableStatus : null}
                        />
                        {!tagPriority && (
                          <>
                            <span>{entry.album.title}</span>
                            {unavailableStatus && (
                              <span className="playlist-unavailable">
                                {unavailableStatus}
                              </span>
                            )}
                          </>
                        )}
                      </button>
                    </td>
                    <td className="time-column">
                      <TrackBpm
                        value={tagHeading ? entry.track.bpm : undefined}
                        tags={entry.track.tags}
                        unit={tempoUnit}
                      />
                      {formatTime(entry.track.duration)}
                    </td>
                    <td>
                      <div className="track-actions">
                        <button
                          className="track-play"
                          data-playback-shortcut
                          aria-keyshortcuts="Space"
                          aria-label={`${index + 1}番目の曲を再生`}
                          title="この曲からプレイリストを再生"
                          disabled={busy || unavailable}
                          onClick={() =>
                            void run(() => onPlay(selected, entry.id))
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
            左端の持ち手をドラッグすると、次回の再生順に反映されます。
            {selectOnly
              ? '曲名を押して選択し、▶でその曲から連続再生します。'
              : '曲名を押すと、その曲から連続再生します。'}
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
        プレイリスト名と曲順を保存します。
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

interface PlaylistAddProps {
  library: LibrarySnapshot
  onSave: (id: number | null, details: PlaylistDetails) => Promise<void>
  onClose: () => void
}

function appendTracks(
  playlist: Playlist | undefined,
  name: string,
  trackIds: number[],
) {
  return playlistDetailsSchema.safeParse({
    name: playlist?.name ?? name,
    entries: [
      ...(playlist?.entries ?? []),
      ...trackIds.map((trackId) => ({ id: crypto.randomUUID(), trackId })),
    ],
  })
}

export function PlaylistAddDialog({
  initialTrackIds,
  initialPlaylistId,
  ...props
}: PlaylistAddProps & {
  initialTrackIds?: number[]
  initialPlaylistId?: number
}) {
  const playlist = props.library.playlists.find(
    (item) => item.id === initialPlaylistId,
  )
  return initialTrackIds ? (
    <PlaylistTargetDialog
      {...props}
      trackIds={initialTrackIds}
      preferred={playlist}
    />
  ) : (
    <PlaylistTrackPicker {...props} playlist={playlist} />
  )
}

function PlaylistTargetDialog({
  library,
  trackIds,
  preferred,
  onSave,
  onClose,
}: PlaylistAddProps & {
  trackIds: number[]
  preferred?: Playlist
}) {
  const [destination, setDestination] = useState<PlaylistDestination>(
    preferred?.id ?? (library.playlists.length ? null : 'new'),
  )
  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ids = new Set(trackIds)
  const chosen = library.albums.flatMap((album) =>
    album.tracks
      .filter(
        (track) => ids.has(track.id) && !track.missing && !track.deletedAt,
      )
      .map((track) => ({ track, album })),
  )
  const playlist = library.playlists.find((item) => item.id === destination)
  const valid =
    !!chosen.length && (destination === 'new' ? !!name.trim() : !!playlist)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving || !valid) return
    const result = appendTracks(
      playlist,
      name,
      chosen.map(({ track }) => track.id),
    )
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
      className="playlist-target-dialog"
      busy={saving}
      onClose={onClose}
    >
      <p className="editor-description">
        {chosen.length === 1 ? (
          <>
            <strong>{chosen[0].track.title}</strong> · {chosen[0].album.title}
          </>
        ) : (
          `${chosen.length}曲を選択中`
        )}
      </p>
      {error && (
        <div className="notice" role="alert">
          {error}
        </div>
      )}
      <form onSubmit={(event) => void submit(event)}>
        <fieldset disabled={saving}>
          {library.playlists.length > 0 && (
            <PlaylistDestinations
              playlists={library.playlists}
              value={destination}
              onChange={setDestination}
              disabled={saving}
            />
          )}
          {destination === 'new' && (
            <label className="playlist-new-name">
              プレイリスト名
              <input
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={100}
                required
                autoComplete="off"
              />
            </label>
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
          <button className="button primary" disabled={saving || !valid}>
            {chosen.length}曲を追加
          </button>
        </div>
      </form>
    </Modal>
  )
}

function PlaylistTrackPicker({
  library,
  playlist,
  onSave,
  onClose,
}: PlaylistAddProps & { playlist?: Playlist }) {
  const tracks = library.albums.flatMap((album) =>
    album.tracks.map((track) => ({ album, track })),
  )
  const [trackIds, setTrackIds] = useState<number[]>([])
  const [albumId, setAlbumId] = useState(library.albums[0]?.id ?? 0)
  const [query, setQuery] = useState('')
  const terms = query
    .normalize('NFKC')
    .toLocaleLowerCase('ja')
    .trim()
    .split(/\s+/u)
    .filter(Boolean)
  const albums = library.albums.filter((album) => {
    const title = album.title.normalize('NFKC').toLocaleLowerCase('ja')
    return terms.every((term) => title.includes(term))
  })
  const matchingAlbumIds = new Set(albums.map((album) => album.id))
  const visible = tracks.filter(
    ({ album }) =>
      matchingAlbumIds.has(album.id) && (!albumId || album.id === albumId),
  )
  const selectedIds = new Set(trackIds)
  const chosen = tracks.filter(
    ({ track }) => selectedIds.has(track.id) && !track.missing,
  )
  const selectedCounts = new Map<number, number>()
  for (const { album } of chosen)
    selectedCounts.set(album.id, (selectedCounts.get(album.id) ?? 0) + 1)
  const activeAlbum = albums.find((album) => album.id === albumId)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving || !chosen.length || !playlist) return
    const result = appendTracks(
      playlist,
      playlist.name,
      chosen.map(({ track }) => track.id),
    )
    if (!result.success) {
      setError(result.error.issues[0].message)
      return
    }
    setSaving(true)
    setError(null)
    try {
      await onSave(playlist.id, result.data)
      onClose()
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setSaving(false)
    }
  }
  return (
    <Modal
      title={
        playlist ? `「${playlist.name}」に曲を追加` : 'プレイリストに曲を追加'
      }
      busy={saving}
      onClose={onClose}
      className="playlist-add-dialog"
    >
      {error && (
        <div className="notice" role="alert">
          {error}
        </div>
      )}
      <form onSubmit={(event) => void submit(event)}>
        <fieldset className="playlist-picker-fields" disabled={saving}>
          <div className="playlist-browser">
            <section
              className="playlist-albums-pane"
              aria-label="曲を探すアルバム"
            >
              <label htmlFor="playlist-album-search">アルバムを探す</label>
              <div className="playlist-album-search">
                <Search size={16} aria-hidden="true" />
                <input
                  id="playlist-album-search"
                  type="search"
                  aria-label="アルバム名を検索"
                  placeholder="アルバム名で検索"
                  value={query}
                  autoComplete="off"
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.nativeEvent.isComposing)
                      event.preventDefault()
                  }}
                  onChange={(event) => {
                    setQuery(event.target.value)
                    setAlbumId(0)
                  }}
                />
                {query && (
                  <button
                    type="button"
                    className="icon-button"
                    aria-label="アルバム検索をクリア"
                    onClick={() => {
                      setQuery('')
                      setAlbumId(0)
                    }}
                  >
                    <X size={14} />
                  </button>
                )}
              </div>
              <div className="playlist-album-picker">
                <button
                  type="button"
                  className={`playlist-album-choice ${albumId === 0 ? 'active' : ''}`}
                  aria-label="すべてのアルバム"
                  aria-pressed={albumId === 0}
                  onClick={() => setAlbumId(0)}
                >
                  <ListMusic size={22} />
                  <span>
                    <strong>すべてのアルバム</strong>
                    <small>{albums.length}枚</small>
                  </span>
                </button>
                {albums.map((album) => (
                  <button
                    key={album.id}
                    type="button"
                    className={`playlist-album-choice ${albumId === album.id ? 'active' : ''}`}
                    aria-label={album.title}
                    aria-pressed={albumId === album.id}
                    onClick={() => setAlbumId(album.id)}
                  >
                    <Cover album={album} token={library.token} />
                    <span>
                      <strong title={album.title}>{album.title}</strong>
                      <small>
                        {album.tracks.length}曲
                        {selectedCounts.has(album.id) && (
                          <span className="playlist-album-selected">
                            {' '}
                            · {selectedCounts.get(album.id)}曲選択
                          </span>
                        )}
                      </small>
                    </span>
                  </button>
                ))}
                {!albums.length && (
                  <p className="empty-tracks">
                    {query
                      ? '一致するアルバムがありません。'
                      : 'アルバムがありません。'}
                  </p>
                )}
              </div>
            </section>
            <section className="playlist-tracks-pane" aria-label="曲を選択">
              <h3 title={activeAlbum?.title}>
                {activeAlbum?.title ?? (query ? '検索結果' : 'すべての曲')}
              </h3>
              <div className="track-selection-tools">
                <span>{visible.length}曲</span>
                <button
                  className="button secondary"
                  type="button"
                  aria-label="表示中の曲をすべて選択"
                  disabled={!visible.some(({ track }) => !track.missing)}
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
                  すべて選択
                </button>
                <button
                  className="button secondary"
                  type="button"
                  disabled={!chosen.length}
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
                      checked={selectedIds.has(track.id) && !track.missing}
                      disabled={track.missing}
                      onChange={(event) =>
                        setTrackIds((ids) =>
                          event.target.checked
                            ? [...new Set([...ids, track.id])]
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
                  <p className="empty-tracks">
                    {query && !albums.length
                      ? 'アルバム名を変えて検索してください。'
                      : 'このアルバムには曲がありません。'}
                  </p>
                )}
              </div>
            </section>
          </div>
        </fieldset>
        <div className="playlist-add-footer">
          <strong role="status" aria-live="polite">
            {chosen.length}曲を選択中
          </strong>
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
              disabled={saving || !chosen.length || !playlist}
            >
              {chosen.length}曲を追加
            </button>
          </div>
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
        このプレイリストの登録を削除します。音源はライブラリに残ります。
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
