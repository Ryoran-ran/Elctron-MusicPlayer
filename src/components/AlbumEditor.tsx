import { useEffect, useRef, useState, type FormEvent } from 'react'
import { X } from 'lucide-react'
import type { Album, AlbumDetails } from '../../shared/types'
import { albumDetailsSchema } from '../../shared/validation'
import { errorMessage } from '../utils/errors'
import { createTagDraft, TagInput, tagDraftValues } from './Tags'
import { EditorSaveFooter } from './EditorSaveFooter'

interface AlbumEditorProps {
  album: Pick<Album, 'title' | 'artist' | 'memo' | 'tags'>
  onSave: (details: AlbumDetails) => Promise<void>
  onClose: () => void
  tagSuggestions: string[]
  showOtherTagSuggestions: boolean
  showSelectedOtherTags?: boolean
  compact?: boolean
}

export function AlbumEditor({
  album,
  onSave,
  onClose,
  tagSuggestions,
  showOtherTagSuggestions,
  showSelectedOtherTags,
  compact = false,
}: AlbumEditorProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const titleInput = useRef<HTMLInputElement>(null)
  const [title, setTitle] = useState(album.title)
  const [artist, setArtist] = useState(album.artist)
  const [memo, setMemo] = useState(album.memo)
  const [tags, setTags] = useState(() => createTagDraft(album.tags))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    if (compact) heading.current?.focus({ preventScroll: true })
    else titleInput.current?.select()
    return () => element?.close()
  }, [compact])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving) return
    const result = albumDetailsSchema.safeParse({
      title,
      artist,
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

  const memoField = (
    <div className="album-metadata-field">
      <label htmlFor="album-memo">メモ</label>
      <textarea
        id="album-memo"
        name="memo"
        rows={compact ? 2 : 5}
        value={memo}
        onChange={(event) => setMemo(event.target.value)}
        maxLength={5000}
        placeholder="レッスンの用途や、CDについてのメモなど"
      />
    </div>
  )

  return (
    <dialog
      ref={dialog}
      className={`album-editor editor-with-footer${compact ? ' album-editor-compact' : ''}`}
      aria-labelledby="album-editor-title"
      onCancel={(event) => {
        event.preventDefault()
        if (!saving) onClose()
      }}
    >
      <header className="editor-heading">
        <h2
          id="album-editor-title"
          ref={heading}
          tabIndex={compact ? -1 : undefined}
        >
          アルバム情報を編集
        </h2>
        <button
          type="button"
          className="icon-button"
          aria-label="編集を閉じる"
          disabled={saving}
          onClick={onClose}
        >
          <X size={20} />
        </button>
      </header>
      <form onSubmit={(event) => void submit(event)}>
        <div className="editor-form-fields">
          {!compact && (
            <p className="editor-description">
              CD棚に表示する情報を変更できます。
            </p>
          )}
          <fieldset className="album-metadata-fields" disabled={saving}>
            <div className="album-metadata-field">
              <label htmlFor="album-title">
                アルバム名 <span className="field-required">必須</span>
              </label>
              <input
                ref={titleInput}
                id="album-title"
                name="title"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                maxLength={200}
                required
                autoComplete="off"
              />
            </div>
            <div className="album-metadata-field">
              <label htmlFor="album-artist">アーティスト名</label>
              <input
                id="album-artist"
                name="artist"
                value={artist}
                onChange={(event) => setArtist(event.target.value)}
                maxLength={200}
                autoComplete="off"
              />
            </div>
            {compact && memoField}
            <TagInput
              value={tags}
              onChange={setTags}
              suggestions={tagSuggestions}
              showOtherSuggestions={showOtherTagSuggestions}
              showSelectedOtherTags={showSelectedOtherTags}
              collapsible={compact}
            />
            {!compact && memoField}
          </fieldset>
        </div>
        <EditorSaveFooter
          error={error}
          saving={saving}
          saveDisabled={!title.trim()}
          onCancel={onClose}
        />
      </form>
    </dialog>
  )
}
