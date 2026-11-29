import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  Album,
  LibrarySnapshot,
  Preferences,
  Track,
} from '../../../shared/types'
import { mediaUrl } from '../../../shared/types'
import { nextTrackAfterEnd, normalizeSpeed } from '../../../shared/playback'
import type { PlaybackMode } from '../../../shared/playback'
import {
  adjacentQueueEntry,
  nextQueueEntry,
  resolveQueue,
} from '../../../shared/queue'
import type { ResolvedQueueEntry } from '../../../shared/queue'

export interface PlayingSelection {
  album: Album
  track: Track
  token: string
  queueEntryId: string | null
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
    const pause = () => {
      setPlaying(false)
      setPosition(audio.currentTime)
    }
    const ended = () => onEndedRef.current()
    const error = () => {
      if (!selectionRef.current) return
      setPlaying(false)
      onError(
        '音源を再生できません。ファイルの保存先・形式を確認し、ライブラリを再読み込みしてください。',
      )
    }
    audio.addEventListener('timeupdate', updateTime)
    audio.addEventListener('durationchange', updateDuration)
    audio.addEventListener('play', play)
    audio.addEventListener('pause', pause)
    audio.addEventListener('ended', ended)
    audio.addEventListener('error', error)
    return () => {
      audio.pause()
      audio.removeAttribute('src')
      audio.removeEventListener('timeupdate', updateTime)
      audio.removeEventListener('durationchange', updateDuration)
      audio.removeEventListener('play', play)
      audio.removeEventListener('pause', pause)
      audio.removeEventListener('ended', ended)
      audio.removeEventListener('error', error)
      audio.load()
      audio.remove()
      audioRef.current = null
    }
  }, [onError])

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.defaultPlaybackRate = speed / 100
      audioRef.current.playbackRate = speed / 100
    }
  }, [speed])
  useEffect(() => {
    if (audioRef.current) audioRef.current.volume = volume
  }, [volume])
  useEffect(() => {
    if (audioRef.current) audioRef.current.muted = muted
  }, [muted])

  const reportPlayError = useCallback(
    (error: unknown, version: number) => {
      if (version !== playbackVersion.current) return
      if (error instanceof DOMException && error.name === 'AbortError') return
      onError('再生を開始できませんでした。音源ファイルを確認してください。')
    },
    [onError],
  )

  const loadTrack = useCallback(
    (
      album: Album,
      track: Track,
      token: string,
      queueEntryId: string | null,
    ) => {
      const audio = audioRef.current
      if (!audio) return
      if (track.missing) {
        onError(
          'この音源ファイルが見つかりません。保存先を確認して再読み込みしてください。',
        )
        return
      }
      const version = ++playbackVersion.current
      const next = { album, track, token, queueEntryId }
      audio.pause()
      selectionRef.current = next
      setSelection(next)
      setPosition(0)
      setDuration(track.duration ?? 0)
      audio.src = mediaUrl(token, 'track', track.id)
      audio.currentTime = 0
      audio.playbackRate = audio.defaultPlaybackRate
      audio.preservesPitch = true
      void audio
        .play()
        .catch((error: unknown) => reportPlayError(error, version))
    },
    [onError, reportPlayError],
  )

  const playTrack = useCallback(
    (album: Album, track: Track, token: string) => {
      loadTrack(album, track, token, null)
    },
    [loadTrack],
  )

  const playQueue = useCallback(
    (entryId?: string) => {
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
      loadTrack(entry.album, entry.track, entry.token, entry.id)
    },
    [loadTrack, onError],
  )

  const toggle = useCallback(() => {
    const audio = audioRef.current
    if (!audio || !selectionRef.current) return
    if (audio.paused) {
      const version = ++playbackVersion.current
      void audio
        .play()
        .catch((error: unknown) => reportPlayError(error, version))
    } else {
      ++playbackVersion.current
      audio.pause()
    }
  }, [reportPlayError])

  const stop = useCallback(() => {
    ++playbackVersion.current
    const audio = audioRef.current
    if (audio) {
      audio.pause()
      audio.currentTime = 0
    }
    setPosition(0)
    setPlaying(false)
  }, [])

  const clear = useCallback(() => {
    stop()
    selectionRef.current = null
    setSelection(null)
    setDuration(0)
    const audio = audioRef.current
    if (audio) {
      audio.removeAttribute('src')
      audio.load()
    }
  }, [stop])

  useEffect(() => {
    onEndedRef.current = () => {
      const current = selectionRef.current
      stop()
      if (!current) return
      if (current.queueEntryId) {
        const next = nextQueueEntry(
          queueRef.current,
          current.queueEntryId,
          playbackMode,
        )
        if (next) loadTrack(next.album, next.track, next.token, next.id)
        return
      }
      const next = nextTrackAfterEnd(
        current.album.tracks,
        current.track.id,
        playbackMode,
      )
      if (next) playTrack(current.album, next, current.token)
    }
  }, [playbackMode, playTrack, loadTrack, stop])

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
  }, [library, queue, clear])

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
    selection?.queueEntryId
      ? adjacentQueueEntry(queue, selection.queueEntryId, -1)
      : albumStep(-1),
  )
  const canNext = Boolean(
    selection?.queueEntryId
      ? adjacentQueueEntry(queue, selection.queueEntryId, 1)
      : albumStep(1),
  )

  function step(direction: -1 | 1) {
    const current = selectionRef.current
    if (!current) return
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

  function setSpeed(value: number) {
    if (Number.isFinite(value)) setSpeedState(normalizeSpeed(value))
  }

  const restore = useCallback((preferences: Preferences) => {
    setSpeedState(normalizeSpeed(preferences.speed))
    setVolume(preferences.volume)
    setPlaybackMode(preferences.playbackMode)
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
    setPlaybackMode,
    queue,
    playQueue,
    canPrevious,
    canNext,
    playTrack,
    toggle,
    stop,
    clear,
    step,
    seek,
    setSpeed,
    setVolume,
    setMuted,
    restore,
  }
}

export type PlayerState = ReturnType<typeof usePlayer>
