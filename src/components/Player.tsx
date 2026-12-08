import {
  Pause,
  Play,
  Square,
  Volume2,
  VolumeX,
  Minus,
  Plus,
  RotateCcw,
  Music2,
  Timer,
  Settings2,
  SkipForward,
} from 'lucide-react'
import type { PlayerState } from '../features/player/usePlayer'
import { Cover } from './Cover'
import { SeekIcon } from './SeekIcon'
import { SPEED_STEP } from '../../shared/playback'
import type { PlaybackMode } from '../../shared/playback'
import { useEffect, useId, useState } from 'react'
import { PlaybackSettingsDialog } from './PlaybackSettings'
import { PlaybackNext } from './PlaybackNext'

export function formatTime(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return '—'
  const value = Math.max(0, Math.floor(seconds))
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`
}

export function Player({
  player,
  onOpenAlbum,
  locked = false,
}: {
  player: PlayerState
  onOpenAlbum: () => void
  locked?: boolean
}) {
  const [speedDraft, setSpeedDraft] = useState<string | null>(null)
  const [showTiming, setShowTiming] = useState(false)
  const nextLabelId = useId()
  useEffect(() => {
    if (locked) setShowTiming(false)
  }, [locked])
  const { selection, playing, position, duration, speed, volume, muted } =
    player
  return (
    <footer className="player" aria-label="音楽プレーヤー">
      <button
        type="button"
        className="now-playing"
        aria-label="再生中のアルバムを開く"
        aria-describedby={selection ? nextLabelId : undefined}
        title={selection ? `${selection.album.title}を開く` : undefined}
        disabled={!selection}
        onClick={onOpenAlbum}
      >
        <Cover album={selection?.album ?? null} token={selection?.token} />
        <div>
          <span className="eyebrow">
            {player.waiting
              ? '再生開始待ち'
              : player.fadeCompleted
                ? 'フェードアウト完了・停止中'
                : playing
                  ? player.fadeState
                    ? player.fadeState.phase === 'fading'
                      ? `フェードアウト中・あと${player.fadeState.remaining}秒`
                      : `再生中・${formatTime(player.fadeState.remaining)}後にフェード`
                    : selection?.reservationKind === 'final' &&
                        !player.nextPlayback
                      ? '最後の曲・終了後に停止'
                      : '再生中'
                  : selection
                    ? player.selectOnly && position === 0
                      ? '選択中・再生待ち'
                      : '停止・一時停止中'
                    : 'READY TO DANCE'}
          </span>
          <strong>
            {selection?.track.title ?? '音楽を選んではじめましょう'}
          </strong>
          <span className="muted truncate">
            {selection?.album.title ?? 'ジャケットから、お気に入りの1曲へ。'}
          </span>
          {selection && (
            <PlaybackNext
              id={nextLabelId}
              next={
                player.nextPlayback && {
                  title: player.nextPlayback.track.title,
                  final: player.nextPlayback.final,
                }
              }
            />
          )}
        </div>
      </button>
      <div className={`playback ${player.waiting ? 'is-waiting' : ''}`}>
        {player.waiting && selection && (
          <section
            className="playback-countdown"
            aria-label="再生開始までのカウントダウン"
          >
            <div className="countdown-description">
              <Timer size={16} aria-hidden="true" />
              <strong>
                開始まであと{' '}
                <span
                  className="countdown-seconds"
                  role="timer"
                  aria-live="off"
                >
                  {player.waiting.remaining}
                </span>{' '}
                秒
              </strong>
              <span
                className="sr-only"
                title={`${selection.track.title} / ${selection.album.title}`}
              >
                {selection.track.title} / {selection.album.title}
              </span>
            </div>
            <div className="countdown-actions">
              <button className="button primary" onClick={player.startNow}>
                <Play size={15} />
                今すぐ再生
              </button>
              <button className="button secondary" onClick={player.stop}>
                開始待ちを中止
              </button>
            </div>
            <button
              className="icon-button countdown-settings"
              aria-label="再生設定を開く"
              onClick={() => setShowTiming(true)}
              title="再生設定を開く"
            >
              <Settings2 size={15} />
            </button>
          </section>
        )}

        <div className="transport">
          <div className="transport-buttons">
            <div className="transport-main">
              <button
                className="icon-button"
                title="5秒戻る"
                aria-label="5秒戻る"
                disabled={
                  !selection ||
                  !duration ||
                  player.waiting !== null ||
                  position <= 0
                }
                onClick={() => player.seekBy(-1)}
              >
                <SeekIcon direction={-1} />
              </button>
              <button
                className="play-button"
                data-playback-shortcut
                aria-keyshortcuts="Space"
                title={
                  player.waiting
                    ? '開始待ちを取り消す'
                    : playing
                      ? '一時停止（Space）'
                      : '再生（Space）'
                }
                aria-label={
                  player.waiting
                    ? '開始待ちを取り消す'
                    : playing
                      ? '一時停止'
                      : '再生'
                }
                disabled={!selection}
                onClick={player.toggle}
              >
                {player.waiting ? (
                  <Square fill="currentColor" size={19} />
                ) : playing ? (
                  <Pause fill="currentColor" size={22} />
                ) : (
                  <Play fill="currentColor" size={22} />
                )}
              </button>
              <button
                className="icon-button"
                title="5秒進む"
                aria-label="5秒進む"
                disabled={
                  !selection ||
                  !duration ||
                  player.waiting !== null ||
                  position >= duration
                }
                onClick={() => player.seekBy(1)}
              >
                <SeekIcon direction={1} />
              </button>
            </div>
            <div className="transport-secondary">
              <button
                className="icon-button"
                title="停止して先頭に戻す（Shift＋Space）"
                aria-keyshortcuts="Shift+Space"
                aria-label="停止"
                disabled={!selection}
                onClick={player.stop}
              >
                <Square size={17} />
              </button>
              <button
                className="icon-button transport-next"
                title="次の曲"
                aria-label="次の曲"
                disabled={!player.canNext}
                onClick={() => player.step(1)}
              >
                <SkipForward size={18} />
              </button>
            </div>
          </div>
          <div className="transport-options">
            <label className="mode">
              <Music2 size={13} aria-hidden="true" />
              <select
                aria-label="再生モード"
                title={
                  selection?.queueEntryId ||
                  selection?.resumeAfter?.queueEntryId
                    ? 'プレイリストの順番で再生します'
                    : '再生中のアルバム内で再生します'
                }
                value={player.playbackMode}
                onChange={(event) =>
                  player.setPlaybackMode(event.target.value as PlaybackMode)
                }
              >
                <option value="single">1曲で停止</option>
                <option value="continuous">連続再生</option>
                <option value="repeat-track">1曲ループ</option>
                <option value="repeat-album">
                  {selection?.queueEntryId ||
                  selection?.resumeAfter?.queueEntryId
                    ? 'プレイリストループ'
                    : 'アルバムループ'}
                </option>
              </select>
            </label>
            <button
              className={`icon-button timing-open ${player.fadeOutEnabled || player.selectOnly || (player.startDelayEnabled && player.startDelay) || (player.trackGapEnabled && player.trackGap) ? 'active' : ''}`}
              aria-label="再生設定を開く"
              title={`曲名のクリック：${player.selectOnly ? '選択だけ' : '再生'}・開始 ${player.startDelayEnabled ? 'オン' : 'オフ'}（${player.startDelay}秒）・曲間 ${player.trackGapEnabled ? 'オン' : 'オフ'}（${player.trackGap}秒）`}
              onClick={() => setShowTiming(true)}
            >
              <Settings2 size={18} />
            </button>
          </div>
        </div>
        <div className="seek">
          <span>{formatTime(position)}</span>
          <input
            aria-label="再生位置"
            type="range"
            min="0"
            max={duration || 1}
            step="0.1"
            value={Math.min(position, duration || 1)}
            disabled={!selection || !duration || player.waiting !== null}
            onChange={(event) => player.seek(Number(event.target.value))}
          />
          <span>{formatTime(duration)}</span>
        </div>
      </div>
      <div className="player-adjustments">
        <div className="speed-row">
          <span className="eyebrow">再生速度</span>
          <span className="pitch-label">音程をキープ</span>
        </div>
        <div className="speed-controls">
          <button
            className="small-button"
            aria-label="速度を5%下げる"
            disabled={speed <= 50}
            onClick={() => player.setSpeed(speed - SPEED_STEP)}
          >
            <Minus size={15} />
          </button>
          <label className="speed-input">
            <input
              aria-label="再生速度（%）"
              type="number"
              min="50"
              max="150"
              step={SPEED_STEP}
              value={speedDraft ?? speed}
              onFocus={() => setSpeedDraft(String(speed))}
              onChange={(event) => {
                setSpeedDraft(event.target.value)
                const value = event.target.valueAsNumber
                if (
                  Number.isFinite(value) &&
                  value >= 50 &&
                  value <= 150 &&
                  value % SPEED_STEP === 0
                ) {
                  player.setSpeed(value)
                }
              }}
              onBlur={() => {
                if (speedDraft?.trim()) player.setSpeed(Number(speedDraft))
                setSpeedDraft(null)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur()
              }}
            />
            %
          </label>
          <button
            className="small-button"
            aria-label="速度を5%上げる"
            disabled={speed >= 150}
            onClick={() => player.setSpeed(speed + SPEED_STEP)}
          >
            <Plus size={15} />
          </button>
          <button
            className="icon-button reset"
            aria-label="速度を100%に戻す"
            title="100%に戻す"
            onClick={() => player.setSpeed(100)}
          >
            <RotateCcw size={15} />
          </button>
        </div>
        <input
          className="speed-slider"
          aria-label="速度スライダー"
          type="range"
          min="50"
          max="150"
          step={SPEED_STEP}
          value={speed}
          onChange={(event) => player.setSpeed(Number(event.target.value))}
        />
      </div>
      <div className="volume-controls">
        <button
          className="icon-button"
          aria-label={muted ? 'ミュート解除' : 'ミュート'}
          onClick={() => player.setMuted(!muted)}
        >
          {muted || volume === 0 ? (
            <VolumeX size={19} />
          ) : (
            <Volume2 size={19} />
          )}
        </button>
        <input
          aria-label="音量"
          type="range"
          min="0"
          max="1"
          step="0.01"
          value={volume}
          onChange={(event) => player.setVolume(Number(event.target.value))}
        />
        <span>{Math.round(volume * 100)}%</span>
      </div>
      {showTiming && (
        <PlaybackSettingsDialog
          startDelay={player.startDelay}
          trackGap={player.trackGap}
          startDelayEnabled={player.startDelayEnabled}
          trackGapEnabled={player.trackGapEnabled}
          selectOnly={player.selectOnly}
          fadeOutEnabled={player.fadeOutEnabled}
          fadeOutAfter={player.fadeOutAfter}
          onSave={player.setSettings}
          onClose={() => setShowTiming(false)}
        />
      )}
    </footer>
  )
}
