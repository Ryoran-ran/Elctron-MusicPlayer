import {
  Pause,
  Play,
  Square,
  Volume2,
  VolumeX,
  Minus,
  Plus,
  RotateCcw,
  Timer,
  Settings2,
  SkipForward,
  PanelRight,
  ChevronRight,
  X,
} from 'lucide-react'
import type { PlayerState } from '../features/player/usePlayer'
import { usePlayerDetails } from '../features/player/usePlayerDetails'
import { Cover } from './Cover'
import { SPEED_STEP } from '../../shared/playback'
import { otherTrackTags, trackTagHeading } from '../../shared/tags'
import type { TempoUnit } from '../../shared/tempo'
import { useId, useState, type RefObject } from 'react'
import {
  playerInfoButtonProps,
  preventPlaybackButtonFocus,
} from '../features/player/usePlaybackShortcuts'
import { PlaybackNext } from './PlaybackNext'
import { PlaybackModeSelect } from './PlaybackModeSelect'
import { TagList } from './Tags'
import { TrackBpm } from './TrackBpm'
import { TrackTagPreview } from './TrackOtherTags'

export function formatTime(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return '—'
  const value = Math.max(0, Math.floor(seconds))
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`
}

export function Player({
  player,
  onOpenAlbum,
  tagPriority,
  tempoUnit,
  onOpenPlaybackSettings,
  footerRef,
}: {
  player: PlayerState
  onOpenAlbum: () => void
  tagPriority: boolean
  tempoUnit: TempoUnit
  onOpenPlaybackSettings: () => void
  footerRef: RefObject<HTMLElement | null>
}) {
  const [speedDraft, setSpeedDraft] = useState<string | null>(null)
  const [detailsOpen, setDetailsOpen] = usePlayerDetails(
    'dance-desktop-player-details-open',
  )
  const detailsId = useId()
  const closeDetails = () => setDetailsOpen(false)
  const { selection, playing, position, duration, speed, volume, muted } =
    player
  const title = selection?.track.title ?? '曲を選択してください'
  const showTagTitle = tagPriority && !!selection
  const tagHeading = trackTagHeading(selection?.track.tags ?? [], tagPriority)
  const otherTags =
    tagHeading && selection ? otherTrackTags(selection.track.tags) : []
  const trackLabelId = `${detailsId}-track-label`
  const playbackModeLabels = {
    single: '1曲で停止',
    continuous: '連続再生',
    'repeat-track': '1曲ループ',
    'repeat-album':
      selection?.queueEntryId || selection?.resumeAfter?.queueEntryId
        ? 'プレイリストループ'
        : 'アルバムループ',
  }
  const playbackSettingsActive =
    player.fadeOutEnabled ||
    player.selectOnly ||
    (player.startDelayEnabled && player.startDelay > 0) ||
    (player.trackGapEnabled && player.trackGap > 0)
  const settingsStateClass = playbackSettingsActive ? ' active' : ''
  const status = player.waiting
    ? '再生開始待ち'
    : player.fadeCompleted
      ? 'フェードアウト完了・停止中'
      : playing
        ? player.fadeState
          ? player.fadeState.phase === 'fading'
            ? `フェードアウト中・あと${player.fadeState.remaining}秒`
            : `再生中・${formatTime(player.fadeState.remaining)}後にフェード`
          : selection?.reservationKind === 'final' && !player.nextPlayback
            ? '最後の曲・終了後に停止'
            : '再生中'
        : selection
          ? player.selectOnly && position === 0
            ? '選択中・再生待ち'
            : '停止・一時停止中'
          : ''
  const transport = (inInfo = false) => {
    const startNow = inInfo && !!player.waiting
    const label = startNow ? '今すぐ再生' : playing ? '一時停止' : '再生'
    return (
      <div
        className="transport"
        role={inInfo ? 'group' : undefined}
        aria-label={inInfo ? '再生操作' : undefined}
      >
        <button
          className="play-button"
          data-playback-shortcut={startNow ? undefined : ''}
          aria-keyshortcuts="Space"
          title={label}
          aria-label={inInfo ? `パネルで${label}` : label}
          disabled={!selection}
          onMouseDown={preventPlaybackButtonFocus}
          onClick={startNow ? player.startNow : player.toggle}
        >
          {playing ? (
            <Pause fill="currentColor" size={22} />
          ) : (
            <Play fill="currentColor" size={22} />
          )}
        </button>
        <button
          className="icon-button"
          title="停止して先頭に戻す（Shift＋Space）"
          aria-keyshortcuts="Shift+Space"
          aria-label={inInfo ? 'パネルで停止' : '停止'}
          disabled={!selection}
          onMouseDown={preventPlaybackButtonFocus}
          onClick={player.stop}
        >
          <Square size={17} />
        </button>
        {inInfo && (
          <>
            <button
              className="icon-button"
              title="次の曲"
              aria-label="次の曲"
              disabled={!player.canNext}
              onMouseDown={preventPlaybackButtonFocus}
              onClick={() => player.step(1)}
            >
              <SkipForward size={18} />
            </button>
            <PlaybackModeSelect
              className="player-mode-select"
              mode={player.playbackMode}
              labels={playbackModeLabels}
              onChange={player.setPlaybackMode}
            />
          </>
        )}
      </div>
    )
  }
  const seekBar = (label = '再生位置') => (
    <div className="seek">
      <span>{formatTime(position)}</span>
      <input
        aria-label={label}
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
  )
  const settingsButton = (label: string) => (
    <button
      type="button"
      className={`player-settings-button timing-open${settingsStateClass}`}
      aria-label={label}
      aria-haspopup="dialog"
      title="再生設定"
      onClick={onOpenPlaybackSettings}
    >
      <Settings2 size={18} aria-hidden="true" />
    </button>
  )
  return (
    <>
      <footer ref={footerRef} className="player" aria-label="音楽プレーヤー">
        <button
          type="button"
          className="now-playing"
          aria-label="再生中のアルバムを開く"
          aria-describedby={showTagTitle ? trackLabelId : undefined}
          title={selection ? `${selection.album.title}を開く` : undefined}
          disabled={!selection}
          onMouseDown={preventPlaybackButtonFocus}
          onClick={onOpenAlbum}
        >
          <Cover album={selection?.album ?? null} token={selection?.token} />
          <span id={showTagTitle ? trackLabelId : undefined}>
            <strong title={showTagTitle ? tagHeading || title : undefined}>
              {tagHeading || title}
            </strong>
            {tagHeading && (
              <small className="now-playing-original-title" title={title}>
                {title}
              </small>
            )}
            {!showTagTitle && status && (
              <span className="eyebrow">{status}</span>
            )}
          </span>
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
            </section>
          )}

          {transport()}
          {seekBar()}
          <div className="player-options">
            <PlaybackModeSelect
              className="player-mode-select"
              ariaLabel="再生バーのモード"
              mode={player.playbackMode}
              labels={playbackModeLabels}
              onChange={player.setPlaybackMode}
            />
            {settingsButton('再生バーから再生設定を開く')}
          </div>
        </div>
        <button
          {...playerInfoButtonProps}
          type="button"
          className="player-info-toggle"
          aria-label="再生詳細を開く"
          aria-expanded={detailsOpen}
          aria-controls={detailsOpen ? detailsId : undefined}
          title={detailsOpen ? '曲の情報を閉じる' : '曲の情報を表示'}
          onClick={() => setDetailsOpen(!detailsOpen)}
        >
          <PanelRight size={19} aria-hidden="true" />
        </button>
      </footer>
      {detailsOpen && (
        <aside
          id={detailsId}
          className="player-info"
          aria-labelledby={`${detailsId}-title`}
          onKeyDown={(event) => {
            if (event.key !== 'Escape' || event.defaultPrevented) return
            event.preventDefault()
            event.stopPropagation()
            if (
              event.target instanceof HTMLSelectElement &&
              event.target.matches(':open')
            ) {
              event.target.blur()
              event.target.focus({ preventScroll: true })
              return
            }
            closeDetails()
          }}
        >
          <header>
            <h2 id={`${detailsId}-title`}>曲の情報</h2>
            <button
              {...playerInfoButtonProps}
              className="icon-button"
              aria-label="再生詳細を閉じる"
              onClick={closeDetails}
            >
              <X size={19} aria-hidden="true" />
            </button>
          </header>
          <div className="player-info-body">
            <section className="player-info-track">
              <Cover
                album={selection?.album ?? null}
                token={selection?.token}
              />
              <span className="eyebrow">{status || '停止・一時停止中'}</span>
              <h3
                className={tagHeading ? 'player-info-tag-heading' : undefined}
                title={tagHeading || selection?.track.title}
              >
                {tagHeading || title}
              </h3>
              {tagHeading && (
                <span className="player-info-original-title" title={title}>
                  {title}
                </span>
              )}
              {selection ? (
                <>
                  <div className="player-info-track-meta">
                    <button
                      className="player-info-album"
                      onClick={onOpenAlbum}
                      aria-label="再生中のアルバムを開く"
                      title={selection.album.title}
                    >
                      <span>{selection.album.title}</span>
                      <ChevronRight size={14} aria-hidden="true" />
                    </button>
                    {tagHeading ? (
                      otherTags.length > 0 && (
                        <div
                          className="player-info-other-tags"
                          role="group"
                          aria-label={`タグ ${otherTags.join('、')}`}
                        >
                          <TrackTagPreview tags={otherTags} />
                        </div>
                      )
                    ) : (
                      <TagList tags={selection.track.tags} />
                    )}
                  </div>
                  {tagPriority && (
                    <TrackBpm
                      value={selection.track.bpm}
                      tags={selection.track.tags}
                      unit={tempoUnit}
                    />
                  )}
                  <PlaybackNext
                    next={
                      player.nextPlayback && {
                        title: player.nextPlayback.track.title,
                        final: player.nextPlayback.final,
                      }
                    }
                  />
                </>
              ) : (
                <p className="player-info-empty-hint">
                  CD棚やプレイリストから選べます。
                </p>
              )}
            </section>
            <div className="player-info-controls">
              {transport(true)}
              <div className="player-info-timeline">
                {seekBar('パネルの再生位置')}
                {settingsButton('再生設定を開く')}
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
                        if (speedDraft?.trim())
                          player.setSpeed(Number(speedDraft))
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
                  onChange={(event) =>
                    player.setVolume(Number(event.target.value))
                  }
                />
                <span>{Math.round(volume * 100)}%</span>
              </div>
            </div>
          </div>
        </aside>
      )}
    </>
  )
}
