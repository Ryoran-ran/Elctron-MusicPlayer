import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react'
import { LoaderCircle, RotateCcw, Trash2, X } from 'lucide-react'
import type { Album, Track, TrackDetails } from '../../shared/types'
import { trackDetailsSchema } from '../../shared/validation'
import { errorMessage } from '../utils/errors'
import { createTagDraft, TagInput, tagDraftValues } from './Tags'
import { EditorSaveFooter } from './EditorSaveFooter'
import '../styles/track-deletion.css'

export function TrackDialog({
  title,
  busy,
  onClose,
  children,
  fixedFooter = false,
  focusHeading = false,
}: {
  title: string
  busy: boolean
  onClose: () => void
  children: ReactNode
  fixedFooter?: boolean
  focusHeading?: boolean
}) {
  const reference = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const titleId = useId()
  useEffect(() => {
    const dialog = reference.current
    dialog?.showModal()
    if (focusHeading) heading.current?.focus({ preventScroll: true })
    return () => dialog?.close()
  }, [focusHeading])
  return (
    <dialog
      ref={reference}
      className={`album-editor track-dialog${fixedFooter ? ' editor-with-footer' : ''}`}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault()
        if (!busy) onClose()
      }}
    >
      <div className="editor-heading">
        <h2 id={titleId} ref={heading} tabIndex={focusHeading ? -1 : undefined}>
          {title}
        </h2>
        <button
          type="button"
          className="icon-button"
          aria-label="ダイアログを閉じる"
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

export function TrackEditor({
  track,
  onSave,
  onClose,
  tagSuggestions,
  showOtherTagSuggestions,
  showSelectedOtherTags,
}: {
  track: Pick<
    Track,
    'title' | 'artist' | 'trackNumber' | 'bpm' | 'memo' | 'tags'
  >
  onSave: (details: TrackDetails) => Promise<void>
  onClose: () => void
  tagSuggestions: string[]
  showOtherTagSuggestions: boolean
  showSelectedOtherTags?: boolean
}) {
  const id = useId()
  const [title, setTitle] = useState(track.title)
  const [artist, setArtist] = useState(track.artist)
  const [number, setNumber] = useState(String(track.trackNumber))
  const [bpm, setBpm] = useState(track.bpm?.toString() ?? '')
  const [memo, setMemo] = useState(track.memo)
  const [tags, setTags] = useState(() => createTagDraft(track.tags))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving) return
    const result = trackDetailsSchema.safeParse({
      title,
      artist,
      trackNumber: Number(number),
      bpm: bpm === '' ? null : Number(bpm),
      memo,
      tags: tagDraftValues(tags),
    })
    if (!result.success) {
      setError(result.error.issues[0].message)
      return
    }
    setSaving(true)
    setError(null)
    try {
      await onSave(result.data)
      onClose()
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setSaving(false)
    }
  }
  return (
    <TrackDialog
      title="曲の情報を編集"
      busy={saving}
      onClose={onClose}
      fixedFooter
    >
      <form onSubmit={(event) => void submit(event)}>
        <div className="editor-form-fields">
          <fieldset className="track-editor-fields" disabled={saving}>
            <div className="track-editor-info">
              <div className="track-editor-field track-editor-title">
                <label htmlFor={`${id}-title`}>
                  曲名 <span className="field-required">必須</span>
                </label>
                <input
                  id={`${id}-title`}
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  required
                  maxLength={200}
                  autoComplete="off"
                />
              </div>
              <div className="track-editor-field">
                <label htmlFor={`${id}-artist`}>アーティスト名</label>
                <input
                  id={`${id}-artist`}
                  value={artist}
                  onChange={(event) => setArtist(event.target.value)}
                  maxLength={200}
                  autoComplete="off"
                />
              </div>
              <div className="track-editor-field">
                <label htmlFor={`${id}-number`}>曲順</label>
                <input
                  id={`${id}-number`}
                  type="number"
                  min="0"
                  max="9999"
                  step="1"
                  value={number}
                  onChange={(event) => setNumber(event.target.value)}
                  required
                />
              </div>
              <div className="track-editor-field">
                <label htmlFor={`${id}-bpm`}>BPM</label>
                <input
                  id={`${id}-bpm`}
                  type="number"
                  inputMode="decimal"
                  step="any"
                  value={bpm}
                  onChange={(event) => setBpm(event.target.value)}
                />
              </div>
            </div>
            <TagInput
              value={tags}
              onChange={setTags}
              suggestions={tagSuggestions}
              showOtherSuggestions={showOtherTagSuggestions}
              showSelectedOtherTags={showSelectedOtherTags}
            />
            <div className="track-editor-field">
              <label htmlFor={`${id}-memo`}>メモ</label>
              <textarea
                id={`${id}-memo`}
                value={memo}
                onChange={(event) => setMemo(event.target.value)}
                rows={2}
                maxLength={5000}
              />
            </div>
          </fieldset>
        </div>
        <EditorSaveFooter
          error={error}
          saving={saving}
          saveDisabled={!title.trim() || !number.trim()}
          onCancel={onClose}
        />
      </form>
    </TrackDialog>
  )
}

