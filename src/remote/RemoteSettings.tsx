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
import type { LocalEngine } from './client'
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
  engine,
  canSwitchEngine,
  disabled,
  busy,
  onSave,
  onClose,
}: {
  local?: boolean
  settings: RemoteSettings
  leadInEnabled?: boolean
  engine?: LocalEngine
  canSwitchEngine?: boolean
  disabled: boolean
  busy: boolean
  onSave: (
    settings: RemoteSettings,
    localOptions?: {
      leadIn: boolean
      engine: LocalEngine
      signal: AbortSignal
    },
  ) => Promise<boolean>
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const original = useRef({ settings, leadInEnabled, engine })
  const saving = useRef<AbortController | null>(null)
  const [method, setMethod] = useState(engine)
  const [confirm, setConfirm] = useState<RemoteSettings | null>(null)
  const confirmation = useRef<HTMLDialogElement>(null)
  const direct = method === 'direct'
  const changed = method !== original.current.engine
  const cancelChange = () => {
    if (busy) return
    setMethod(original.current.engine)
    setConfirm(null)
  }
  useEffect(() => {
    const modal = confirmation.current
    if (confirm) modal?.showModal()
    return () => modal?.close()
  }, [confirm])
  const [draft, setDraft] = useState(settings)
  const [leadIn, setLeadIn] = useState(leadInEnabled)
  const [initial, setInitial] = useState(String(settings.startDelay))
  const [gap, setGap] = useState(String(settings.trackGap))
  const [fadeAfter, setFadeAfter] = useState(String(settings.fadeOutAfter))
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (error)
      dialog.current
        ?.querySelector('[role="alert"]')
        ?.scrollIntoView({ block: 'nearest' })
  }, [error])
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    heading.current?.focus({ preventScroll: true })
    return () => {
      saving.current?.abort()
      element?.close()
    }
  }, [])
  async function save(value: RemoteSettings) {
    if (saving.current || busy || disabled) return
    if (changed && (!canSwitchEngine || engine !== original.current.engine)) {
      cancelChange()
      setError('停止してから変更してください。')
      return
    }
    const controller = new AbortController()
    saving.current = controller
    setConfirm(null)
    try {
      const options =
        local && method && leadIn !== undefined
          ? { engine: method, leadIn, signal: controller.signal }
          : undefined
      if (local && !options) return
      const ok = await onSave(value, options)
      if (controller.signal.aborted) return
      if (ok) onClose()
      else
        setError(
          local
            ? '設定を端末に保存できませんでした。もう一度お試しください。音源を読み込めない場合は曲を選び直してください。'
            : '保存できませんでした。接続と操作権を確認して、もう一度お試しください。',
        )
    } finally {
      saving.current = null
    }
  }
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
          if (disabled || busy || confirm) return
          const seconds = Number(fadeAfter)
          const validFade =
            Number.isInteger(seconds) &&
            seconds >= 1 &&
            seconds <= MAX_FADE_OUT_AFTER
          const parsed = remoteSettingsSchema.safeParse({
            ...draft,
            startDelay: Number(initial),
            trackGap: Number(gap),
            fadeOutAfter: direct && !validFade ? draft.fadeOutAfter : seconds,
          })
          if (!parsed.success) {
            setError('秒数は範囲内の整数で入力してください。')
            return
          }
          if (
            !changed &&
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
          if (changed && canSwitchEngine) setConfirm(parsed.data)
          else await save(parsed.data)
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
          {local && method && (
            <fieldset
              className="remote-engine"
              disabled={disabled || busy || !canSwitchEngine}
            >
              <legend>再生方式</legend>
              <div>
                <label>
                  <input
                    type="radio"
                    name="engine"
                    checked={!direct}
                    onChange={() => setMethod('webAudio')}
                  />
                  <span>
                    <strong>標準（Web Audio）</strong>
                    <small>
                      アプリ内の音量調整とフェードアウトが使えます。
                    </small>
                  </span>
                </label>
                <label>
                  <input
                    type="radio"
                    name="engine"
                    checked={direct}
                    onChange={() => setMethod('direct')}
                  />
                  <span>
                    <strong>直接再生（試験版）</strong>
                    <small>
                      再生時間が進んでも音が出ないときにお試しください。音量は端末のボタンで調整します。フェードアウトと曲の頭切れ防止は使えません。
                    </small>
                  </span>
                </label>
              </div>
              {!canSwitchEngine && !busy && (
                <p>停止してから変更してください。</p>
              )}
            </fieldset>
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
                  フェードアウト{direct && '（標準のみ）'}
                </span>
                <input
                  type="checkbox"
                  role="switch"
                  aria-label="指定時間でフェードアウト"
                  checked={!direct && draft.fadeOutEnabled}
                  disabled={disabled || busy || direct}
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
                  disabled={disabled || busy || direct}
                  onChange={(event) => setFadeAfter(event.target.value)}
                />
                <span>秒再生後、約3秒でフェードアウト</span>
              </label>
              <p>
                {direct
                  ? '指定時間を過ぎても曲は止まりません。'
                  : '終了後は再生モードに従います。一時停止・開始待ちは除外。変更は次の再生から、オフはすぐ解除します。'}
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
                    曲の頭切れを防ぐ{direct && '（標準のみ）'}
                  </span>
                  <input
                    type="checkbox"
                    role="switch"
                    checked={!direct && leadIn}
                    disabled={disabled || busy || direct}
                    onChange={(event) => setLeadIn(event.target.checked)}
                  />
                </label>
                <p>
                  {direct
                    ? '標準に戻すと以前の設定を使います。'
                    : 'オフにすると、iPhoneなどで曲の頭切れを防ぐための変換を省きます。次に曲を読み込むときに反映します。'}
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
      {confirm && (
        <dialog
          ref={confirmation}
          className="remote-takeover"
          aria-labelledby="engine-confirm-title"
          onCancel={(event) => {
            event.preventDefault()
            event.stopPropagation()
            cancelChange()
          }}
        >
          <h2 id="engine-confirm-title">
            {direct ? '直接再生に切り替えますか？' : '標準に戻しますか？'}
          </h2>
          <p>
            曲は先頭に戻ります。
            {direct &&
              '端末の音量を下げてから再生してください。指定時間を過ぎても曲は止まりません。'}
          </p>
          <div>
            <button
              type="button"
              className="remote-icon"
              onClick={cancelChange}
            >
              戻る
            </button>
            <button
              type="button"
              className="remote-primary"
              disabled={busy}
              onClick={() => void save(confirm)}
            >
              切り替える
            </button>
          </div>
        </dialog>
      )}
    </dialog>
  )
}
