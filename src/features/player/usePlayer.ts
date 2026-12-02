import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  Album,
  LibrarySnapshot,
  Preferences,
  Track,
} from '../../../shared/types'
import { mediaUrl } from '../../../shared/types'
import {
  nextTrackAfterEnd,
  normalizeSpeed,
  normalizePlaybackDelay,
  normalizeFadeOutAfter,
  DEFAULT_FADE_OUT_AFTER,
  SEEK_STEP_SECONDS,
} from '../../../shared/playback'
import { PlaybackCountdown, type CountdownState } from './countdown'
import { TimedFade, type TimedFadeState } from './timedFade'
import type { PlaybackMode, PlaybackSettings } from '../../../shared/playback'
import {
  adjacentQueueEntry,
  nextQueueEntry,
  resolveQueue,
} from '../../../shared/queue'
import type { ResolvedQueueEntry } from '../../../shared/queue'
import {
  nextAfterReservation,
  refreshReservation,
  resolveAnchor,
} from '../../../shared/reservations'
import type {
  PlaybackAnchor,
  PlaybackReservation,
  ReservationKind,
} from '../../../shared/reservations'

export interface PlayingSelection {
  album: Album
  track: Track
  token: string
  queueEntryId: string | null
  reservationKind: ReservationKind | null
  resumeAfter: PlaybackAnchor | null
}

