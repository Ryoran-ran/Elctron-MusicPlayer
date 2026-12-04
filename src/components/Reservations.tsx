import { useEffect, useRef, useState } from 'react'
import { Clock, Flag, SkipForward, X } from 'lucide-react'
import type { LibrarySnapshot } from '../../shared/types'
import type { ReservationKind } from '../../shared/reservations'
import type { PlayerState } from '../features/player/usePlayer'

export function ReservationStatus({
  player,
  busy,
  onChange,
}: {
  player: PlayerState
  busy: boolean
  onChange: (trackId: number) => void
}) {
  const pending = player.reservation
  const current = player.selection?.reservationKind ? player.selection : null
  if (!pending && !current) return null
  const target = pending ?? current!
  const final = pending
    ? pending.kind === 'final'
    : current?.reservationKind === 'final'
  return (
    <section
      className={`reservation-status ${final ? 'final' : ''}`}
      aria-label="再生予約"
      role="status"
      aria-live="polite"
    >
      {final ? <Flag size={17} /> : <Clock size={17} />}
      <div className="reservation-description">
        <span>
          {pending
            ? final
              ? '最後の曲として予約'
              : '次に再生'
            : final
              ? player.waiting
                ? '最後の曲・再生開始待ち'
                : player.playing
                  ? '最後の曲を再生中・終了後に停止'
                  : '最後の曲・停止／一時停止中'
              : player.waiting
                ? '予約した曲・再生開始待ち'
                : player.playing
                  ? '予約した曲を再生中'
                  : '予約した曲・停止／一時停止中'}
        </span>
        <strong title={`${target.track.title} / ${target.album.title}`}>
          {target.track.title}
          <small> / {target.album.title}</small>
        </strong>
        {pending?.unavailable && (
          <span className="reservation-unavailable">
            音源が見つかりません。今の曲の終了後に停止します。
          </span>
        )}
      </div>
      {pending && (
        <>
          <button
            className="reservation-action"
            disabled={busy}
            onClick={() => onChange(pending.track.id)}
          >
            予約を変更
          </button>
          <button
            className="icon-button"
            aria-label="再生予約を取り消す"
            onClick={player.cancelReservation}
          >
            <X size={17} />
          </button>
        </>
      )}
      {!pending && final && (
        <button
          className="reservation-action"
          onClick={player.cancelFinishAfter}
        >
          この曲で終了を取り消す
        </button>
      )}
    </section>
  )
}

export function ReservationDialog({
  library,
  player,
  initialTrackId,
  onClose,
}: {
  library: LibrarySnapshot
  player: PlayerState
  initialTrackId: number
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [trackId, setTrackId] = useState(initialTrackId)
  const [error, setError] = useState<string | null>(null)
  const chosen = library.albums
    .flatMap((album) => album.tracks.map((track) => ({ album, track })))
    .find((item) => item.track.id === trackId)
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])
  function reserve(kind: ReservationKind) {
    if (!chosen) return
    if (player.reserveTrack(chosen.album, chosen.track, library.token, kind))
      onClose()
    else setError('予約できませんでした。現在の再生と音源を確認してください。')
  }
  return (
    <dialog
      ref={dialog}
      className="album-editor reservation-dialog"
      aria-labelledby="reservation-dialog-title"
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
    >
      <div className="editor-heading">
        <h2 id="reservation-dialog-title">再生予約</h2>
        <button
          className="icon-button"
          aria-label="再生予約を閉じる"
          onClick={onClose}
        >
          <X size={20} />
        </button>
      </div>
      <p className="editor-description">
        今の曲を止めずに、すぐ次に流す曲を予約します。既存の予約は入れ替わります。
      </p>
      {error && (
        <div className="notice" role="alert">
          {error}
        </div>
      )}
      <label htmlFor="reservation-track">予約する曲</label>
      <select
        id="reservation-track"
        value={trackId}
        onChange={(event) => setTrackId(Number(event.target.value))}
      >
        {!chosen && (
          <option value={trackId} disabled>
            削除済みの曲・選び直してください
          </option>
        )}
        {library.albums.map((album) => (
          <optgroup key={album.id} label={album.title}>
            {album.tracks.map((track) => (
              <option key={track.id} value={track.id} disabled={track.missing}>
                {track.title} / {album.title}
                {track.missing ? '（ファイルが見つかりません）' : ''}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      <div className="reservation-choices">
        <button
          className="button secondary"
          disabled={!chosen || chosen.track.missing || !player.selection}
          onClick={() => reserve('next')}
        >
          <SkipForward size={17} /> 次に再生
        </button>
        <button
          className="button primary"
          disabled={!chosen || chosen.track.missing || !player.selection}
          onClick={() => reserve('final')}
        >
          <Flag size={17} /> 最後の曲として予約
        </button>
      </div>
      <p className="queue-help">
        「最後の曲」は、今の曲 → 予約した曲 →
        自動停止となります。ループ設定中も、予約した曲を1回再生して停止します。
      </p>
      <div className="editor-actions">
        <button className="button secondary" onClick={onClose}>
          キャンセル
        </button>
      </div>
    </dialog>
  )
}
