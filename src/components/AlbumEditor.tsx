import { useEffect, useRef, useState, type FormEvent } from 'react'
import { LoaderCircle, X } from 'lucide-react'
import type { Album, AlbumDetails } from '../../shared/types'
import { albumDetailsSchema } from '../../shared/validation'
import { errorMessage } from '../utils/errors'
import { TagInput } from './Tags'
import { splitTags } from '../../shared/tags'

interface AlbumEditorProps {
  album: Pick<Album, 'title' | 'artist' | 'memo' | 'tags'>
  onSave: (details: AlbumDetails) => Promise<void>
  onClose: () => void
  tagSuggestions: string[]
}

export function AlbumEditor({
  album,
  onSave,
  onClose,
  tagSuggestions,
}: AlbumEditorProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const titleInput = useRef<HTMLInputElement>(null)
  const [title, setTitle] = useState(album.title)
  const [artist, setArtist] = useState(album.artist)
  const [memo, setMemo] = useState(album.memo)
  const [tags, setTags] = useState(album.tags.join(', '))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    titleInput.current?.select()
    return () => element?.close()
  }, [])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving) return
    const result = albumDetailsSchema.safeParse({
      title,
      artist,
      memo,
      tags: splitTags(tags),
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
    <dialog
      ref={dialog}
      className="album-editor"
      aria-labelledby="album-editor-title"
      onCancel={(event) => {
        event.preventDefault()
        if (!saving) onClose()
      }}
    >
      <form onSubmit={(event) => void submit(event)}>
        <div className="editor-heading">
          <h2 id="album-editor-title">アルバム情報を編集</h2>
          <button
            type="button"
            className="icon-button"
            aria-label="編集を閉じる"
            disabled={saving}
            onClick={onClose}
          >
            <X size={20} />
          </button>
        </div>
        <p className="editor-description">CD棚に表示する情報を変更できます。</p>
        {error && (
          <div className="notice" role="alert">
            {error}
          </div>
        )}
        <fieldset disabled={saving}>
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
          <label htmlFor="album-artist">アーティスト名</label>
          <input
            id="album-artist"
            name="artist"
            value={artist}
            onChange={(event) => setArtist(event.target.value)}
            maxLength={200}
            autoComplete="off"
          />
          <TagInput
            value={tags}
            onChange={setTags}
            suggestions={tagSuggestions}
          />
          <label htmlFor="album-memo">メモ</label>
          <textarea
            id="album-memo"
            name="memo"
            rows={5}
            value={memo}
            onChange={(event) => setMemo(event.target.value)}
            maxLength={5000}
            placeholder="レッスンの用途や、CDについてのメモなど"
          />
        </fieldset>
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
            disabled={saving || !title.trim()}
          >
            {saving && <LoaderCircle size={16} className="spin" />}
            {saving ? '保存中…' : '保存する'}
          </button>
        </div>
      </form>
    </dialog>
  )
}
