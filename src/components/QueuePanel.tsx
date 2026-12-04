import { useEffect, useRef } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ListMusic,
  Pause,
  Play,
  Square,
  X,
  Clock,
} from 'lucide-react'
import type { PlayerState } from '../features/player/usePlayer'
import type { QueueEntry } from '../../shared/queue'
import type { PlaybackMode } from '../../shared/playback'
import { moveQueueEntry } from '../../shared/queue'
import { Cover } from './Cover'
import { formatTime } from './Player'
import { ReservationStatus } from './Reservations'
import { ReorderGrip, useTrackReorder } from './useTrackReorder'

export function QueuePanel({
  player,
  busy,
  error,
  onSave,
  onClose,
  onReserve,
  onSavePlaylist,
  onReorder,
}: {
  player: PlayerState
  busy: boolean
  error: string | null
  onSave: (entries: QueueEntry[]) => void
  onClose: () => void
  onReserve: (trackId: number) => void
  onSavePlaylist: () => void
  onReorder: (entries: QueueEntry[]) => Promise<void>
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])
  const entries = player.queue.map(({ id, trackId }) => ({ id, trackId }))
  const reorder = useTrackReorder({
    entries,
    disabled: busy,
    onSave: onReorder,
  })
  const active = Boolean(
    player.selection?.queueEntryId ||
    player.selection?.resumeAfter?.queueEntryId,
  )
  const playable = player.queue.some((entry) => !entry.track.missing)
  return (
    <dialog
      ref={dialog}
      className="album-editor queue-dialog"
      aria-labelledby="queue-title"
      onCancel={(event) => {
        event.preventDefault()
        if (!busy) onClose()
      }}
    >
      <div className="editor-heading">
        <h2 id="queue-title">
          <ListMusic size={20} /> 再生キュー <span>{entries.length}曲</span>
        </h2>
        <button
          className="icon-button"
          type="button"
          aria-label="再生キューを閉じる"
          disabled={busy}
          onClick={onClose}
        >
          <X size={20} />
        </button>
      </div>
      <p className="editor-description">
        左端の持ち手をドラッグして並べ替えます。↑↓でも移動でき、×でキューから外します。
      </p>
      {error && (
        <div className="notice" role="alert">
          {error}
        </div>
      )}
      {reorder.error && (
        <div className="notice" role="alert">
          {reorder.error}
        </div>
      )}
      <p className="sr-only" aria-live="polite">
        {reorder.message}
      </p>
      <ReservationStatus player={player} busy={busy} onChange={onReserve} />
      <div className="queue-controls">
        <button
          className="button secondary"
          disabled={busy || !entries.length}
          onClick={onSavePlaylist}
        >
          <ListMusic size={15} /> プレイリストに保存
        </button>
        <button
          className="button primary"
          disabled={busy || !playable}
          onClick={() => player.playQueue()}
        >
          <Play size={15} /> キューを連続再生
        </button>
        {active && (
          <>
            <button className="button secondary" onClick={player.toggle}>
              {player.waiting ? (
                <Square size={15} />
              ) : player.playing ? (
                <Pause size={15} />
              ) : (
                <Play size={15} />
              )}
              {player.waiting
                ? '開始待ちを中止'
                : player.playing
                  ? 'キューを一時停止'
                  : 'キューの再生を再開'}
            </button>
            <button
              className="icon-button"
              aria-label="キューの再生を停止"
              onClick={player.stop}
            >
              <Square size={16} />
            </button>
          </>
        )}
        <button
          className="clear-tags"
          disabled={busy || !entries.length}
          onClick={() => onSave([])}
        >
          キューを空にする
        </button>
      </div>
      {active && (
        <label className="queue-mode">
          再生モード
          <select
            aria-label="キューの再生モード"
            value={player.playbackMode}
            onChange={(event) =>
              player.setPlaybackMode(event.target.value as PlaybackMode)
            }
          >
            <option value="single">1曲で停止</option>
            <option value="continuous">連続再生</option>
            <option value="repeat-track">1曲ループ</option>
            <option value="repeat-album">キューループ</option>
          </select>
        </label>
      )}
      {entries.length ? (
        <ol
          ref={reorder.containerRef}
          className="queue-list"
          aria-label="再生キューの曲"
        >
          {player.queue.map((entry, index) => {
            const current = entry.id === player.selection?.queueEntryId
            return (
              <li
                key={entry.id}
                aria-current={current ? 'true' : undefined}
                {...reorder.rowProps(entry.id)}
              >
                <ReorderGrip
                  label={`キューの${index + 1}番目の曲をドラッグして並べ替え`}
                  {...reorder.handleProps(entry.id)}
                />
                <span className="queue-number">{index + 1}</span>
                <Cover album={entry.album} token={entry.token} />
                <button
                  className="queue-track"
                  data-playback-shortcut
                  aria-keyshortcuts="Space"
                  disabled={entry.track.missing}
                  aria-label={`${entry.track.title}をキューの${index + 1}番目から${player.selectOnly ? '選択' : '再生'}`}
                  onClick={() => player.playQueue(entry.id, !player.selectOnly)}
                >
                  <strong>{entry.track.title}</strong>
                  <span>{entry.album.title}</span>
                  {current && (
                    <span className="queue-current">
                      {player.waiting
                        ? '開始待ち'
                        : player.playing
                          ? '再生中'
                          : '選択中'}
                    </span>
                  )}
                  {entry.track.missing && (
                    <span className="queue-missing">
                      ファイルが見つかりません
                    </span>
                  )}
                </button>
                <span className="queue-duration">
                  {formatTime(entry.track.duration)}
                </span>
                <div className="queue-actions">
                  {player.selectOnly && (
                    <button
                      className="icon-button"
                      aria-label={`キューの${index + 1}番目の曲を再生`}
                      data-playback-shortcut
                      aria-keyshortcuts="Space"
                      disabled={busy || entry.track.missing}
                      onClick={() => player.playQueue(entry.id)}
                    >
                      <Play size={16} />
                    </button>
                  )}
                  <button
                    className="icon-button"
                    disabled={busy || entry.track.missing || !player.selection}
                    aria-label={`${index + 1}番目の曲の再生予約`}
                    title="次に再生・最後の曲として予約"
                    onClick={() => onReserve(entry.track.id)}
                  >
                    <Clock size={16} />
                  </button>
                  <button
                    className="icon-button"
                    disabled={busy || index === 0}
                    aria-label={`${index + 1}番目の曲を上へ`}
                    onClick={() =>
                      onSave(moveQueueEntry(entries, entry.id, -1))
                    }
                  >
                    <ArrowUp size={16} />
                  </button>
                  <button
                    className="icon-button"
                    disabled={busy || index === entries.length - 1}
                    aria-label={`${index + 1}番目の曲を下へ`}
                    onClick={() => onSave(moveQueueEntry(entries, entry.id, 1))}
                  >
                    <ArrowDown size={16} />
                  </button>
                  <button
                    className="icon-button"
                    disabled={busy}
                    aria-label={`${index + 1}番目の曲をキューから外す`}
                    onClick={() =>
                      onSave(entries.filter((item) => item.id !== entry.id))
                    }
                  >
                    <X size={16} />
                  </button>
                </div>
              </li>
            )
          })}
        </ol>
      ) : (
        <p className="queue-empty">
          キューは空です。収録曲の「キューに追加」ボタンから追加してください。
        </p>
      )}
      <p className="queue-help">
        順番は自動保存します。見つからない音源は自動再生でスキップします。キュー再生中の曲を外す・キューを空にする操作では再生を停止します。
      </p>
    </dialog>
  )
}
