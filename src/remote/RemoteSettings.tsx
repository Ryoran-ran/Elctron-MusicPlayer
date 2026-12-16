import { useEffect, useRef, useState } from 'react'
import {
  X,
  Timer,
  Hourglass,
  MousePointer2,
  AudioLines,
  RotateCcw,
  ShieldCheck,
  Music2,
} from 'lucide-react'
import { remoteSettingsSchema, type RemoteSettings } from '../../shared/remote'
import { MAX_FADE_OUT_AFTER, MAX_PLAYBACK_DELAY } from '../../shared/playback'

export const MODE_LABELS = {
  single: '1曲で停止',
  continuous: '連続再生',
  'repeat-track': '1曲ループ',
  'repeat-album': 'アルバム・プレイリストループ',
} as const
export function RemoteSettingsDialog({
  local = false,
  settings,
  leadInEnabled,
  disabled,
  busy,
  onSave,
  onClose,
}: {
  local?: boolean
  settings: RemoteSettings
  leadInEnabled?: boolean
  disabled: boolean
  busy: boolean
  onSave: (
    settings: RemoteSettings,
    leadInEnabled?: boolean,
  ) => Promise<boolean>
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const original = useRef({ settings, leadInEnabled })
  const [draft, setDraft] = useState(settings)
  const [leadIn, setLeadIn] = useState(leadInEnabled)
  const [initial, setInitial] = useState(String(settings.startDelay))
  const [gap, setGap] = useState(String(settings.trackGap))
  const [fadeAfter, setFadeAfter] = useState(String(settings.fadeOutAfter))
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    heading.current?.focus({ preventScroll: true })
    return () => element?.close()
  }, [])
  const toggle = (
    key:
      | 'startDelayEnabled'
      | 'trackGapEnabled'
      | 'selectOnly'
      | 'fadeOutEnabled'
      | 'preservePitch',
  ) => setDraft((value) => ({ ...value, [key]: !value[key] }))
  return (
    <dialog
      ref={dialog}
      className="remote-settings"
      aria-labelledby="remote-settings-title"
      onCancel={(event) => {
        event.preventDefault()
        if (busy) return
        if (disabled) onClose()
        else event.currentTarget.querySelector('form')?.requestSubmit()
      }}
    >
      <form
        onSubmit={async (event) => {
          event.preventDefault()
          if (disabled || busy) return
          const parsed = remoteSettingsSchema.safeParse({
            ...draft,
            startDelay: Number(initial),
            trackGap: Number(gap),
            fadeOutAfter: Number(fadeAfter),
          })
          if (!parsed.success) {
            setError('秒数は範囲内の整数で入力してください。')
            return
          }
          if (
            leadIn === original.current.leadInEnabled &&
            Object.entries(parsed.data).every(
              ([key, value]) =>
                value ===
                original.current.settings[key as keyof RemoteSettings],
            )
          ) {
            onClose()
            return
          }
          setError(null)
          if (await onSave(parsed.data, leadIn)) onClose()
          else
            setError(
              local
                ? '設定を端末に保存できませんでした。もう一度お試しください。'
                : '保存できませんでした。接続と操作権を確認して、もう一度お試しください。',
            )
        }}
      >
        <header>
          <div>
            <span>PLAYBACK</span>
            <h2 ref={heading} id="remote-settings-title" tabIndex={-1}>
              再生設定
            </h2>
          </div>
          <button
            type={disabled ? 'button' : 'submit'}
            className="remote-icon"
            disabled={busy}
            aria-label="再生設定を閉じる"
            onClick={disabled ? onClose : undefined}
          >
            <X size={21} />
          </button>
        </header>
        <div className="remote-settings-body">
          {error && (
            <p className="remote-error" role="alert">
              {error}
            </p>
          )}
          <label className="remote-mode-field">
            再生モード
            <select
              aria-label="再生モード"
              disabled={disabled || busy}
              value={draft.mode}
              onChange={(event) =>
                setDraft({
                  ...draft,
                  mode: event.target.value as RemoteSettings['mode'],
                })
              }
            >
              {Object.entries(MODE_LABELS).map(([value, label]) => (
                <option value={value} key={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <div className="remote-settings-grid">
            <section>
              <label className="remote-setting-heading">
                <span>
                  <MousePointer2 size={19} />
                  曲名は選択だけ
                </span>
                <input
                  type="checkbox"
                  role="switch"
                  aria-label="曲名のクリックは選択だけ"
                  checked={draft.selectOnly}
                  disabled={disabled || busy}
                  onChange={() => toggle('selectOnly')}
                />
              </label>
              <p>
                曲名で選択し、▶で再生します。選択時に再生中の曲は止まります。
              </p>
            </section>
            <section>
              <label className="remote-setting-heading">
                <span>
                  <Timer size={19} />
                  開始タイマー
                </span>
                <input
                  type="checkbox"
                  role="switch"
                  aria-label="開始タイマー"
                  checked={draft.startDelayEnabled}
                  disabled={disabled || busy}
                  onChange={() => toggle('startDelayEnabled')}
                />
              </label>
              <label className="remote-setting-seconds">
                <input
                  type="number"
                  inputMode="numeric"
                  aria-label="再生開始までの待ち時間（秒）"
                  min={0}
                  max={MAX_PLAYBACK_DELAY}
                  step={1}
                  required
                  value={initial}
                  disabled={disabled || busy}
                  onChange={(event) => setInitial(event.target.value)}
                />
                <span>秒</span>
              </label>
              <p>再生ボタンを押してから開始するまで。</p>
            </section>
            <section>
              <label className="remote-setting-heading">
                <span>
                  <Hourglass size={19} />
                  曲間タイマー
                </span>
                <input
                  type="checkbox"
                  role="switch"
                  aria-label="曲間タイマー"
                  checked={draft.trackGapEnabled}
                  disabled={disabled || busy}
                  onChange={() => toggle('trackGapEnabled')}
                />
              </label>
              <label className="remote-setting-seconds">
                <input
                  type="number"
                  inputMode="numeric"
                  aria-label="曲間の待ち時間（秒）"
                  min={0}
                  max={MAX_PLAYBACK_DELAY}
                  step={1}
                  required
                  value={gap}
                  disabled={disabled || busy}
                  onChange={(event) => setGap(event.target.value)}
                />
                <span>秒</span>
              </label>
              <p>曲の終了から、次の曲を始めるまで。</p>
            </section>
            <section>
              <label className="remote-setting-heading">
                <span>
                  <AudioLines size={19} />
                  フェードアウト
                </span>
                <input
                  type="checkbox"
                  role="switch"
                  aria-label="指定時間でフェードアウト"
                  checked={draft.fadeOutEnabled}
                  disabled={disabled || busy}
                  onChange={() => toggle('fadeOutEnabled')}
                />
              </label>
              <label className="remote-setting-seconds">
                <input
                  type="number"
                  inputMode="numeric"
                  aria-label="フェードアウトまでの再生時間（秒）"
                  min={1}
                  max={MAX_FADE_OUT_AFTER}
                  step={1}
                  required
                  value={fadeAfter}
                  disabled={disabled || busy}
                  onChange={(event) => setFadeAfter(event.target.value)}
                />
                <span>秒再生後、約3秒でフェードアウト</span>
              </label>
              <p>
                終了後は再生モードに従います。一時停止・開始待ちは除外。変更は次の再生から、オフはすぐ解除します。
              </p>
            </section>
            {draft.preservePitch !== undefined && (
              <section>
                <label className="remote-setting-heading">
                  <span>
                    <Music2 size={19} />
                    音程をキープ
                  </span>
                  <input
                    type="checkbox"
                    role="switch"
                    checked={draft.preservePitch}
                    disabled={disabled || busy}
                    onChange={() => toggle('preservePitch')}
                  />
                </label>
                <p>オフにすると、再生速度に合わせて音程も変わります。</p>
              </section>
            )}
            {leadIn !== undefined && (
              <section>
                <label className="remote-setting-heading">
                  <span>
                    <ShieldCheck size={19} />
                    曲の頭切れを防ぐ
                  </span>
                  <input
                    type="checkbox"
                    role="switch"
                    checked={leadIn}
                    disabled={disabled || busy}
                    onChange={(event) => setLeadIn(event.target.checked)}
                  />
                </label>
                <p>
                  オフにすると、iPhoneなどで曲の頭切れを防ぐための変換を省きます。次に曲を読み込むときに反映します。
                </p>
              </section>
            )}
          </div>
          <p className="remote-settings-note">
            {local ? 'この端末だけの設定です。' : 'PCと共通の設定です。'}
            閉じると変更が保存されます。
            タイマーはオフでも秒数を保持し、変更は次の開始から反映します。
          </p>
        </div>
        <footer>
          <button
            type="button"
            className="remote-settings-reset"
            disabled={disabled || busy}
            onClick={() => {
              setInitial('0')
              setGap('0')
            }}
          >
            <RotateCcw size={16} />
            <span>待ち時間をリセット</span>
          </button>
          <button
            type={disabled ? 'button' : 'submit'}
            className="remote-primary"
            disabled={busy}
            onClick={disabled ? onClose : undefined}
          >
            {busy ? '保存中…' : '閉じる'}
          </button>
        </footer>
      </form>
    </dialog>
  )
}
