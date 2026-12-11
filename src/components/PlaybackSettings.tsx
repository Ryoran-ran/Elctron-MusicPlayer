import { useEffect, useRef, useState } from 'react'
import { RotateCcw, X } from 'lucide-react'
import {
  MAX_PLAYBACK_DELAY,
  MAX_FADE_OUT_AFTER,
  FADE_OUT_SECONDS,
  type PlaybackSettings,
} from '../../shared/playback'

function TimingField({
  title,
  switchLabel,
  inputLabel,
  value,
  enabled,
  onValue,
  onEnabled,
  description,
}: {
  title: string
  switchLabel: string
  inputLabel: string
  value: string
  enabled: boolean
  onValue: (value: string) => void
  onEnabled: (value: boolean) => void
  description: string
}) {
  return (
    <section className="timing-field" aria-label={title}>
      <div className="timing-field-heading">
        <strong>{title}</strong>
        <label className="timing-switch">
          <input
            type="checkbox"
            role="switch"
            aria-label={switchLabel}
            checked={enabled}
            onChange={(event) => onEnabled(event.target.checked)}
          />
          <span aria-hidden="true">{enabled ? 'オン' : 'オフ'}</span>
        </label>
      </div>
      <div className="timing-duration">
        <label>
          <input
            aria-label={inputLabel}
            type="number"
            min="0"
            max={MAX_PLAYBACK_DELAY}
            step="1"
            required
            value={value}
            onChange={(event) => onValue(event.target.value)}
          />{' '}
          秒
        </label>
      </div>
      <small>{description}</small>
    </section>
  )
}

export function PlaybackSettingsDialog({
  startDelay,
  trackGap,
  startDelayEnabled,
  trackGapEnabled,
  selectOnly,
  fadeOutEnabled,
  fadeOutAfter,
  onSave,
  onClose,
}: PlaybackSettings & {
  onSave: (settings: PlaybackSettings) => void
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const [initial, setInitial] = useState(String(startDelay))
  const [gap, setGap] = useState(String(trackGap))
  const [initialEnabled, setInitialEnabled] = useState(startDelayEnabled)
  const [gapEnabled, setGapEnabled] = useState(trackGapEnabled)
  const [selectionMode, setSelectionMode] = useState(selectOnly)
  const [fadeEnabled, setFadeEnabled] = useState(fadeOutEnabled)
  const [fadeAfter, setFadeAfter] = useState(String(fadeOutAfter))
  useEffect(() => {
    const focus = document.activeElement
    const element = dialog.current
    element?.showModal()
    heading.current?.focus({ preventScroll: true })
    return () => {
      element?.close()
      if (focus instanceof HTMLElement && focus.isConnected)
        focus.focus({ preventScroll: true })
    }
  }, [])
  return (
    <dialog
      ref={dialog}
      className="album-editor timing-dialog"
      aria-labelledby="timing-title"
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault()
          onSave({
            startDelay: Number(initial),
            trackGap: Number(gap),
            startDelayEnabled: initialEnabled,
            trackGapEnabled: gapEnabled,
            selectOnly: selectionMode,
            fadeOutEnabled: fadeEnabled,
            fadeOutAfter: Number(fadeAfter),
          })
          onClose()
        }}
      >
        <div className="editor-heading">
          <h2 ref={heading} id="timing-title" tabIndex={-1}>
            再生設定
          </h2>
          <button
            type="button"
            className="icon-button"
            aria-label="再生設定を閉じる"
            onClick={onClose}
          >
            <X size={20} />
          </button>
        </div>
        <div className="playback-keyboard-help" aria-label="キーボード操作">
          <span>
            <kbd>Space</kbd> 再生・一時停止
          </span>
          <span>
            <kbd>Shift＋Space</kbd> 停止・先頭へ
          </span>
          <small>入力中は無効</small>
        </div>
        <div className="playback-settings-grid">
          <section
            className="timing-field selection-mode"
            aria-label="曲の選択"
          >
            <div className="timing-field-heading">
              <strong>曲名のクリックは選択だけ</strong>
              <label className="timing-switch">
                <input
                  type="checkbox"
                  role="switch"
                  aria-label="曲名のクリックは選択だけ"
                  checked={selectionMode}
                  onChange={(event) => setSelectionMode(event.target.checked)}
                />
                <span aria-hidden="true">
                  {selectionMode ? 'オン' : 'オフ'}
                </span>
              </label>
            </div>
            <small>曲名で選択し、▶で再生。再生中の曲は停止します。</small>
          </section>
          <section
            className="timing-field fade-setting"
            aria-label="指定時間でフェードアウト"
          >
            <div className="timing-field-heading">
              <strong>指定時間でフェードアウト</strong>
              <label className="timing-switch">
                <input
                  type="checkbox"
                  role="switch"
                  aria-label="指定時間でフェードアウト"
                  checked={fadeEnabled}
                  onChange={(event) => setFadeEnabled(event.target.checked)}
                />
                <span aria-hidden="true">{fadeEnabled ? 'オン' : 'オフ'}</span>
              </label>
            </div>
            <div className="timing-duration">
              <label>
                <input
                  aria-label="フェードアウトまでの再生時間（秒）"
                  type="number"
                  min="1"
                  max={MAX_FADE_OUT_AFTER}
                  step="1"
                  required
                  value={fadeAfter}
                  onChange={(event) => setFadeAfter(event.target.value)}
                />
                <span>秒再生後、約{FADE_OUT_SECONDS}秒でフェードアウト</span>
              </label>
            </div>
            <small>
              一時停止・開始待ちは除外。終了後は再生モードに従います。
            </small>
            <small>変更は次の再生から。オフは実行中も解除。</small>
          </section>
          <TimingField
            title="再生開始までの待ち時間"
            switchLabel="開始タイマー"
            inputLabel="再生開始までの待ち時間（秒）"
            value={initial}
            enabled={initialEnabled}
            onValue={setInitial}
            onEnabled={setInitialEnabled}
            description="再生ボタンを押してから開始するまで。"
          />
          <TimingField
            title="曲間の待ち時間"
            switchLabel="曲間タイマー"
            inputLabel="曲間の待ち時間（秒）"
            value={gap}
            enabled={gapEnabled}
            onValue={setGap}
            onEnabled={setGapEnabled}
            description="曲が終わってから、次の曲を始めるまで。"
          />
        </div>
        <p className="playback-settings-note">
          開始・曲間は0秒で即時再生。オフでも秒数は保持します。
        </p>
        <div className="playback-settings-footer">
          <button
            type="button"
            className="button secondary"
            onClick={() => {
              setInitial('0')
              setGap('0')
            }}
          >
            <RotateCcw size={15} /> 待ち時間を0秒に戻す
          </button>
          <div className="editor-actions">
            <button
              type="button"
              className="button secondary"
              onClick={onClose}
            >
              キャンセル
            </button>
            <button type="submit" className="button primary">
              保存する
            </button>
          </div>
        </div>
      </form>
    </dialog>
  )
}
