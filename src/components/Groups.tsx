import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react'
import {
  ArrowLeft,
  ArrowUpRight,
  Folder,
  FolderPlus,
  Grid2X2,
  LoaderCircle,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react'
import type { Album, LibrarySnapshot } from '../../shared/types'
import type { AlbumGroup, AlbumGroupDetails } from '../../shared/groups'
import { groupDetailsSchema } from '../../shared/validation'
import { albumMatchesTags, uniqueTags } from '../../shared/tags'
import { Cover } from './Cover'
import { TagFilter, TagList } from './Tags'
import { TrackMenu } from './TrackMenu'
import { errorMessage } from '../utils/errors'

export type GroupEditorDraft = {
  id: number | null
  details: AlbumGroupDetails
  mode: 'create' | 'rename' | 'albums'
}

function GroupModal({
  title,
  busy,
  onClose,
  children,
  className = '',
}: {
  className?: string
  title: string
  busy: boolean
  onClose: () => void
  children: ReactNode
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
      className={`album-editor group-dialog ${className}`}
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault()
        if (!busy) onClose()
      }}
    >
      <div className="editor-heading">
        <h2 id={id}>{title}</h2>
        <button
          type="button"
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

export function GroupEditor({
  draft,
  library,
  onSave,
  onClose,
}: {
  draft: GroupEditorDraft
  library: LibrarySnapshot
  onSave: (id: number | null, details: AlbumGroupDetails) => Promise<void>
  onClose: () => void
}) {
  const [name, setName] = useState(draft.details.name)
  const [selected, setSelected] = useState(draft.details.albumIds)
  const selectedIds = new Set(selected)
  const [query, setQuery] = useState('')
  const terms = query
    .normalize('NFKC')
    .toLocaleLowerCase('ja')
    .trim()
    .split(/\s+/u)
    .filter(Boolean)
  const visible = library.albums.filter((album) => {
    const title = album.title.normalize('NFKC').toLocaleLowerCase('ja')
    return terms.every((term) => title.includes(term))
  })
  const selectedAlbums = library.albums.filter((album) =>
    selectedIds.has(album.id),
  )
  const pickingAlbums = draft.mode !== 'rename'
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const fieldId = useId()
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (saving) return
    const parsed = groupDetailsSchema.safeParse({ name, albumIds: selected })
    if (!parsed.success) {
      setError(parsed.error.issues[0].message)
      return
    }
    setSaving(true)
    setError(null)
    try {
      await onSave(draft.id, parsed.data)
      onClose()
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setSaving(false)
    }
  }
  return (
    <GroupModal
      title={
        draft.mode === 'create'
          ? 'グループを作成'
          : draft.mode === 'rename'
            ? 'グループ名を変更'
            : 'アルバムを追加・整理'
      }
      busy={saving}
      onClose={onClose}
      className={pickingAlbums ? 'group-picker-dialog' : ''}
    >
      <form onSubmit={(event) => void submit(event)}>
        {error && (
          <div className="notice" role="alert">
            {error}
          </div>
        )}
        <fieldset
          disabled={saving}
          className={pickingAlbums ? 'group-picker-fields' : undefined}
        >
          {draft.mode !== 'albums' ? (
            <>
              <label htmlFor={fieldId}>グループ名</label>
              <input
                id={fieldId}
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={100}
                required
                autoComplete="off"
              />
            </>
          ) : (
            <p className="group-picker-context" title={name}>
              {name}
            </p>
          )}
          {pickingAlbums && (
            <div className="group-picker-browser">
              <section
                className="group-picker-pane"
                aria-label="アルバムを探す"
              >
                <div className="group-picker-pane-heading">
                  <label htmlFor={`${fieldId}-search`}>アルバムを探す</label>
                  <div className="group-album-search">
                    <Search size={16} aria-hidden="true" />
                    <input
                      id={`${fieldId}-search`}
                      type="search"
                      aria-label="アルバム名を検索"
                      placeholder="アルバム名で検索"
                      value={query}
                      autoComplete="off"
                      onChange={(event) => setQuery(event.target.value)}
                      onKeyDown={(event) => {
                        if (
                          event.key === 'Enter' &&
                          !event.nativeEvent.isComposing
                        )
                          event.preventDefault()
                      }}
                    />
                    {query && (
                      <button
                        type="button"
                        className="icon-button"
                        aria-label="アルバム検索をクリア"
                        onClick={() => setQuery('')}
                      >
                        <X size={14} />
                      </button>
                    )}
                  </div>
                </div>
                <div className="group-picker-toolbar">
                  <span>{visible.length}枚</span>
                  <button
                    type="button"
                    className="button secondary"
                    disabled={!visible.length}
                    onClick={() =>
                      setSelected((ids) => [
                        ...new Set([
                          ...ids,
                          ...visible.map((album) => album.id),
                        ]),
                      ])
                    }
                  >
                    表示中をすべて選択
                  </button>
                </div>
                <div
                  className="group-album-picker"
                  role="group"
                  aria-label="グループに登録するアルバム"
                >
                  {visible.map((album) => (
                    <label key={album.id} className="group-album-option">
                      <input
                        type="checkbox"
                        checked={selectedIds.has(album.id)}
                        aria-label={album.title}
                        onChange={(event) =>
                          setSelected((ids) =>
                            event.target.checked
                              ? [...new Set([...ids, album.id])]
                              : ids.filter((id) => id !== album.id),
                          )
                        }
                      />
                      <Cover album={album} token={library.token} />
                      <span>
                        <strong>{album.title}</strong>
                        <small>
                          {album.artist || 'アーティスト未登録'} ·{' '}
                          {album.tracks.length}曲
                        </small>
                      </span>
                    </label>
                  ))}
                  {!visible.length && (
                    <p className="empty-tracks">
                      {library.albums.length
                        ? '一致するアルバムがありません。'
                        : '音源を取り込むと、ここからアルバムを選べます。'}
                    </p>
                  )}
                </div>
              </section>
              <section
                className="group-picker-pane"
                aria-label="選択中のアルバム"
              >
                <div className="group-picker-pane-heading">
                  <h3>選択中のアルバム</h3>
                  <p>選択を外しても、元の音源は残ります。</p>
                </div>
                <div className="group-picker-toolbar">
                  <span>{selected.length}枚</span>
                  <button
                    type="button"
                    className="button secondary"
                    disabled={!selected.length}
                    onClick={() => setSelected([])}
                  >
                    選択を解除
                  </button>
                </div>
                <div className="group-album-picker group-selected-albums">
                  {selectedAlbums.map((album) => (
                    <div key={album.id} className="group-album-option">
                      <Cover album={album} token={library.token} />
                      <span>
                        <strong>{album.title}</strong>
                        <small>{album.tracks.length}曲</small>
                      </span>
                      <button
                        type="button"
                        className="icon-button"
                        aria-label={`${album.title}を選択から外す`}
                        onClick={() =>
                          setSelected((ids) =>
                            ids.filter((id) => id !== album.id),
                          )
                        }
                      >
                        <X size={16} />
                      </button>
                    </div>
                  ))}
                  {!selectedAlbums.length && (
                    <p className="empty-tracks">
                      左の一覧からアルバムを選択してください。
                    </p>
                  )}
                </div>
              </section>
            </div>
          )}
        </fieldset>
        <div className={pickingAlbums ? 'group-picker-footer' : undefined}>
          {pickingAlbums && (
            <strong role="status" aria-live="polite">
              {selected.length}枚を選択中
            </strong>
          )}
          <div className="editor-actions">
            <button
              type="button"
              className="button secondary"
              disabled={saving}
              onClick={onClose}
            >
              キャンセル
            </button>
            <button
              type="submit"
              className="button primary"
              disabled={saving || !name.trim()}
            >
              {saving && <LoaderCircle size={16} className="spin" />}
              {draft.mode === 'create' ? '作成する' : '保存する'}
            </button>
          </div>
        </div>
      </form>
    </GroupModal>
  )
}