type TrackPurgeBatch = { albumTitle: string; trackIds: number[] }

export function TrackDeletion({
  track,
  batch,
  playing = false,
  permanent = !!batch,
  onDelete,
  onClose,
}: (
  | { track: Pick<Track, 'title'>; batch?: never }
  | {
      track?: never
      batch: TrackPurgeBatch
    }
) & {
  playing?: boolean
  permanent?: boolean
  onDelete: () => Promise<void>
  onClose: () => void
}) {
  return (
    <DeleteConfirmation
      title={
        batch
          ? '削除した曲をすべて完全に削除しますか？'
          : permanent
            ? '曲を完全に削除しますか？'
            : '曲を削除しますか？'
      }
      subject={
        batch
          ? `「${batch.albumTitle}」の削除済み ${batch.trackIds.length}曲`
          : track.title
      }
      description={
        permanent
          ? 'アプリ内の音源と曲情報を消去し、登録先のプレイリストからも外します。「削除した曲」からの復元はできなくなります。取り込み元の音源は残ります。'
          : 'このアルバムの曲一覧から取り除きます。「削除した曲」から元に戻せます。取り込み元の音源は変更しません。'
      }
      playingNote={
        playing ? 'この曲を削除すると、現在の再生を停止します。' : undefined
      }
      permanent={permanent}
      onDelete={onDelete}
      onClose={onClose}
    />
  )
}

export function AlbumDeletion({
  album,
  playing,
  onDelete,
  onClose,
}: {
  album: Pick<Album, 'title' | 'tracks' | 'deletedTracks'>
  playing: boolean
  onDelete: () => Promise<void>
  onClose: () => void
}) {
  const deleted = album.deletedTracks.length
  const count = album.tracks.length + deleted
  return (
    <DeleteConfirmation
      title="アルバムを完全に削除しますか？"
      subject={`「${album.title}」 ${count}曲${deleted ? `（削除済み${deleted}曲を含む）` : ''}`}
      description="アルバム情報とアプリに保存した音源・ジャケットを消去し、プレイリストやグループからも外します。取り込み元のファイルは残ります。復元には削除前のバックアップが必要です。"
      playingNote={playing ? 'このアルバムの再生を停止します。' : undefined}
      permanent
      onDelete={onDelete}
      onClose={onClose}
    />
  )
}

function DeleteConfirmation({
  title,
  subject,
  description,
  playingNote,
  permanent,
  onDelete,
  onClose,
}: {
  title: string
  subject: string
  description: string
  playingNote?: string
  permanent: boolean
  onDelete: () => Promise<void>
  onClose: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await onDelete()
      onClose()
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setBusy(false)
    }
  }
  return (
    <TrackDialog title={title} busy={busy} onClose={onClose}>
      <p className="delete-track-title">{subject}</p>
      <p className="editor-description">{description}</p>
      {playingNote && <p className="deletion-playing-note">{playingNote}</p>}
      {error && (
        <div className="notice" role="alert">
          {error}
        </div>
      )}
      <form onSubmit={(event) => void submit(event)}>
        <div className="editor-actions">
          <button
            type="button"
            className="button secondary"
            disabled={busy}
            onClick={onClose}
          >
            キャンセル
          </button>
          <button type="submit" className="button danger" disabled={busy}>
            {busy ? '削除中…' : permanent ? '完全に削除する' : '削除する'}
          </button>
        </div>
      </form>
    </TrackDialog>
  )
}

