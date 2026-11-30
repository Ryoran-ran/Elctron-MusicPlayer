import { useEffect, useRef, useState } from 'react'
import { RotateCcw, X } from 'lucide-react'
import {
  MAX_PLAYBACK_DELAY,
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
  onSave,
  onClose,
}: PlaybackSettings & {
  onSave: (settings: PlaybackSettings) => void
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [initial, setInitial] = useState(String(startDelay))
  const [gap, setGap] = useState(String(trackGap))
  const [initialEnabled, setInitialEnabled] = useState(startDelayEnabled)
  const [gapEnabled, setGapEnabled] = useState(trackGapEnabled)
  const [selectionMode, setSelectionMode] = useState(selectOnly)
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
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
          })
          onClose()
        }}
      >
        <div className="editor-heading">
          <h2 id="timing-title">再生設定</h2>
          <button
            type="button"
            className="icon-button"
            aria-label="再生設定を閉じる"
            onClick={onClose}
          >
            <X size={20} />
          </button>
        </div>
        <p className="editor-description playback-keyboard-help">
          <kbd>Space</kbd>
          ：再生・一時停止。<kbd>Shift＋Space</kbd>
          ：停止して先頭に戻す。開始待ち中はどちらでも待機を中止します。文字入力・設定画面・メニューの操作中はショートカットを無効にします。
        </p>
        <section className="timing-field selection-mode" aria-label="曲の選択">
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
              <span aria-hidden="true">{selectionMode ? 'オン' : 'オフ'}</span>
            </label>
          </div>
          <small>
            オンにすると、曲名を押したときは現在の再生を止めて選択した曲を待機状態にします。各曲の▶か下部の再生ボタンで開始します。
          </small>
        </section>
        <p className="editor-description">
          秒数を残したまま、それぞれオン・オフできます。オフ、または0秒ならすぐに再生します。
        </p>
        <TimingField
          title="再生開始までの待ち時間"
          switchLabel="開始タイマー"
          inputLabel="再生開始までの待ち時間（秒）"
          value={initial}
          enabled={initialEnabled}
          onValue={setInitial}
          onEnabled={setInitialEnabled}
          description="曲・キュー・プレイリストの再生開始、停止後の再生、前後の曲への移動に適用します。"
        />
        <TimingField
          title="曲間の待ち時間"
          switchLabel="曲間タイマー"
          inputLabel="曲間の待ち時間（秒）"
          value={gap}
          enabled={gapEnabled}
          onValue={setGap}
          onEnabled={setGapEnabled}
          description="曲の終了後、次の曲や予約した曲、ループ再生の開始前に適用します。"
        />
        <p className="editor-description">
          0〜{MAX_PLAYBACK_DELAY}
          秒、1秒刻み。一時停止からの再開はすぐに再生します。変更は次の待機から反映し、設定は次回起動時も保持します。
        </p>
        <button
          type="button"
          className="button secondary"
          onClick={() => {
            setInitial('0')
            setGap('0')
          }}
        >
          <RotateCcw size={15} /> 両方を0秒に戻す
        </button>
        <div className="editor-actions">
          <button type="button" className="button secondary" onClick={onClose}>
            キャンセル
          </button>
          <button type="submit" className="button primary">
            保存する
          </button>
        </div>
      </form>
    </dialog>
  )
}
