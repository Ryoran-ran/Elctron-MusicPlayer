import { useEffect, useRef, useState, type FormEvent } from 'react'
import { LoaderCircle, RotateCcw, X } from 'lucide-react'
import type { Album } from '../../shared/types'
import { coverUrl } from '../../shared/types'
import {
  DEFAULT_COVER_ADJUSTMENT,
  moveCover,
  type CoverAdjustment,
} from '../../shared/cover'
import { coverImageStyle } from './Cover'
import { errorMessage } from '../utils/errors'

export function CoverEditor({
  album,
  token,
  onSave,
  onClose,
}: {
  album: Album
  token: string
  onSave: (adjustment: CoverAdjustment) => Promise<void>
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const drag = useRef<{ id: number; x: number; y: number } | null>(null)
  const [adjustment, setAdjustment] = useState<CoverAdjustment>(
    album.coverAdjustment,
  )
  const [imageSize, setImageSize] = useState({ width: 0, height: 0 })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving || !imageSize.width) return
    setSaving(true)
    setError(null)
    try {
      await onSave(adjustment)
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
      className="album-editor cover-editor"
      aria-labelledby="cover-editor-title"
      onCancel={(event) => {
        event.preventDefault()
        if (!saving) onClose()
      }}
    >
      <form onSubmit={(event) => void submit(event)}>
        <div className="editor-heading">
          <h2 id="cover-editor-title">画像の位置を調整</h2>
          <button
            type="button"
            className="icon-button"
            aria-label="画像の調整を閉じる"
            disabled={saving}
            onClick={onClose}
          >
            <X size={20} />
          </button>
        </div>
        <p className="editor-description">
          画像をドラッグして位置を調整できます。拡大すると上下左右に動かせる範囲が広がります。
        </p>
        {error && (
          <div className="notice" role="alert">
            {error}
          </div>
        )}
        <div className="cover-editor-body">
          <div
            className={`cover-adjust-preview ${saving ? 'saving' : ''}`}
            aria-label="ジャケットのプレビュー"
            onPointerDown={(event) => {
              if (
                saving ||
                !imageSize.width ||
                drag.current ||
                event.button !== 0
              )
                return
              event.preventDefault()
              event.currentTarget.setPointerCapture(event.pointerId)
              drag.current = {
                id: event.pointerId,
                x: event.clientX,
                y: event.clientY,
              }
            }}
            onPointerMove={(event) => {
              const previous = drag.current
              if (!previous || previous.id !== event.pointerId || saving) return
              const frame = event.currentTarget.getBoundingClientRect()
              const dx = event.clientX - previous.x
              const dy = event.clientY - previous.y
              drag.current = {
                id: event.pointerId,
                x: event.clientX,
                y: event.clientY,
              }
              setAdjustment((current) =>
                moveCover(
                  current,
                  dx,
                  dy,
                  frame.width,
                  frame.height,
                  imageSize.width,
                  imageSize.height,
                ),
              )
            }}
            onPointerUp={(event) => {
              if (drag.current?.id !== event.pointerId) return
              drag.current = null
              if (event.currentTarget.hasPointerCapture(event.pointerId))
                event.currentTarget.releasePointerCapture(event.pointerId)
            }}
            onPointerCancel={() => {
              drag.current = null
            }}
            onLostPointerCapture={() => {
              drag.current = null
            }}
          >
            <img
              src={coverUrl(token, album.id, album.coverPath!)}
              alt={`${album.title} の位置調整プレビュー`}
              draggable={false}
              style={coverImageStyle(adjustment)}
              onLoad={(event) =>
                setImageSize({
                  width: event.currentTarget.naturalWidth,
                  height: event.currentTarget.naturalHeight,
                })
              }
              onError={() => {
                setImageSize({ width: 0, height: 0 })
                setError('画像を読み込めません。画像を登録し直してください。')
              }}
            />
            <div className="cover-adjust-grid" aria-hidden="true" />
          </div>
          <fieldset
            disabled={saving || !imageSize.width}
            className="cover-adjust-controls"
          >
            <label htmlFor="cover-zoom">
              拡大率 <output>{Math.round(adjustment.zoom * 100)}%</output>
            </label>
            <input
              id="cover-zoom"
              type="range"
              min="100"
              max="300"
              step="5"
              value={Math.round(adjustment.zoom * 100)}
              onChange={(event) =>
                setAdjustment((value) => ({
                  ...value,
                  zoom: Number(event.target.value) / 100,
                }))
              }
            />
            <label htmlFor="cover-x">左右の位置</label>
            <input
              id="cover-x"
              type="range"
              min="0"
              max="100"
              step="0.1"
              value={adjustment.x}
              onChange={(event) =>
                setAdjustment((value) => ({
                  ...value,
                  x: Number(event.target.value),
                }))
              }
            />
            <label htmlFor="cover-y">上下の位置</label>
            <input
              id="cover-y"
              type="range"
              min="0"
              max="100"
              step="0.1"
              value={adjustment.y}
              onChange={(event) =>
                setAdjustment((value) => ({
                  ...value,
                  y: Number(event.target.value),
                }))
              }
            />
            <button
              type="button"
              className="button secondary cover-reset"
              onClick={() => setAdjustment({ ...DEFAULT_COVER_ADJUSTMENT })}
            >
              <RotateCcw size={14} /> 中央・100%に戻す
            </button>
          </fieldset>
        </div>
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
            disabled={saving || !imageSize.width}
          >
            {saving && <LoaderCircle size={16} className="spin" />}
            {saving ? '保存中…' : '保存する'}
          </button>
        </div>
      </form>
    </dialog>
  )
}