type DeletedTrack = Pick<Track, 'id' | 'title' | 'trackNumber' | 'artist'>

export function DeletedTracks({
  album,
  onRestore,
  onPurge,
  onPurgeAll,
  onClose,
}: {
  album: { title: string; deletedTracks: DeletedTrack[] }
  onRestore: (id: number) => Promise<void>
  onPurge: (id: number) => Promise<void>
  onPurgeAll: (ids: number[]) => Promise<void>
  onClose: () => void
}) {
  const [restoring, setRestoring] = useState<number | null>(null)
  const [purging, setPurging] = useState<
    { track: DeletedTrack } | { batch: TrackPurgeBatch } | null
  >(null)
  const [error, setError] = useState<string | null>(null)
  async function restore(id: number) {
    if (restoring !== null) return
    setRestoring(id)
    setError(null)
    try {
      await onRestore(id)
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setRestoring(null)
    }
  }
  const busy = restoring !== null || purging !== null
  return (
    <>
      <TrackDialog title="削除した曲" busy={busy} onClose={onClose}>
        <p className="editor-description">
          復元できるように音源と曲情報を保管しています。不要な音源の容量を空けるには「完全に削除」を使います。
        </p>
        {album.deletedTracks.length > 0 && (
          <div className="deleted-tracks-toolbar">
            <span>{album.deletedTracks.length}曲</span>
            <button
              type="button"
              className="button secondary"
              disabled={busy}
              onClick={() => {
                setError(null)
                setPurging({
                  batch: {
                    albumTitle: album.title,
                    trackIds: album.deletedTracks.map(({ id }) => id),
                  },
                })
              }}
            >
              <Trash2 size={15} aria-hidden="true" /> すべて完全に削除…
            </button>
          </div>
        )}
        {error && (
          <div className="notice" role="alert">
            {error}
          </div>
        )}
        {album.deletedTracks.length ? (
          <ul className="deleted-tracks">
            {album.deletedTracks.map((track) => (
              <li key={track.id}>
                <div>
                  <strong>{track.title}</strong>
                  <span>
                    トラック {track.trackNumber}
                    {track.artist ? ` · ${track.artist}` : ''}
                  </span>
                </div>
                <div className="deleted-track-actions">
                  <button
                    className="button secondary"
                    aria-label={`${track.title}を復元`}
                    disabled={busy}
                    onClick={() => void restore(track.id)}
                  >
                    {restoring === track.id ? (
                      <LoaderCircle size={15} className="spin" />
                    ) : (
                      <RotateCcw size={15} />
                    )}{' '}
                    復元
                  </button>
                  <button
                    type="button"
                    className="button secondary"
                    aria-label={`${track.title}を完全に削除`}
                    disabled={busy}
                    onClick={() => {
                      setError(null)
                      setPurging({ track })
                    }}
                  >
                    完全に削除…
                  </button>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="empty-deleted-tracks">削除した曲はありません。</p>
        )}
        <div className="editor-actions">
          <button
            type="button"
            className="button secondary"
            disabled={busy}
            onClick={onClose}
          >
            閉じる
          </button>
        </div>
      </TrackDialog>
      {purging && (
        <TrackDeletion
          {...purging}
          permanent
          onDelete={async () => {
            if ('track' in purging) return onPurge(purging.track.id)
            try {
              await onPurgeAll(purging.batch.trackIds)
            } catch (failure) {
              setError(errorMessage(failure))
            }
          }}
          onClose={() => setPurging(null)}
        />
      )}
    </>
  )
}
