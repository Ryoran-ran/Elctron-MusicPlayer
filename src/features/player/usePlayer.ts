import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  Album,
  LibrarySnapshot,
  Preferences,
  Track,
} from '../../../shared/types'
import { mediaUrl } from '../../../shared/types'
import {
  albumPlaybackTracks,
  nextTrackAfterEnd,
  normalizeSpeed,
  SPEED_STEP,
  MIN_SPEED,
  MAX_SPEED,
  normalizePlaybackDelay,
  normalizeFadeOutAfter,
  DEFAULT_FADE_OUT_AFTER,
  SEEK_STEP_SECONDS,
} from '../../../shared/playback'
import { PlaybackCountdown, type CountdownState } from './countdown'
import { TimedFade, type TimedFadeState } from './timedFade'
import { PlaybackCompletion } from './completion'
import type { PlaybackMode, PlaybackSettings } from '../../../shared/playback'
import {
  adjacentQueueEntry,
  nextQueueEntry,
  resolveEntries,
} from '../../../shared/queue'
import type { QueueEntry, ResolvedQueueEntry } from '../../../shared/queue'
import type { Playlist } from '../../../shared/playlists'
import {
  nextAfterReservation,
  refreshReservation,
  resolveAnchor,
} from '../../../shared/reservations'
import {
  AUTOMATIC_ACTOR,
  PC_ACTOR,
  type HistoryActor,
  type HistoryInput,
} from '../../../shared/history'
import { historyActor, recordHistory, withHistoryActor } from './history'
import type {
  PlaybackAnchor,
  PlaybackReservation,
  PlaybackTarget,
  ReservationKind,
} from '../../../shared/reservations'

export interface PlayingSelection extends PlaybackTarget {
  reservationKind: ReservationKind | null
  resumeAfter: PlaybackAnchor | null
}

function nextUnreservedTrack(
  current: PlayingSelection,
  library: LibrarySnapshot | null,
  queue: ResolvedQueueEntry[],
  mode: PlaybackMode,
): PlayingSelection | null {
  if (current.reservationKind === 'final') return null
  let target: PlaybackTarget | null
  if (current.reservationKind === 'next' && current.resumeAfter) {
    if (mode === 'repeat-track') return current.track.missing ? null : current
    target = nextAfterReservation(library, current.resumeAfter, mode, queue)
  } else if (current.queueEntryId) {
    const next = nextQueueEntry(queue, current.queueEntryId, mode)
    target = next ? { ...next, queueEntryId: next.id } : null
  } else {
    const track = nextTrackAfterEnd(
      albumPlaybackTracks(current.album.tracks, current.albumTrackIds),
      current.track.id,
      mode,
    )
    target = track ? { ...current, track } : null
  }
  return target ? { ...target, reservationKind: null, resumeAfter: null } : null
}

