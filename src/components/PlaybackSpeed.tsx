import { useId, useRef, useState } from 'react'
import { MIN_SPEED, normalizeSpeed, SPEED_STEP } from '../../shared/playback'
import '../styles/playback-speed.css'

export function PlaybackSpeed({
  speed,
  maxSpeed,
  disabled = false,
  onCommit,
}: {
  speed: number
  maxSpeed: number
  disabled?: boolean
  onCommit: (value: number) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const touch = useRef(false)
  const lastTap = useRef(-Infinity)
  const heading = useId()
  const hint = useId()
  const [draft, setDraft] = useState('')
  const digits = draft.normalize('NFKC').trim()
  const value = /^\d{1,3}$/.test(digits) ? Number(digits) : NaN
  const valid = value >= MIN_SPEED && value <= maxSpeed
  const next = Math.min(maxSpeed, normalizeSpeed(value))

  function open() {
    if (!dialog.current || dialog.current.open || !input.current) return
    lastTap.current = -Infinity
    // Focus during the activation gesture so iOS can open the numeric keyboard.
    input.current.value = String(speed)
    setDraft(String(speed))
    dialog.current.showModal()
    input.current.select()
  }

  return (
    <>
      <button
        type="button"
        className="playback-speed-value"
        disabled={disabled}
        title="ダブルクリックで速度を入力"
        aria-label={`再生速度 ${speed}%を変更`}
        aria-haspopup="dialog"
        onPointerDown={(event) => {
          touch.current = event.pointerType === 'touch'
          if (!touch.current) lastTap.current = -Infinity
        }}
        onClick={(event) => {
          // Keyboard activation has no click count. Touch browsers may emit
          // two ordinary clicks without ever dispatching a double click.
          if (event.detail === 0) open()
          else if (touch.current) {
            if (event.timeStamp - lastTap.current <= 350) open()
            else lastTap.current = event.timeStamp
          }
        }}
        onDoubleClick={() => {
          if (!touch.current) open()
        }}
      >
        <strong>{speed}%</strong>
      </button>
      {!disabled && (
        <dialog
          ref={dialog}
          className="playback-speed-dialog"
          aria-labelledby={heading}
          onKeyDown={(event) => {
            if (event.key === 'Escape') event.stopPropagation()
          }}
          onCancel={(event) => event.stopPropagation()}
        >
          <form
            onSubmit={(event) => {
              event.preventDefault()
              if (!valid) return
              dialog.current?.close()
              if (next !== speed) onCommit(next)
            }}
          >
            <h2 id={heading}>再生速度を入力</h2>
            <p id={hint}>
              {MIN_SPEED}〜{maxSpeed}%（{SPEED_STEP}%刻み）
            </p>
            <label>
              <input
                ref={input}
                aria-label="再生速度（%）"
                aria-describedby={hint}
                inputMode="numeric"
                enterKeyHint="done"
                autoComplete="off"
                onChange={(event) => setDraft(event.currentTarget.value)}
              />
              <span>%</span>
            </label>
            <div>
              <button type="button" onClick={() => dialog.current?.close()}>
                キャンセル
              </button>
              <button type="submit" disabled={!valid}>
                {valid ? `${next}%で確定` : '確定'}
              </button>
            </div>
          </form>
        </dialog>
      )}
    </>
  )
}