export function GroupDeletion({
  group,
  onDelete,
  onClose,
}: {
  group: AlbumGroup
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
    <GroupModal title="グループを削除" busy={saving} onClose={onClose}>
      <p className="editor-description">
        「{group.name}
        」を削除します。登録されているアルバム・音源・タグは残ります。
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
          {saving && <LoaderCircle size={16} className="spin" />}削除する
        </button>
      </div>
    </GroupModal>
  )
}

function GroupArtwork({
  group,
  library,
}: {
  group: AlbumGroup
  library: LibrarySnapshot
}) {
  const ids = new Set(group.albumIds)
  const members = library.albums
    .filter((album) => ids.has(album.id))
    .slice(0, 4)
  return (
    <div
      className={`playlist-artwork ${members.length > 1 ? 'mosaic' : ''}`}
      aria-hidden="true"
    >
      {members.length ? (
        (members.length > 1
          ? Array.from({ length: 4 }, (_, i) => members[i % members.length])
          : members
        ).map((album, i) => (
          <Cover key={i} album={album} token={library.token} />
        ))
      ) : (
        <div className="cover-placeholder">
          <Folder strokeWidth={1} />
          <span>{group.name}</span>
        </div>
      )}
    </div>
  )
}

export function GroupsView({
  library,
  selectedId,
  busy,
  tags,
  onTags,
  onSelect,
  onOpenAlbum,
  onNew,
  onEdit,
  onDelete,
  onSave,
}: {
  library: LibrarySnapshot
  selectedId: number | null
  busy: boolean
  tags: string[]
  onTags: (tags: string[]) => void
  onSelect: (id: number | null) => void
  onOpenAlbum: (album: Album) => void
  onNew: () => void
  onEdit: (group: AlbumGroup, mode: 'rename' | 'albums') => void
  onDelete: (group: AlbumGroup) => void
  onSave: (id: number, details: AlbumGroupDetails) => Promise<void>
}) {
  const [error, setError] = useState<string | null>(null)
  const group = library.groups.find((item) => item.id === selectedId)
  const ids = new Set(group?.albumIds ?? [])
  const albums = library.albums.filter((album) => ids.has(album.id))
  const filtered = albums.filter((album) => albumMatchesTags(album, tags))
  const availableTags = uniqueTags(
    albums.flatMap((album) => [
      ...album.tags,
      ...album.tracks.flatMap((track) => track.tags),
    ]),
  ).sort((a, b) => a.localeCompare(b, 'ja'))
  async function removeAlbum(album: Album) {
    if (!group || busy) return
    setError(null)
    try {
      await onSave(group.id, {
        name: group.name,
        albumIds: group.albumIds.filter((id) => id !== album.id),
      })
    } catch (failure) {
      setError(errorMessage(failure))
    }
  }
  return (
    <section aria-label="アルバムグループ">
      {error && (
        <div className="notice" role="alert">
          {error}
        </div>
      )}
      {group ? (
        <>
          <button className="back-link" onClick={() => onSelect(null)}>
            <ArrowLeft size={16} />
            グループ一覧に戻る
          </button>
          <div className="page-heading group-heading">
            <div>
              <span className="eyebrow accent">ALBUM GROUP</span>
              <h1>{group.name}</h1>
              <p>
                {albums.length}枚のアルバム ·{' '}
                {albums.reduce(
                  (count, album) => count + album.tracks.length,
                  0,
                )}
                曲
              </p>
            </div>
            <div className="page-actions">
              <button
                className="button primary"
                disabled={busy}
                onClick={() => onEdit(group, 'albums')}
              >
                <FolderPlus size={16} />
                アルバムを追加・整理
              </button>
              <TrackMenu
                label="グループの操作"
                disabled={busy}
                items={[
                  {
                    label: '名前を変更',
                    ariaLabel: 'グループ名を変更',
                    icon: <Pencil size={16} />,
                    onSelect: () => onEdit(group, 'rename'),
                  },
                  {
                    label: 'グループを削除…',
                    ariaLabel: 'グループを削除',
                    icon: <Trash2 size={16} />,
                    danger: true,
                    onSelect: () => onDelete(group),
                  },
                ]}
              />
            </div>
          </div>
          <TagFilter tags={availableTags} selected={tags} onChange={onTags} />
          <div className="album-grid" aria-label="グループのアルバム一覧">
            {filtered.map((album) => (
              <div className="group-album-card" key={album.id}>
                <button
                  className="album-card"
                  aria-label={album.title}
                  onClick={() => onOpenAlbum(album)}
                >
                  <div className="album-art">
                    <Cover album={album} token={library.token} />
                    <span className="album-open">
                      <ArrowUpRight size={22} />
                    </span>
                  </div>
                  <strong title={album.title}>{album.title}</strong>
                  <span className="album-caption">
                    {album.tracks.length}曲 <span>·</span>
                    {album.artist || 'CDコレクション'}
                  </span>
                  <TagList tags={album.tags} />
                </button>
                <TrackMenu
                  label={`${album.title}のグループ操作`}
                  disabled={busy}
                  items={[
                    {
                      label: 'グループから外す',
                      ariaLabel: `${album.title}をグループから外す`,
                      icon: <X size={16} />,
                      onSelect: () => void removeAlbum(album),
                    },
                  ]}
                />
              </div>
            ))}
          </div>
          {!filtered.length && (
            <div className="empty-state">
              <Folder size={40} />
              <h2>
                {albums.length
                  ? '一致するアルバムがありません'
                  : 'アルバムをまとめましょう'}
              </h2>
              <p>
                {albums.length
                  ? 'タグの絞り込みを変更してください。'
                  : '「アルバムを追加・整理」から選択できます。'}
              </p>
            </div>
          )}
        </>
      ) : (
        <>
          <div className="page-heading">
            <div>
              <span className="eyebrow accent">YOUR ALBUM GROUPS</span>
              <h1>
                わたしのグループ<span className="heading-dot">.</span>
              </h1>
              <p>使う場面に合わせて、アルバムをひとまとめに。</p>
            </div>
            <button className="button primary" disabled={busy} onClick={onNew}>
              <Plus size={16} />
              グループを作成
            </button>
          </div>
          <div className="collection-toolbar">
            <div>
              <span className="collection-label">
                <Grid2X2 size={17} />
                すべてのグループ
              </span>
              <span className="collection-count">
                {library.groups.length}件
              </span>
            </div>
            <span className="sort-label">名前順</span>
          </div>
          <div className="album-grid" aria-label="グループ一覧">
            {library.groups.map((item) => (
              <button
                key={item.id}
                className="album-card"
                aria-label={item.name}
                onClick={() => onSelect(item.id)}
              >
                <div className="album-art">
                  <GroupArtwork group={item} library={library} />
                  <span className="album-open">
                    <ArrowUpRight size={22} />
                  </span>
                </div>
                <strong title={item.name}>{item.name}</strong>
                <span className="album-caption">
                  {item.albumIds.length}枚のアルバム
                </span>
              </button>
            ))}
          </div>
          {!library.groups.length && (
            <div className="empty-state">
              <Folder size={40} />
              <h2>アルバムをグループにまとめましょう</h2>
              <p>パーティ用・レッスン用など、用途に合わせて整理できます。</p>
            </div>
          )}
        </>
      )}
    </section>
  )
}
