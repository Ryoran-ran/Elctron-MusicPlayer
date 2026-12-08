import { useEffect, useRef, useState } from 'react'
import {
  EMPTY_REMOTE_STATUS,
  type RemotePlayback,
  type RemoteRequest,
} from '../../../shared/remote'
import type { LibrarySnapshot } from '../../../shared/types'
import type { PlayerState } from './usePlayer'
import {
  moveQueueEntry,
  reorderQueueEntry,
  type QueueEntry,
} from '../../../shared/queue'
import { errorMessage } from '../../utils/errors'
import { recordHistory, withHistoryActor } from './history'

export function useRemoteHost(
  player: PlayerState,
  library: LibrarySnapshot | null,
  ready: boolean,
  busy: boolean,
  playPlaylist: (
    id: number,
    entryId: string,
    autoplay?: boolean,
  ) => Promise<void>,
  saveQueue: (entries: QueueEntry[]) => Promise<void>,
) {
  const [status, setStatus] = useState(EMPTY_REMOTE_STATUS)
  const statusRef = useRef(status)
  const latest = useRef({
    player,
    library,
    ready,
    busy,
    playPlaylist,
    saveQueue,
  })
  latest.current = { player, library, ready, busy, playPlaylist, saveQueue }

  useEffect(() => {
    const api = window.libraryApi
    if (!api?.onRemoteStatus || !api.onRemoteCommand) return
    let active = true
    let received = false
    const offStatus = api.onRemoteStatus((state) => {
      received = true
      statusRef.current = state
      if (active) setStatus(state)
    })
    void api
      .getRemoteStatus()
      .then((state) => {
        if (active && !received) {
          statusRef.current = state
          setStatus(state)
        }
      })
      .catch(() => {})
    const offCommand = api.onRemoteCommand((request) => {
      const actor = {
        kind: 'remote' as const,
        name: statusRef.current.controllerName ?? '登録端末',
      }
      void execute(request)
        .then(
          () => api.completeRemoteCommand({ id: request.id }),
          (error: unknown) => {
            recordHistory({
              kind: 'error',
              actor,
              track: null,
              position: null,
              speed: null,
              detail: `${request.command.type}: ${errorMessage(error)}`.slice(
                0,
                2000,
              ),
            })
            return api.completeRemoteCommand({
              id: request.id,
              error: errorMessage(error).slice(0, 1000),
            })
          },
        )
        .catch(() => {})
    })
    async function execute(request: RemoteRequest) {
      if (
        !active ||
        statusRef.current.controllerId !== request.controllerId ||
        !statusRef.current.controlled
      )
        throw new Error('接続が解除されました。')
      return withHistoryActor(
        {
          kind: 'remote',
          name: statusRef.current.controllerName ?? '登録端末',
        },
        () => executeAction(request),
      )
    }
    async function executeAction(request: RemoteRequest) {
      const {
        player: p,
        library: data,
        ready,
        busy,
        playPlaylist,
        saveQueue,
      } = latest.current
      if (!ready || busy || !data)
        throw new Error('PCの処理が終わるまでお待ちください。')
      const command = request.command
      if (
        command.type === 'playTrack' ||
        command.type === 'selectTrack' ||
        command.type === 'reserve'
      ) {
        const album = data.albums.find((album) =>
          album.tracks.some((track) => track.id === command.trackId),
        )
        const track = album?.tracks.find(
          (track) => track.id === command.trackId,
        )
        if (!album || !track || track.missing)
          throw new Error('この曲は再生できません。')
        if (command.type === 'reserve') {
          if (!p.reserveTrack(album, track, data.token, command.kind))
            throw new Error('曲を選択してから予約してください。')
        } else if (command.type === 'playTrack')
          p.playTrack(album, track, data.token)
        else p.selectTrack(album, track, data.token)
        return
      }
      switch (command.type) {
        case 'seekBy':
          if (!p.selection || p.waiting || p.duration <= 0)
            throw new Error('再生位置を読み込んでから操作してください。')
          p.seekBy(command.direction)
          break
        case 'reorderQueue':
          if (
            command.entryId === command.targetId ||
            !data.queue.some((entry) => entry.id === command.entryId) ||
            !data.queue.some((entry) => entry.id === command.targetId)
          )
            throw new Error(
              'キューが更新されています。移動する曲を確認してください。',
            )
          await saveQueue(
            reorderQueueEntry(
              data.queue,
              command.entryId,
              command.targetId,
              command.edge,
            ),
          )
          break
        case 'moveQueue': {
          const index = data.queue.findIndex(
            (entry) => entry.id === command.entryId,
          )
          if (
            index < 0 ||
            index + command.direction < 0 ||
            index + command.direction >= data.queue.length
          )
            throw new Error(
              'この曲は移動できません。キューを確認してください。',
            )
          await saveQueue(
            moveQueueEntry(data.queue, command.entryId, command.direction),
          )
          break
        }
        case 'removeQueue': {
          if (!data.queue.some((entry) => entry.id === command.entryId))
            throw new Error('この曲はすでにキューから外れています。')
          if (
            p.selection?.queueEntryId === command.entryId &&
            !command.stopCurrent
          )
            throw new Error(
              '選択中の曲です。もう一度操作し、停止を確認してください。',
            )
          await saveQueue(
            data.queue.filter((entry) => entry.id !== command.entryId),
          )
          break
        }
        case 'clearQueue':
          await saveQueue([])
          break
        case 'toggle':
          if (!p.selection) throw new Error('先に曲を選択してください。')
          p.toggle()
          break
        case 'stop':
          p.stop()
          break
        case 'startNow':
          p.startNow()
          break
        case 'step':
          if (command.direction === 1 ? !p.canNext : !p.canPrevious)
            throw new Error('移動できる曲がありません。')
          p.step(command.direction)
          break
        case 'speed':
          p.setSpeed(command.value)
          break
        case 'adjustSpeed':
          p.adjustSpeed(command.direction)
          break
        case 'volume':
          p.setVolume(command.value)
          break
        case 'muted':
          p.setMuted(command.value)
          break
        case 'mode':
          p.setPlaybackMode(command.value)
          break
        case 'settings':
          p.setSettings(command.value)
          p.setPlaybackMode(command.value.mode)
          break
        case 'seek':
          if (!p.selection || p.waiting || command.seconds > p.duration)
            throw new Error('この位置には移動できません。')
          p.seek(command.seconds)
          break
        case 'cancelReservation':
          p.cancelReservation()
          break
        case 'selectQueue':
        case 'playQueue':
          if (
            !p.queue.some(
              (entry) => entry.id === command.entryId && !entry.track.missing,
            )
          )
            throw new Error('このキューの曲は再生できません。')
          p.playQueue(
            command.entryId,
            command.type === 'playQueue' || !p.selectOnly,
          )
          break
        case 'selectPlaylist':
        case 'playPlaylist': {
          const playlist = data.playlists.find(
            (item) => item.id === command.playlistId,
          )
          const entry = playlist?.entries.find(
            (item) => item.id === command.entryId,
          )
          if (
            !entry ||
            !data.albums.some((album) =>
              album.tracks.some(
                (track) => track.id === entry.trackId && !track.missing,
              ),
            )
          )
            throw new Error('このプレイリストの曲は再生できません。')
          await playPlaylist(
            command.playlistId,
            command.entryId,
            command.type === 'playPlaylist' || !p.selectOnly,
          )
          break
        }
      }
    }
    return () => {
      active = false
      offStatus()
      offCommand()
    }
  }, [])

  function state(): RemotePlayback {
    const { player: p, library, ready, busy } = latest.current
    return {
      ready: ready && !!library && !busy,
      trackId: p.selection?.track.id ?? null,
      queueEntryId: p.selection?.queueEntryId ?? null,
      playing: p.playing,
      position: Math.max(0, p.position || 0),
      duration: Math.max(0, p.duration || 0),
      speed: p.speed,
      volume: p.volume,
      muted: p.muted,
      mode: p.playbackMode,
      canPrevious: p.canPrevious,
      canNext: p.canNext,
      selectOnly: p.selectOnly,
      settings: {
        mode: p.playbackMode,
        selectOnly: p.selectOnly,
        startDelay: p.startDelay,
        trackGap: p.trackGap,
        startDelayEnabled: p.startDelayEnabled,
        trackGapEnabled: p.trackGapEnabled,
        fadeOutEnabled: p.fadeOutEnabled,
        fadeOutAfter: p.fadeOutAfter,
      },
      waiting: p.waiting?.remaining ?? null,
      fading: p.fadeState?.phase === 'fading',
      fadeRemaining: p.fadeState?.remaining ?? null,
      reservation: p.reservation
        ? { trackId: p.reservation.track.id, kind: p.reservation.kind }
        : null,
      nextPlayback: p.nextPlayback
        ? { trackId: p.nextPlayback.track.id, final: p.nextPlayback.final }
        : null,
    }
  }
  useEffect(() => {
    if (!window.libraryApi?.publishRemotePlayback) return
    const publish = () => {
      void window.libraryApi.publishRemotePlayback(state()).catch(() => {})
    }
    publish()
    const timer = setInterval(publish, 250)
    return () => clearInterval(timer)
  }, [])
  useEffect(() => {
    if (window.libraryApi?.publishRemotePlayback)
      void window.libraryApi.publishRemotePlayback(state()).catch(() => {})
  }, [ready, busy])

  return { status }
}
