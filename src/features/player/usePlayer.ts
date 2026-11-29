import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  Album,
  LibrarySnapshot,
  Preferences,
  Track,
} from '../../../shared/types'
import { mediaUrl } from '../../../shared/types'
import { nextTrackAfterEnd, normalizeSpeed } from '../../../shared/playback'
import type { PlaybackMode } from '../../../shared/playback'

export interface PlayingSelection {
  album: Album
  track: Track
  token: string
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

  const playTrack = useCallback(
    (album: Album, track: Track, token: string) => {
      const audio = audioRef.current
      if (!audio) return
      if (track.missing) {
        onError(
          'この音源ファイルが見つかりません。保存先を確認して再読み込みしてください。',
        )
        return
      }
      const version = ++playbackVersion.current
      const next = { album, track, token }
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
      const next = nextTrackAfterEnd(
        current.album.tracks,
        current.track.id,
        playbackMode,
      )
      if (next) playTrack(current.album, next, current.token)
    }
  }, [playbackMode, playTrack, stop])

  useEffect(() => {
    const current = selectionRef.current
    if (!current || current.token !== library?.token) return
    const album = library.albums.find((item) => item.id === current.album.id)
    const track = album?.tracks.find((item) => item.id === current.track.id)
    if (!album || !track) {
      clear()
      return
    }
    const updated = { ...current, album, track }
    selectionRef.current = updated
    setSelection(updated)
  }, [library, clear])

  function step(direction: -1 | 1) {
    const current = selectionRef.current
    if (!current) return
    const index = current.album.tracks.findIndex(
      (t) => t.id === current.track.id,
    )
    const next = current.album.tracks[index + direction]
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