export function usePlayer(
  onError: (message: string) => void,
  library: LibrarySnapshot | null,
) {
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const selectionRef = useRef<PlayingSelection | null>(null)
  const playbackVersion = useRef(0)
  const onEndedRef = useRef<() => void>(() => {})
  const [selection, setSelection] = useState<PlayingSelection | null>(null)
  const [playing, setPlaying] = useState(false)
  const [position, setPosition] = useState(0)
  const [duration, setDuration] = useState(0)
  const [speed, setSpeedState] = useState(100)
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
  const finishFadeRef = useRef<() => void>(() => {})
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
        () => finishFadeRef.current(),
      ),
  )
  const [waiting, setWaiting] = useState<CountdownState | null>(null)
  const [countdown] = useState(() => new PlaybackCountdown(setWaiting))
  const restartDelay = useRef(true)
  const invalidatePlayback = useCallback(() => {
    ++playbackVersion.current
    countdown.cancel()
  }, [countdown])
  const [reservation, setReservationState] =
    useState<PlaybackReservation | null>(null)
  const reservationRef = useRef<PlaybackReservation | null>(null)
  const setReservation = useCallback((value: PlaybackReservation | null) => {
    reservationRef.current = value
    setReservationState(value)
  }, [])
  const queue = useMemo(() => resolveQueue(library), [library])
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
    audio.preservesPitch = true
    audioRef.current = audio
    const updateTime = () => setPosition(audio.currentTime)
    const updateDuration = () =>
      setDuration(Number.isFinite(audio.duration) ? audio.duration : 0)
    const play = () => setPlaying(true)
    const audible = () => {
      if (!audio.paused && audio.readyState >= 2) fade.resume()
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
      if (fade.pause()) finishFadeRef.current()
      else onEndedRef.current()
    }
    const error = () => {
      if (!selectionRef.current) return
      invalidatePlayback()
      audio.pause()
      fade.cancel()
      setPlaying(false)
      onError(
        '音源を再生できません。ファイルの保存先・形式を確認し、ライブラリを再読み込みしてください。',
      )
    }
    audio.addEventListener('timeupdate', updateTime)
    audio.addEventListener('durationchange', updateDuration)
    audio.addEventListener('play', play)
    audio.addEventListener('playing', audible)
    audio.addEventListener('waiting', buffering)
    audio.addEventListener('seeking', buffering)
    audio.addEventListener('seeked', audible)
    audio.addEventListener('pause', pause)
    audio.addEventListener('ended', ended)
    audio.addEventListener('error', error)
    return () => {
      invalidatePlayback()
      audio.pause()
      fade.cancel()
      audio.removeAttribute('src')
      audio.removeEventListener('timeupdate', updateTime)
      audio.removeEventListener('durationchange', updateDuration)
      audio.removeEventListener('play', play)
      audio.removeEventListener('playing', audible)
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
  }, [onError, invalidatePlayback, fade])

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
      audioRef.current?.pause()
      fade.cancel()
      onError('再生を開始できませんでした。音源ファイルを確認してください。')
    },
    [onError, fade],
  )

  const beginPlayback = useCallback(
    (delay: number) => {
      countdown.cancel()
      const audio = audioRef.current
      if (!audio || !selectionRef.current) return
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
        void audio
          .play()
          .catch((error: unknown) => reportPlayError(error, version))
      })
    },
    [countdown, onError, reportPlayError, fade],
  )

  const startNow = useCallback(() => {
    if (countdown.pending) beginPlayback(0)
  }, [beginPlayback, countdown])

  const loadTrack = useCallback(
    (
      album: Album,
      track: Track,
      token: string,
      queueEntryId: string | null,
      reserved?: { kind: ReservationKind; resumeAfter: PlaybackAnchor },
      delay = startDelayEnabled ? startDelay : 0,
      autoplay = true,
    ) => {
      const audio = audioRef.current
      if (!audio) return
      if (track.missing) {
        onError(
          'この音源ファイルが見つかりません。保存先を確認して再読み込みしてください。',
        )
        return
      }
      countdown.cancel()
      ++playbackVersion.current
      const next = {
        album,
        track,
        token,
        queueEntryId,
        reservationKind: reserved?.kind ?? null,
        resumeAfter: reserved?.resumeAfter ?? null,
      }
      audio.pause()
      fade.cancel()
      setFadeCompleted(false)
      setPlaying(false)
      restartDelay.current = true
      selectionRef.current = next
      setSelection(next)
      setPosition(0)
      setDuration(track.duration ?? 0)
      audio.src = mediaUrl(token, 'track', track.id)
      audio.currentTime = 0
      audio.playbackRate = audio.defaultPlaybackRate
      audio.preservesPitch = true
      if (autoplay) beginPlayback(delay)
    },
    [onError, beginPlayback, startDelay, startDelayEnabled, countdown, fade],
  )

  const playTrack = useCallback(
    (album: Album, track: Track, token: string) => {
      if (track.missing) {
        onError('この音源ファイルが見つかりません。')
        return
      }
      setReservation(null)
      loadTrack(album, track, token, null)
    },
    [loadTrack, onError, setReservation],
  )

  const playQueue = useCallback(
    (entryId?: string, autoplay = true) => {
      const entry = entryId
        ? queueRef.current.find((item) => item.id === entryId)
        : queueRef.current.find((item) => !item.track.missing)
      if (!entry) {
        onError('再生できる曲がキューにありません。')
        return
      }
      if (entry.track.missing) {
        onError('この音源ファイルが見つかりません。')
        return
      }
      setPlaybackMode('continuous')
      setReservation(null)
      loadTrack(
        entry.album,
        entry.track,
        entry.token,
        entry.id,
        undefined,
        undefined,
        autoplay,
      )
    },
    [loadTrack, onError, setReservation],
  )

  const selectTrack = useCallback(
    (album: Album, track: Track, token: string) => {
      if (!selectOnly) {
        playTrack(album, track, token)
        return
      }
      if (track.missing) {
        onError('この音源ファイルが見つかりません。')
        return
      }
      setReservation(null)
      loadTrack(album, track, token, null, undefined, undefined, false)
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
      setReservation({
        album,
        track,
        token,
        queueEntryId: null,
        kind,
        unavailable: false,
      })
      return true
    },
    [onError, setReservation],
  )

  const cancelReservation = useCallback(
    () => setReservation(null),
    [setReservation],
  )
  const cancelFinishAfter = useCallback(() => {
    const current = selectionRef.current
    if (current?.reservationKind !== 'final') return
    const updated = { ...current, reservationKind: 'next' as const }
    selectionRef.current = updated
    setSelection(updated)
  }, [])

  const toggle = useCallback(() => {
    const audio = audioRef.current
    if (!audio || !selectionRef.current) return
    if (countdown.pending) {
      ++playbackVersion.current
      countdown.cancel()
      return
    }
    if (audio.paused) {
      beginPlayback(restartDelay.current && startDelayEnabled ? startDelay : 0)
    } else {
      ++playbackVersion.current
      fade.pause()
      audio.pause()
    }
  }, [beginPlayback, startDelay, startDelayEnabled, countdown, fade])

  const stop = useCallback(() => {
    ++playbackVersion.current
    countdown.cancel()
    restartDelay.current = true
    const audio = audioRef.current
    if (audio) {
      audio.pause()
      audio.currentTime = 0
    }
    fade.cancel()
    setFadeCompleted(false)
    setPosition(0)
    setPlaying(false)
  }, [countdown, fade])

  useEffect(() => {
    finishFadeRef.current = () => {
      stop()
      setReservation(null)
      setFadeCompleted(true)
    }
  }, [stop, setReservation])

  const clear = useCallback(() => {
    stop()
    selectionRef.current = null
    setReservation(null)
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
      loadTrack(
        target.album,
        target.track,
        target.token,
        null,
        {
          kind: target.kind,
          resumeAfter: current.resumeAfter ?? {
            albumId: current.album.id,
            trackId: current.track.id,
            queueEntryId: current.queueEntryId,
          },
        },
        delay,
      )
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
    onEndedRef.current = () => {
      const gap = trackGapEnabled ? trackGap : 0
      const current = selectionRef.current
      stop()
      if (!current) return
      if (playReserved(current, gap)) return
      if (current.reservationKind === 'final') return
      if (current.reservationKind === 'next' && current.resumeAfter) {
        if (playbackMode === 'repeat-track') {
          loadTrack(
            current.album,
            current.track,
            current.token,
            null,
            { kind: 'next', resumeAfter: current.resumeAfter },
            gap,
          )
          return
        }
        const next = nextAfterReservation(
          library,
          current.resumeAfter,
          playbackMode,
        )
        if (next)
          loadTrack(
            next.album,
            next.track,
            next.token,
            next.queueEntryId,
            undefined,
            gap,
          )
        return
      }
      if (current.queueEntryId) {
        const next = nextQueueEntry(
          queueRef.current,
          current.queueEntryId,
          playbackMode,
        )
        if (next)
          loadTrack(next.album, next.track, next.token, next.id, undefined, gap)
        return
      }
      const next = nextTrackAfterEnd(
        current.album.tracks,
        current.track.id,
        playbackMode,
      )
      if (next)
        loadTrack(current.album, next, current.token, null, undefined, gap)
    }
  }, [
    playbackMode,
    loadTrack,
    stop,
    playReserved,
    library,
    trackGap,
    trackGapEnabled,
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
    const index = selection.album.tracks.findIndex(
      (track) => track.id === selection.track.id,
    )
    for (
      let next = index + direction;
      next >= 0 && next < selection.album.tracks.length;
      next += direction
    )
      if (!selection.album.tracks[next].missing)
        return selection.album.tracks[next]
    return null
  }

  const canPrevious = Boolean(
    selection?.resumeAfter
      ? resolveAnchor(library, selection.resumeAfter)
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
          ? nextAfterReservation(library, selection.resumeAfter, 'continuous')
          : selection.queueEntryId
            ? adjacentQueueEntry(queue, selection.queueEntryId, 1)
            : albumStep(1))),
  )

  function step(direction: -1 | 1) {
    const current = selectionRef.current
    if (!current) return
    if (direction === 1 && reservationRef.current) {
      stop()
      playReserved(current)
      return
    }
    if (current.resumeAfter) {
      if (direction === 1 && current.reservationKind === 'final') return
      const next =
        direction === -1
          ? resolveAnchor(library, current.resumeAfter)
          : nextAfterReservation(library, current.resumeAfter, 'continuous')
      if (next) {
        setReservation(null)
        loadTrack(next.album, next.track, next.token, next.queueEntryId)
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
      if (next) loadTrack(next.album, next.track, next.token, next.id)
      return
    }
    const next = albumStep(direction)
    if (next) playTrack(current.album, next, current.token)
  }

  function seek(value: number) {
    if (!audioRef.current || !Number.isFinite(value) || !duration) return
    audioRef.current.currentTime = Math.max(0, Math.min(duration, value))
    setPosition(audioRef.current.currentTime)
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
    if (Number.isFinite(value)) setSpeedState(normalizeSpeed(value))
  }
  function adjustSpeed(direction: -1 | 1) {
    setSpeedState((current) => normalizeSpeed(current + direction * 5))
  }

  const restore = useCallback((preferences: Preferences) => {
    setSpeedState(normalizeSpeed(preferences.speed))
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
  }, [])

  return {
    selection,
    playing,
    position,
    duration,
    speed,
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
    setPlaybackMode,
    queue,
    playQueue,
    reservation,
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
    setVolume,
    setMuted,
    restore,
  }
}

export type PlayerState = ReturnType<typeof usePlayer>