export function usePlayer(
  onPlayerError: (message: string) => void,
  library: LibrarySnapshot | null,
) {
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const resumePosition = useRef(0)
  const selectionRef = useRef<PlayingSelection | null>(null)
  const playbackVersion = useRef(0)
  const onEndedRef = useRef<(reason: 'natural' | 'fade') => void>(() => {})
  const [completion] = useState(() => new PlaybackCompletion())
  const playbackActor = useRef<HistoryActor>(PC_ACTOR)
  const audibleHistory = useRef({ played: false, logged: false })
  const log = useCallback(
    (
      kind: HistoryInput['kind'],
      detail = '',
      actor?: HistoryActor,
      speedOverride?: number,
    ) => {
      const current = selectionRef.current
      const audio = audioRef.current
      recordHistory({
        kind,
        detail: detail.slice(0, 2000),
        actor,
        track: current
          ? {
              id: current.track.id,
              albumId: current.album.id,
              title: current.track.title,
              albumTitle: current.album.title,
            }
          : null,
        position:
          audio && Number.isFinite(audio.currentTime)
            ? Math.max(0, audio.currentTime)
            : null,
        speed:
          speedOverride ??
          (audio
            ? Math.max(MIN_SPEED, Math.min(MAX_SPEED, audio.playbackRate * 100))
            : null),
      })
    },
    [],
  )
  const onError = useCallback(
    (message: string) => {
      log('error', message)
      onPlayerError(message)
    },
    [log, onPlayerError],
  )
  const [selection, setSelection] = useState<PlayingSelection | null>(null)
  const [playing, setPlaying] = useState(false)
  const [position, setPosition] = useState(0)
  const [duration, setDuration] = useState(0)
  const [speed, setSpeedState] = useState(100)
  const [preservePitch, setPreservePitch] = useState(true)
  const preservePitchRef = useRef(true)
  const applyPitchPreservation = useCallback((value: boolean) => {
    preservePitchRef.current = value
    if (audioRef.current) audioRef.current.preservesPitch = value
    setPreservePitch(value)
  }, [])
  const [volume, setVolume] = useState(0.8)
  const [muted, setMuted] = useState(false)
  const [playbackMode, setPlaybackMode] = useState<PlaybackMode>('single')
  const [startDelay, setStartDelay] = useState(0)
  const [trackGap, setTrackGap] = useState(0)
  const [startDelayEnabled, setStartDelayEnabled] = useState(false)
  const [trackGapEnabled, setTrackGapEnabled] = useState(false)
  const [selectOnly, setSelectOnly] = useState(false)
  const [fadeOutEnabled, setFadeOutEnabled] = useState(false)
  const [fadeOutAfter, setFadeOutAfter] = useState(DEFAULT_FADE_OUT_AFTER)
  const [fadeState, setFadeState] = useState<TimedFadeState | null>(null)
  const [fadeCompleted, setFadeCompleted] = useState(false)
  const fadeSettings = useRef({ enabled: false, after: DEFAULT_FADE_OUT_AFTER })
  const volumeRef = useRef(0.8)
  const [fade] = useState(
    () =>
      new TimedFade(
        (gain) => {
          if (audioRef.current)
            audioRef.current.volume = Math.max(
              0,
              Math.min(1, volumeRef.current * gain),
            )
        },
        setFadeState,
        () =>
          withHistoryActor(AUTOMATIC_ACTOR, () => onEndedRef.current('fade')),
        undefined,
        () => audioRef.current?.pause(),
      ),
  )
  const [waiting, setWaiting] = useState<CountdownState | null>(null)
  const [countdown] = useState(() => new PlaybackCountdown(setWaiting))
  const restartDelay = useRef(true)
  const invalidatePlayback = useCallback(() => {
    completion.cancel()
    ++playbackVersion.current
    countdown.cancel()
  }, [countdown, completion])
  const [reservation, setReservationState] =
    useState<PlaybackReservation | null>(null)
  const reservationRef = useRef<PlaybackReservation | null>(null)
  const setReservation = useCallback((value: PlaybackReservation | null) => {
    reservationRef.current = value
    setReservationState(value)
  }, [])
  const [playlistRun, setPlaylistRun] = useState<{
    token: string
    entries: QueueEntry[]
  } | null>(null)
  const queue = useMemo(
    () =>
      library && playlistRun?.token === library.token
        ? resolveEntries(library, playlistRun.entries)
        : [],
    [library, playlistRun],
  )
  const nextPlayback = useMemo(() => {
    if (!selection) return null
    if (reservation) {
      const pending = refreshReservation(reservation, library)
      return pending && !pending.unavailable
        ? { track: pending.track, final: pending.kind === 'final' }
        : null
    }
    const next = nextUnreservedTrack(selection, library, queue, playbackMode)
    return next ? { track: next.track, final: false } : null
  }, [selection, reservation, library, queue, playbackMode])
  const queueRef = useRef<ResolvedQueueEntry[]>([])
  useEffect(() => {
    queueRef.current = queue
  }, [queue])

  useEffect(() => {
    const audio = new Audio()
    audio.hidden = true
    audio.setAttribute('aria-hidden', 'true')
    document.body.append(audio)
    audio.preload = 'metadata'
    audio.preservesPitch = preservePitchRef.current
    audioRef.current = audio
    const updateTime = () => setPosition(audio.currentTime)
    const updateDuration = () =>
      setDuration(Number.isFinite(audio.duration) ? audio.duration : 0)
    const play = () => setPlaying(true)
    const audible = () => {
      if (!audio.paused && audio.readyState >= 2) fade.resume()
    }
    const playingAudibly = () => {
      audible()
      if (
        !audio.paused &&
        audio.readyState >= 2 &&
        !audibleHistory.current.logged
      ) {
        log(
          audibleHistory.current.played ? 'resume' : 'play',
          '',
          playbackActor.current,
        )
        audibleHistory.current = { played: true, logged: true }
      }
    }
    const buffering = () => {
      fade.pause()
    }
    const pause = () => {
      fade.pause()
      setPlaying(false)
      setPosition(audio.currentTime)
    }
    const ended = () => {
      if (!audio.ended) return
      withHistoryActor(AUTOMATIC_ACTOR, () => onEndedRef.current('natural'))
    }
    const error = () => {
      if (!selectionRef.current) return
      invalidatePlayback()
      audio.pause()
      fade.cancel()
      setPlaying(false)
      withHistoryActor(playbackActor.current, () =>
        onError(
          '音源を再生できません。ファイルの保存先・形式を確認し、ライブラリを再読み込みしてください。',
        ),
      )
    }
    audio.addEventListener('timeupdate', updateTime)
    audio.addEventListener('durationchange', updateDuration)
    audio.addEventListener('play', play)
    audio.addEventListener('playing', playingAudibly)
    audio.addEventListener('waiting', buffering)
    audio.addEventListener('seeking', buffering)
    audio.addEventListener('seeked', audible)
    audio.addEventListener('pause', pause)
    audio.addEventListener('ended', ended)
    audio.addEventListener('error', error)
    const current = selectionRef.current
    if (current) {
      // Fast Refresh can recreate the audio element while keeping the selection.
      setPlaying(false)
      audibleHistory.current.logged = false
      if (!current.track.missing) {
        audio.src = mediaUrl(current.token, 'track', current.track.id)
        audio.currentTime = resumePosition.current
        setPosition(resumePosition.current)
      }
    }
    return () => {
      resumePosition.current = audio.currentTime
      invalidatePlayback()
      audio.pause()
      fade.cancel()
      audio.removeAttribute('src')
      audio.removeEventListener('timeupdate', updateTime)
      audio.removeEventListener('durationchange', updateDuration)
      audio.removeEventListener('play', play)
      audio.removeEventListener('playing', playingAudibly)
      audio.removeEventListener('waiting', buffering)
      audio.removeEventListener('seeking', buffering)
      audio.removeEventListener('seeked', audible)
      audio.removeEventListener('pause', pause)
      audio.removeEventListener('ended', ended)
      audio.removeEventListener('error', error)
      audio.load()
      audio.remove()
      audioRef.current = null
    }
  }, [onError, invalidatePlayback, fade, log])

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.defaultPlaybackRate = speed / 100
      audioRef.current.playbackRate = speed / 100
    }
  }, [speed])
  useEffect(() => {
    volumeRef.current = volume
    if (audioRef.current) audioRef.current.volume = volume * fade.gain
  }, [volume, fade])
  useEffect(() => {
    if (audioRef.current) audioRef.current.muted = muted
  }, [muted])

  const reportPlayError = useCallback(
    (error: unknown, version: number) => {
      if (version !== playbackVersion.current) return
      if (error instanceof DOMException && error.name === 'AbortError') return
      completion.cancel()
      audioRef.current?.pause()
      fade.cancel()
      withHistoryActor(playbackActor.current, () =>
        onError('再生を開始できませんでした。音源ファイルを確認してください。'),
      )
    },
    [onError, fade, completion],
  )

  const beginPlayback = useCallback(
    (delay: number) => {
      countdown.cancel()
      const audio = audioRef.current
      if (!audio || !selectionRef.current) return
      if (fade.settling) {
        fade.cancel()
        restartDelay.current = true
        audibleHistory.current = { played: false, logged: false }
        audio.currentTime = 0
        setPosition(0)
      }
      playbackActor.current = historyActor()
      const version = ++playbackVersion.current
      countdown.start(delay, () => {
        const current = selectionRef.current
        if (
          version !== playbackVersion.current ||
          audio !== audioRef.current ||
          !current
        )
          return
        if (current.track.missing) {
          onError(
            'この音源ファイルが見つからないため、開始待ちを中止しました。',
          )
          return
        }
        if (restartDelay.current) {
          setFadeCompleted(false)
          if (fadeSettings.current.enabled) fade.arm(fadeSettings.current.after)
          else fade.cancel()
        }
        restartDelay.current = false
        completion.arm()
        void audio
          .play()
          .catch((error: unknown) => reportPlayError(error, version))
      })
    },
    [countdown, onError, reportPlayError, fade, completion],
  )

  const startNow = useCallback(() => {
    if (countdown.pending) {
      log('operation', '開始待ちを終了して再生')
      beginPlayback(0)
    }
  }, [beginPlayback, countdown, log])

  const loadTrack = useCallback(
    (
      album: Album,
      track: Track,
      token: string,
      queueEntryId: string | null,
      {
        reserved,
        delay = startDelayEnabled ? startDelay : 0,
        autoplay = true,
        albumTrackIds,
      }: {
        reserved?: { kind: ReservationKind; resumeAfter: PlaybackAnchor }
        delay?: number
        autoplay?: boolean
        albumTrackIds?: ReadonlySet<number>
      } = {},
    ) => {
      const audio = audioRef.current
      if (!audio) return
      if (track.missing) {
        onError(
          'この音源ファイルが見つかりません。保存先を確認して再読み込みしてください。',
        )
        return
      }
      if (selectionRef.current && (!audio.paused || countdown.pending))
        log('stop', '別の曲を選択')
      countdown.cancel()
      ++playbackVersion.current
      completion.cancel()
      const next = {
        album,
        track,
        token,
        queueEntryId,
        albumTrackIds,
        reservationKind: reserved?.kind ?? null,
        resumeAfter: reserved?.resumeAfter ?? null,
      }
      audio.pause()
      fade.cancel()
      setFadeCompleted(false)
      audibleHistory.current = { played: false, logged: false }
      setPlaying(false)
      restartDelay.current = true
      selectionRef.current = next
      setSelection(next)
      setPosition(0)
      setDuration(track.duration ?? 0)
      audio.src = mediaUrl(token, 'track', track.id)
      audio.currentTime = 0
      audio.playbackRate = audio.defaultPlaybackRate
      audio.preservesPitch = preservePitchRef.current
      log('select', autoplay ? '再生を要求' : '選択のみ（再生待ち）')
      if (autoplay) beginPlayback(delay)
    },
    [
      onError,
      beginPlayback,
      startDelay,
      startDelayEnabled,
      countdown,
      fade,
      completion,
      log,
    ],
  )

  const playTrack = useCallback(
    (
      album: Album,
      track: Track,
      token: string,
      albumTrackIds?: ReadonlySet<number>,
    ) => {
      if (track.missing) {
        onError('この音源ファイルが見つかりません。')
        return
      }
      setPlaylistRun(null)
      setReservation(null)
      loadTrack(album, track, token, null, { albumTrackIds })
    },
    [loadTrack, onError, setReservation],
  )

  const playPlaylist = useCallback(
    (playlist: Playlist, entryId?: string, autoplay = true) => {
      if (!library) return
      const entries = resolveEntries(library, playlist.entries)
      const entry = entryId
        ? entries.find((item) => item.id === entryId)
        : entries.find((item) => !item.track.missing)
      if (!entry || entry.track.missing)
        throw new Error('このプレイリストに再生できる音源が見つかりません。')
      setPlaylistRun({ token: library.token, entries: playlist.entries })
      setPlaybackMode('continuous')
      setReservation(null)
      loadTrack(entry.album, entry.track, entry.token, entry.id, { autoplay })
    },
    [library, loadTrack, setReservation],
  )

  const selectTrack = useCallback(
    (
      album: Album,
      track: Track,
      token: string,
      albumTrackIds?: ReadonlySet<number>,
    ) => {
      if (!selectOnly) {
        playTrack(album, track, token, albumTrackIds)
        return
      }
      if (track.missing) {
        onError('この音源ファイルが見つかりません。')
        return
      }
      setPlaylistRun(null)
      setReservation(null)
      loadTrack(album, track, token, null, { autoplay: false, albumTrackIds })
    },
    [selectOnly, playTrack, onError, setReservation, loadTrack],
  )

  const reserveTrack = useCallback(
    (
      album: Album,
      track: Track,
      token: string,
      kind: ReservationKind,
    ): boolean => {
      const current = selectionRef.current
      if (!current || current.token !== token) {
        onError('曲を再生してから予約してください。')
        return false
      }
      if (track.missing) {
        onError('この音源ファイルが見つかりません。')
        return false
      }
      if (current.albumTrackIds && !current.albumTrackIds.has(track.id)) {
        onError('絞り込んだ再生範囲の曲を予約してください。')
        return false
      }
      setReservation({
        album,
        track,
        token,
        queueEntryId: null,
        kind,
        unavailable: false,
      })
      log(
        'reservation',
        `${kind === 'final' ? '最後の曲' : '次に再生'}: ${track.title} / ${album.title}`,
      )
      return true
    },
    [onError, setReservation, log],
  )

  const cancelReservation = useCallback(() => {
    if (reservationRef.current) log('reservation', '再生予約を取り消し')
    setReservation(null)
  }, [setReservation, log])
  const cancelFinishAfter = useCallback(() => {
    const current = selectionRef.current
    if (current?.reservationKind !== 'final') return
    const updated = { ...current, reservationKind: 'next' as const }
    selectionRef.current = updated
    setSelection(updated)
    log('reservation', 'この曲で終了を取り消し')
  }, [log])

  const toggle = useCallback(() => {
    const audio = audioRef.current
    if (!audio || !selectionRef.current) return
    if (countdown.pending) {
      ++playbackVersion.current
      log('stop', '開始待ちを中止')
      countdown.cancel()
      return
    }
    if (audio.paused) {
      beginPlayback(
        (restartDelay.current || fade.settling) && startDelayEnabled
          ? startDelay
          : 0,
      )
    } else {
      const version = ++playbackVersion.current
      log('pause')
      audibleHistory.current.logged = false
      fade.pause()
      // pause() can finish a fade at the deadline and start a newer selection.
      if (version === playbackVersion.current) audio.pause()
    }
  }, [beginPlayback, startDelay, startDelayEnabled, countdown, fade, log])

  const stop = useCallback(() => {
    if (selectionRef.current && !audioRef.current?.ended)
      log('stop', countdown.pending ? '開始待ちを中止' : '')
    audibleHistory.current = { played: false, logged: false }
    completion.cancel()
    ++playbackVersion.current
    countdown.cancel()
    restartDelay.current = true
    const audio = audioRef.current
    audio?.pause()
    fade.cancel()
    if (audio) {
      audio.currentTime = 0
    }
    setFadeCompleted(false)
    setPosition(0)
    setPlaying(false)
  }, [countdown, fade, log, completion])

  const clear = useCallback(() => {
    stop()
    selectionRef.current = null
    setReservation(null)
    setPlaylistRun(null)
    setSelection(null)
    setDuration(0)
    const audio = audioRef.current
    if (audio) {
      audio.removeAttribute('src')
      audio.load()
    }
  }, [stop, setReservation])

  const playReserved = useCallback(
    (
      current: PlayingSelection,
      delay = startDelayEnabled ? startDelay : 0,
      autoplay = true,
    ): boolean => {
      const pending = reservationRef.current
      if (!pending) return false
      setReservation(null)
      const target = refreshReservation(pending, library)
      if (!target || target.unavailable) {
        onError(
          '予約した音源が削除されたか、見つからないため停止しました。予約を選び直してください。',
        )
        return true
      }
      loadTrack(target.album, target.track, target.token, null, {
        reserved: {
          kind: target.kind,
          resumeAfter: current.resumeAfter ?? {
            albumId: current.album.id,
            trackId: current.track.id,
            queueEntryId: current.queueEntryId,
            albumTrackIds: current.albumTrackIds,
          },
        },
        albumTrackIds: current.albumTrackIds,
        delay,
        autoplay,
      })
      return true
    },
    [
      library,
      loadTrack,
      onError,
      setReservation,
      startDelay,
      startDelayEnabled,
    ],
  )

  useEffect(() => {
    onEndedRef.current = (reason) => {
      if (fade.settling) return
      if (!completion.finish()) return
      log(
        'ended',
        reason === 'fade' ? 'フェードアウト完了' : '',
        AUTOMATIC_ACTOR,
      )
      const gap = trackGapEnabled ? trackGap : 0
      const current = selectionRef.current
      stop()
      setFadeCompleted(reason === 'fade')
      if (!current) return
      if (playReserved(current, gap)) return
      const next = nextUnreservedTrack(
        current,
        library,
        queueRef.current,
        playbackMode,
      )
      if (next)
        loadTrack(next.album, next.track, next.token, next.queueEntryId, {
          reserved:
            next.reservationKind && next.resumeAfter
              ? { kind: next.reservationKind, resumeAfter: next.resumeAfter }
              : undefined,
          delay: gap,
          albumTrackIds: next.albumTrackIds,
        })
    }
  }, [
    playbackMode,
    loadTrack,
    stop,
    playReserved,
    library,
    trackGap,
    trackGapEnabled,
    completion,
    log,
    fade,
  ])

  useEffect(() => {
    const pending = reservationRef.current
    if (pending) setReservation(refreshReservation(pending, library))
  }, [library, setReservation])

  useEffect(() => {
    const current = selectionRef.current
    if (!current) return
    if (current.token !== library?.token) {
      clear()
      return
    }
    const album = library.albums.find((item) => item.id === current.album.id)
    const track = album?.tracks.find((item) => item.id === current.track.id)
    if (
      !album ||
      !track ||
      (current.queueEntryId &&
        !queue.some((entry) => entry.id === current.queueEntryId))
    ) {
      clear()
      return
    }
    const updated = { ...current, album, track }
    selectionRef.current = updated
    setSelection(updated)
    if (track.missing && countdown.pending) {
      stop()
      onError('この音源ファイルが見つからないため、開始待ちを中止しました。')
    }
  }, [library, queue, clear, countdown, stop, onError])

  function albumStep(direction: -1 | 1): Track | null {
    if (!selection) return null
    const tracks = albumPlaybackTracks(
      selection.album.tracks,
      selection.albumTrackIds,
    )
    const index = tracks.findIndex((track) => track.id === selection.track.id)
    for (
      let next = index + direction;
      next >= 0 && next < tracks.length;
      next += direction
    )
      if (!tracks[next].missing) return tracks[next]
    return null
  }

  const canPrevious = Boolean(
    selection?.resumeAfter
      ? resolveAnchor(library, selection.resumeAfter, queue)
      : selection?.queueEntryId
        ? adjacentQueueEntry(queue, selection.queueEntryId, -1)
        : albumStep(-1),
  )
  const canNext = Boolean(
    selection &&
    (reservation ||
      (selection.reservationKind === 'final'
        ? null
        : selection.resumeAfter
          ? nextAfterReservation(
              library,
              selection.resumeAfter,
              'continuous',
              queue,
            )
          : selection.queueEntryId
            ? adjacentQueueEntry(queue, selection.queueEntryId, 1)
            : albumStep(1))),
  )

  function step(direction: -1 | 1) {
    const current = selectionRef.current
    if (!current) return
    const autoplay =
      Boolean(audioRef.current && !audioRef.current.paused) ||
      countdown.pending ||
      fade.settling
    log('operation', direction === 1 ? '次の曲へ移動' : '前の曲へ移動')
    if (direction === 1 && reservationRef.current) {
      stop()
      playReserved(current, undefined, autoplay)
      return
    }
    if (current.resumeAfter) {
      if (direction === 1 && current.reservationKind === 'final') return
      const next =
        direction === -1
          ? resolveAnchor(library, current.resumeAfter, queue)
          : nextAfterReservation(
              library,
              current.resumeAfter,
              'continuous',
              queue,
            )
      if (next) {
        setReservation(null)
        loadTrack(next.album, next.track, next.token, next.queueEntryId, {
          autoplay,
          albumTrackIds: next.albumTrackIds,
        })
      }
      return
    }
    setReservation(null)
    if (current.queueEntryId) {
      const next = adjacentQueueEntry(
        queueRef.current,
        current.queueEntryId,
        direction,
      )
      if (next) {
        loadTrack(next.album, next.track, next.token, next.id, { autoplay })
      }
      return
    }
    const next = albumStep(direction)
    if (next) {
      loadTrack(current.album, next, current.token, null, {
        autoplay,
        albumTrackIds: current.albumTrackIds,
      })
    }
  }

  function seek(value: number) {
    if (!audioRef.current || !Number.isFinite(value) || !duration) return
    audioRef.current.currentTime = Math.max(0, Math.min(duration, value))
    setPosition(audioRef.current.currentTime)
    log('seek', `${audioRef.current.currentTime.toFixed(1)}秒へ移動`)
  }
  function seekBy(direction: -1 | 1) {
    const audio = audioRef.current
    if (
      !audio ||
      !selectionRef.current ||
      countdown.pending ||
      !Number.isFinite(duration) ||
      duration <= 0
    )
      return
    seek(audio.currentTime + direction * SEEK_STEP_SECONDS)
  }

  function setSpeed(value: number) {
    if (Number.isFinite(value)) {
      const next = normalizeSpeed(value)
      if (next !== speed) log('speed', `${next}%`, undefined, next)
      setSpeedState(next)
    }
  }
  function adjustSpeed(direction: -1 | 1) {
    const next = normalizeSpeed(speed + direction * SPEED_STEP)
    if (next !== speed) log('speed', `${next}%`, undefined, next)
    setSpeedState((current) => normalizeSpeed(current + direction * SPEED_STEP))
  }

  const restore = useCallback(
    (preferences: Preferences) => {
      setSpeedState(normalizeSpeed(preferences.speed))
      applyPitchPreservation(preferences.preservePitch)
      setVolume(preferences.volume)
      setPlaybackMode(preferences.playbackMode)
      setStartDelay(normalizePlaybackDelay(preferences.startDelay))
      setTrackGap(normalizePlaybackDelay(preferences.trackGap))
      setStartDelayEnabled(preferences.startDelayEnabled)
      setTrackGapEnabled(preferences.trackGapEnabled)
      setSelectOnly(preferences.selectOnly)
      setFadeOutEnabled(preferences.fadeOutEnabled)
      setFadeOutAfter(normalizeFadeOutAfter(preferences.fadeOutAfter))
      fadeSettings.current = {
        enabled: preferences.fadeOutEnabled,
        after: normalizeFadeOutAfter(preferences.fadeOutAfter),
      }
    },
    [applyPitchPreservation],
  )

  return {
    selection,
    playing,
    position,
    duration,
    speed,
    preservePitch,
    volume,
    muted,
    playbackMode,
    startDelay,
    trackGap,
    startDelayEnabled,
    trackGapEnabled,
    selectOnly,
    fadeOutEnabled,
    fadeOutAfter,
    fadeState,
    fadeCompleted,
    waiting,
    startNow,
    setSettings: (settings: PlaybackSettings) => {
      applyPitchPreservation(settings.preservePitch)
      log(
        'settings',
        `選択のみ:${settings.selectOnly ? 'オン' : 'オフ'} / 開始待ち:${settings.startDelayEnabled ? settings.startDelay : 0}秒 / 曲間:${settings.trackGapEnabled ? settings.trackGap : 0}秒 / フェード:${settings.fadeOutEnabled ? settings.fadeOutAfter + '秒' : 'オフ'} / 音程をキープ:${settings.preservePitch ? 'オン' : 'オフ'}`,
      )
      setStartDelay(normalizePlaybackDelay(settings.startDelay))
      setTrackGap(normalizePlaybackDelay(settings.trackGap))
      setStartDelayEnabled(settings.startDelayEnabled)
      setTrackGapEnabled(settings.trackGapEnabled)
      setSelectOnly(settings.selectOnly)
      const after = normalizeFadeOutAfter(settings.fadeOutAfter)
      setFadeOutEnabled(settings.fadeOutEnabled)
      setFadeOutAfter(after)
      fadeSettings.current = { enabled: settings.fadeOutEnabled, after }
      if (!settings.fadeOutEnabled) fade.cancel()
    },
    setPlaybackMode: (mode: PlaybackMode) => {
      if (mode !== playbackMode) {
        log(
          'settings',
          `再生モード: ${{ single: '1曲で停止', continuous: '連続再生', 'repeat-track': '1曲ループ', 'repeat-album': '全体ループ' }[mode]}`,
        )
      }
      setPlaybackMode(mode)
    },
    playPlaylist,
    reservation,
    nextPlayback,
    reserveTrack,
    cancelReservation,
    cancelFinishAfter,
    canPrevious,
    canNext,
    playTrack,
    selectTrack,
    toggle,
    stop,
    clear,
    step,
    seek,
    seekBy,
    setSpeed,
    adjustSpeed,
    setVolume: (value: number) => {
      if (value !== volume)
        log('operation', `音量: ${Math.round(value * 100)}%`)
      setVolume(value)
    },
    setMuted: (value: boolean) => {
      if (value !== muted) log('operation', value ? 'ミュート' : 'ミュート解除')
      setMuted(value)
    },
    restore,
  }
}

export type PlayerState = ReturnType<typeof usePlayer>
