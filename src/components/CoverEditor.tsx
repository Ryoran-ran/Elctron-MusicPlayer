import { useEffect, useRef, useState, type FormEvent } from 'react'
import { LoaderCircle, Minus, Plus, RotateCcw, X } from 'lucide-react'
import type { Album } from '../../shared/types'
import { coverUrl } from '../../shared/types'
import {
  DEFAULT_COVER_ADJUSTMENT,
  moveCover,
  type CoverAdjustment,
} from '../../shared/cover'
import { coverImageStyle } from './Cover'
import { errorMessage } from '../utils/errors'

function CoverNumberInput({
  id,
  label,
  value,
  min,
  max,
  onChange,
}: {
  id: string
  label: string
  value: number
  min: number
  max: number
  onChange: (value: number) => void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  return (
    <input
      id={id}
      className="cover-number"
      type="number"
      inputMode="decimal"
      aria-label={`${label}を数値で入力`}
      min={min}
      max={max}
      step="0.1"
      value={draft ?? value}
      onChange={(event) => {
        setDraft(event.target.value)
        const number = event.target.valueAsNumber
        if (Number.isFinite(number) && number >= min && number <= max)
          onChange(number)
      }}
      onBlur={(event) => {
        const number = event.target.valueAsNumber
        if (Number.isFinite(number)) onChange(number)
        setDraft(null)
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          event.currentTarget.blur()
        }
      }}
    />
  )
}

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
          数値入力・スライダー・左右のボタンで調整できます。画像はドラッグで移動し、丸矢印で各項目をリセットできます。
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
              if (document.activeElement instanceof HTMLInputElement)
                document.activeElement.blur()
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
              style={coverImageStyle(adjustment, imageSize)}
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
            {(
              [
                {
                  key: 'zoom',
                  label: '拡大率',
                  min: 100,
                  max: 300,
                  step: 0.1,
                  increment: 1,
                  factor: 100,
                  unit: '%',
                },
                {
                  key: 'x',
                  label: '左右の位置',
                  min: 0,
                  max: 100,
                  step: 0.1,
                  increment: 1,
                  factor: 1,
                  unit: '%',
                },
                {
                  key: 'y',
                  label: '上下の位置',
                  min: 0,
                  max: 100,
                  step: 0.1,
                  increment: 1,
                  factor: 1,
                  unit: '%',
                },
                {
                  key: 'rotation',
                  label: '傾き',
                  min: -180,
                  max: 180,
                  step: 0.1,
                  increment: 0.1,
                  factor: 1,
                  unit: '°',
                },
              ] as const
            ).map((control) => {
              const value =
                Math.round(adjustment[control.key] * control.factor * 10) / 10
              const update = (next: number) =>
                setAdjustment((current) => ({
                  ...current,
                  [control.key]:
                    Math.round(
                      Math.max(control.min, Math.min(control.max, next)) * 10,
                    ) /
                    10 /
                    control.factor,
                }))
              return (
                <div className="cover-adjust-control" key={control.key}>
                  <div className="cover-adjust-label">
                    <label htmlFor={`cover-${control.key}-number`}>
                      {control.label}
                    </label>
                    <span className="cover-number-value">
                      <CoverNumberInput
                        id={`cover-${control.key}-number`}
                        label={control.label}
                        value={value}
                        min={control.min}
                        max={control.max}
                        onChange={update}
                      />
                      <span aria-hidden="true">{control.unit}</span>
                    </span>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={`${control.label}をリセット`}
                      title={`${DEFAULT_COVER_ADJUSTMENT[control.key] * control.factor}${control.unit}に戻す`}
                      onClick={() =>
                        setAdjustment((current) => ({
                          ...current,
                          [control.key]: DEFAULT_COVER_ADJUSTMENT[control.key],
                        }))
                      }
                    >
                      <RotateCcw size={14} />
                    </button>
                  </div>
                  <div className="cover-adjust-slider">
                    <button
                      type="button"
                      className="cover-step"
                      aria-label={`${control.label}を減らす`}
                      title={`−${control.increment}${control.unit}`}
                      disabled={value <= control.min}
                      onClick={() => update(value - control.increment)}
                    >
                      <Minus size={16} />
                    </button>
                    <input
                      id={`cover-${control.key}`}
                      aria-label={control.label}
                      type="range"
                      min={control.min}
                      max={control.max}
                      step={control.step}
                      value={value}
                      onChange={(event) => update(Number(event.target.value))}
                    />
                    <button
                      type="button"
                      className="cover-step"
                      aria-label={`${control.label}を増やす`}
                      title={`＋${control.increment}${control.unit}`}
                      disabled={value >= control.max}
                      onClick={() => update(value + control.increment)}
                    >
                      <Plus size={16} />
                    </button>
                  </div>
                </div>
              )
            })}
            <button
              type="button"
              className="button secondary cover-reset"
              onClick={() => setAdjustment({ ...DEFAULT_COVER_ADJUSTMENT })}
            >
              <RotateCcw size={14} /> すべてリセット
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
