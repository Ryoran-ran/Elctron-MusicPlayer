import {
  useCallback,
  useMemo,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import {
  Play,
  Pause,
  Square,
  Minus,
  Plus,
  ArrowLeft,
  Search,
  X,
  SlidersHorizontal,
  Settings2,
  Library,
  FolderOpen,
  ListMusic,
  Volume2,
  VolumeX,
  Timer,
  ChevronDown,
  ChevronRight,
  RotateCcw,
  SkipForward,
  CheckCircle2,
  Monitor,
  Smartphone,
  Disc3,
  MoreHorizontal,
  Tag,
  PanelLeft,
  PanelRight,
} from 'lucide-react'
import { PlaybackNext } from '../components/PlaybackNext'
import { PlaybackModeSelect } from '../components/PlaybackModeSelect'
import {
  type RemoteLibrary,
  type RemotePlayback,
  type RemoteCommand,
  type RemoteSession,
} from '../../shared/remote'
import {
  albumDanceStyles,
  danceStyle,
  matchesAlbumTrack,
  otherTrackTags,
  trackTagHeading,
  uniqueTags,
  type AlbumTrackFilter,
  type DanceStyle,
} from '../../shared/tags'
import { TrackBpm } from '../components/TrackBpm'
import type { TempoUnit } from '../../shared/tempo'
import {
  TrackOtherTagsDialog,
  TrackTagPreview,
  TrackTagTitle,
  type TrackOtherTagDetails,
} from '../components/TrackOtherTags'
import { RemoteCover, PlaylistCover } from './RemoteCover'
import { RemoteSettingsDialog, MODE_LABELS } from './RemoteSettings'
import { RemoteTrackActions } from './RemoteTrackActions'
import { RemoteAlbumActions, type RemoteAlbumMenu } from './RemoteAlbumActions'
import { AlbumSearch } from '../components/AlbumSearch'
import type { RemoteLibraryAction } from './useRemoteActionMenu'
import {
  RemoteCollectionActions,
  RemoteCollectionEditor,
  RemotePlaylistAdd,
  type CollectionDraft,
} from './RemoteCollections'
import type { CollectionKind } from './collections'
import { ScrollingTrackTitle } from './ScrollingTrackTitle'
import { useRemoteActionMenu } from './useRemoteActionMenu'
import { useSwipe } from './useSwipe'
import { usePlayerDetails } from '../features/player/usePlayerDetails'
import {
  playerInfoButtonProps,
  preventPlaybackButtonFocus,
} from '../features/player/usePlaybackShortcuts'
import './remote.css'

import { ApiError, type ConnectionPhase, type MusicClient } from './client'
import { CoverLoaderContext } from './RemoteCover'
import type { ToastKind } from '../components/toast-store'
import {
  readViewState,
  libraryScrollTop,
  scrollLibraryTo,
  remoteViewSchema,
  useRestoreViewScroll,
  useSaveViewState,
  type LibraryViewEntity,
} from '../features/library/view-state'

const ALBUM_SOURCE_LABELS = {
  pc: 'PCのアルバム',
  device: '端末で取り込み',
  sample: 'サンプル音源',
}
const TRACK_SOURCE_INDICATORS = {
  pc: { Icon: Monitor, label: 'PCの曲' },
  downloaded: { Icon: CheckCircle2, label: 'PCから保存' },
  device: { Icon: Smartphone, label: ALBUM_SOURCE_LABELS.device },
  sample: { Icon: Disc3, label: ALBUM_SOURCE_LABELS.sample },
  saved: { Icon: CheckCircle2, label: '端末に保存済み' },
}

function time(seconds: number | null) {
  if (seconds === null) return '—'
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`
}

export interface RemoteHeaderContext {
  title: string
  openOwnership: (trigger: HTMLButtonElement) => void
}

export type PlayerDetailsSide = 'left' | 'right'

type OwnershipAction =
  | { type: 'claim'; controller: RemoteSession['controller'] }
  | { type: 'release'; controlId: string }

export function RemoteApp({
  client,
  toolbar,
  playbackNotice,
  header,
  renderSidebar,
  desktopLayout = false,
  compactPlayer: compactPlayerOverride,
  sidebarLayout = 'full',
  playerDetailsSide = 'right',
  onPlayerDetailsSideChange,
  libraryIntro,
  emptyAlbumAction,
  renderManagement,
  notifications,
  onNotice,
  onDownload,
  onDownloadAlbum,
  onRemoveSavedAlbum,
  albumActions,
  trackActions,
  downloadDisabled = false,
  onRemoveSaved,
  removeSavedDisabled = false,
  savedTrackIds,
  savedAlbumsOnly = false,
  onSavedAlbumsOnlyChange,
  tagPriority = false,
  tempoUnit = 'bpm',
  downloadableTrackIds,
  canPlayTrack,
  sharedLibrary = false,
  libraryViewReady = true,
}: {
  client: MusicClient
  toolbar?: ReactNode
  playbackNotice?: ReactNode
  header: ReactNode | ((context: RemoteHeaderContext) => ReactNode)
  renderSidebar?: (navigation: ReactNode) => ReactNode
  desktopLayout?: boolean
  compactPlayer?: boolean
  sidebarLayout?: 'full' | 'compact'
  playerDetailsSide?: PlayerDetailsSide
  onPlayerDetailsSideChange?: (side: PlayerDetailsSide) => void
  libraryIntro?: ReactNode
  emptyAlbumAction?: ReactNode
  renderManagement: (controls: {
    ownership: ReactNode
    openSettings: () => void
    settingsDisabled: boolean
  }) => ReactNode
  notifications?: ReactNode
  onNotice?: (kind: ToastKind, message: string) => void
  onDownload?: (trackId: number) => void
  onDownloadAlbum?: (albumId: number) => void
  onRemoveSavedAlbum?: (albumId: number) => void
  albumActions?: (albumId: number) => RemoteAlbumMenu | undefined
  trackActions?: (
    albumId: number,
    trackId: number,
  ) => RemoteLibraryAction[] | undefined
  downloadDisabled?: boolean
  onRemoveSaved?: (trackId: number) => void
  removeSavedDisabled?: boolean
  savedTrackIds?: ReadonlySet<number>
  savedAlbumsOnly?: boolean
  onSavedAlbumsOnlyChange?: (value: boolean) => void
  tagPriority?: boolean
  tempoUnit?: TempoUnit
  downloadableTrackIds?: ReadonlySet<number>
  canPlayTrack?: (id: number) => boolean
  sharedLibrary?: boolean
  libraryViewReady?: boolean
}) {
  const local = client.target === 'local'
  const collections = client?.collections?.snapshot()
  const deviceLists = collections?.source === 'device'
  const [collectionEditor, setCollectionEditor] =
    useState<CollectionDraft | null>(null)
  const [collectionBusy, setCollectionBusy] = useState(false)
  const [trackOtherTags, setTrackOtherTags] =
    useState<TrackOtherTagDetails | null>(null)
  const [playlistTrack, setPlaylistTrack] = useState<{
    id: number
    title: string
    trigger: HTMLElement
  } | null>(null)
  const coverVersion = client?.coverVersion
  const coverLoader = useMemo(() => {
    if (!client?.loadCover || coverVersion === undefined)
      return client?.loadCover
    return (source: string, signal: AbortSignal) =>
      client.loadCover!(source, signal)
  }, [client, coverVersion])
  const [phase, setPhase] = useState<ConnectionPhase>('loading')
  const [library, setLibrary] = useState<RemoteLibrary | null>(null)
  const [player, setPlayer] = useState<RemotePlayback | null>(null)
  const [loadingTrack, setLoadingTrack] = useState(false)
  const [leadInEnabled, setLeadInEnabled] = useState<boolean>()
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [session, setSession] = useState<RemoteSession | null>(null)
  const [ownershipAction, setOwnershipAction] =
    useState<OwnershipAction | null>(null)
  const ownershipTrigger = useRef<HTMLButtonElement>(null)
  const [settingsFor, setSettingsFor] = useState<string | null>(null)
  const [phone, setPhone] = useState(
    () =>
      matchMedia(
        '(max-width: 600px), (max-width: 899px) and (max-height: 500px)',
      ).matches,
  )
  const [playerExpanded, setPlayerExpanded] = usePlayerDetails(
    sharedLibrary ? 'dance-portable-player-details-open' : undefined,
  )
  const nextLabelId = useId()
  const playerTrackLabelId = useId()
  const playerDetailsId = useId()
  const playerDetailsTrigger = useRef<HTMLButtonElement>(null)
  const compactPlayer = compactPlayerOverride ?? phone
  const dockedPlayer = sharedLibrary && desktopLayout
  const dockedPlayerOpen = dockedPlayer && playerExpanded
  const infoToggleOnLeft = dockedPlayer && playerDetailsSide === 'left'
  const modalPlayerOpen = compactPlayer && !dockedPlayer && playerExpanded
  const previousPlayerLayout = useRef({ compactPlayer, dockedPlayer })
  const playerPanel = useRef<HTMLElement>(null)
  const scrollPanel = useRef<HTMLDivElement>(null)
  const albumList = useRef<{ top: number; query: string } | null>(null)
  const albumReturnTop = useRef<number | null>(null)
  const pendingRef = useRef(false)
  const [tab, setTab] = useState<'albums' | 'groups' | 'playlists'>('albums')
  const [albumId, setAlbumId] = useState<number | null>(null)
  const [albumStyles, setAlbumStyles] = useState<DanceStyle[]>([])
  const [playlistId, setPlaylistId] = useState<number | null>(null)
  const [query, setQuery] = useState('')
  const [groupId, setGroupId] = useState(0)
  const [selectedGroupId, setSelectedGroupId] = useState<number | null>(null)
  const storageKey = sharedLibrary
    ? 'dance-portable-library-view-v1'
    : 'dance-remote-library-view-v1'
  const [savedView, setSavedView] = useState(() =>
    readViewState(storageKey, remoteViewSchema),
  )
  const [restoredScroll, setRestoredScroll] = useState<number | null>(null)
  useRestoreViewScroll(scrollPanel, restoredScroll)

  useEffect(() => {
    let lastError: string | null | undefined
    const sync = () => {
      const snapshot = client.snapshot()
      setPhase(snapshot.phase)
      setLibrary(snapshot.library)
      setPlayer(snapshot.player)
      setLoadingTrack(!!snapshot.loadingTrack)
      setLeadInEnabled(snapshot.leadInEnabled)
      setSession(snapshot.session)
      if (!snapshot.connected || client.target === 'local')
        setOwnershipAction(null)
      const snapshotError = snapshot.connected ? snapshot.error : null
      if (lastError !== snapshotError) {
        setError(snapshotError)
        lastError = snapshotError
      }
    }
    sync()
    return client.subscribe(sync)
  }, [client])

  useEffect(() => {
    if (compactPlayerOverride !== undefined) return
    const media = matchMedia(
      '(max-width: 600px), (max-width: 899px) and (max-height: 500px)',
    )
    const change = () => {
      setPhone(media.matches)
    }
    media.addEventListener('change', change)
    return () => media.removeEventListener('change', change)
  }, [compactPlayerOverride])

  useLayoutEffect(() => {
    const previous = previousPlayerLayout.current
    if (
      previous.compactPlayer === compactPlayer &&
      previous.dockedPlayer === dockedPlayer
    )
      return
    previousPlayerLayout.current = { compactPlayer, dockedPlayer }
    setPlayerExpanded(false)
  }, [compactPlayer, dockedPlayer, setPlayerExpanded])

  useLayoutEffect(() => {
    const element = playerPanel.current
    const shell = scrollPanel.current
    if (!element || !shell) return
    const resize = () =>
      shell.style.setProperty(
        '--remote-player-height',
        `${element.getBoundingClientRect().height}px`,
      )
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(element, { box: 'border-box' })
    return () => {
      observer.disconnect()
      shell.style.removeProperty('--remote-player-height')
    }
  }, [compactPlayer, modalPlayerOpen, phase])

  function openOwnership(trigger: HTMLButtonElement) {
    if (local || phase !== 'connected' || !session) return
    ownershipTrigger.current = trigger
    setOwnershipAction(
      session.controlId
        ? { type: 'release', controlId: session.controlId }
        : { type: 'claim', controller: session.controller },
    )
  }
  async function ownership(action: OwnershipAction) {
    if (pendingRef.current || phase !== 'connected') return
    pendingRef.current = true
    setPending(true)
    setError(null)
    try {
      setSession(
        action.type === 'claim'
          ? await client.claim(action.controller?.id)
          : await client.release(action.controlId),
      )
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401)
        setPhase('revoked')
      setError(
        failure instanceof Error ? failure.message : '操作権を変更できません。',
      )
      setSession(client.snapshot().session)
    } finally {
      setOwnershipAction(null)
      pendingRef.current = false
      setPending(false)
    }
  }
  async function command(command: RemoteCommand, leadIn?: boolean) {
    const localTransport =
      local &&
      (command.type === 'toggle' ||
        command.type === 'startNow' ||
        command.type === 'stop')
    if (
      (pendingRef.current && !localTransport) ||
      phase !== 'connected' ||
      !player?.ready ||
      !session?.enabled ||
      !session.controlId
    )
      return false
    const selectingTrack =
      command.type === 'selectTrack' ||
      command.type === 'playTrack' ||
      command.type === 'selectPlaylist' ||
      command.type === 'playPlaylist'
    const lock = !(local && selectingTrack) && !localTransport
    if (lock) {
      pendingRef.current = true
      setPending(true)
    }
    if (
      selectingTrack ||
      command.type === 'stop' ||
      command.type === 'step' ||
      command.type === 'seekBy'
    )
      seekDisplay.clear()
    if (command.type === 'muted') volumeDisplay.clear()
    const settle =
      command.type === 'seek'
        ? seekDisplay.begin(command.seconds)
        : command.type === 'volume'
          ? volumeDisplay.begin(command.value)
          : undefined
    setError(null)
    try {
      if (
        local &&
        command.type === 'settings' &&
        leadIn !== undefined &&
        client?.saveLocalPlaybackSettings
      )
        await client.saveLocalPlaybackSettings(command.value, leadIn)
      else await client.command(command, session.controlId)
      if (command.type === 'settings')
        setPlayer((current) =>
          current
            ? {
                ...current,
                settings: command.value,
                mode: command.value.mode,
                selectOnly: command.value.selectOnly,
              }
            : current,
        )
      settle?.(true)
      return true
    } catch (failure) {
      settle?.(false)
      if (failure instanceof ApiError && failure.status === 401)
        setPhase('revoked')
      if (failure instanceof ApiError && failure.status === 409)
        setSession(client.snapshot().session)
      setError(
        failure instanceof Error ? failure.message : '操作を送信できません。',
      )
      return false
    } finally {
      if (lock) {
        pendingRef.current = false
        setPending(false)
      }
    }
  }
  useEffect(() => {
    if (error && onNotice) onNotice('error', error)
  }, [error, onNotice])
  // The command guard prevents duplicate sends without dimming every control
  // for each round trip. Connection, PC readiness and ownership determine access.
  const disabled =
    phase !== 'connected' ||
    !player?.ready ||
    !session?.enabled ||
    !session.controlId
  const controlKey = disabled ? null : `${client.target}:${session?.controlId}`
  const seekKey =
    controlKey && player?.trackId && !loadingTrack && player.waiting === null
      ? `${controlKey}:${player.trackId}:${player.queueEntryId ?? ''}`
      : null
  const seekDisplay = useRangeAcknowledgement(
    player?.position ?? 0,
    seekKey,
    player?.playing ? 0.6 : 0.05,
  )
  const volumeDisplay = useRangeAcknowledgement(
    player?.volume ?? 0,
    controlKey,
    0.005,
  )
  const displayedVolume =
    player?.muted && !volumeDisplay.pending ? 0 : volumeDisplay.value
  const allTracks = useMemo(
    () =>
      library?.albums.flatMap((album) =>
        album.tracks.map((track) => ({ album, track })),
      ) ?? [],
    [library],
  )
  const current = allTracks.find(({ track }) => track.id === player?.trackId)
  const currentTitle = current?.track.title ?? '曲を選択してください'
  const playerTagPriority = sharedLibrary && tagPriority && !!current
  const currentTagHeading =
    playerTagPriority && current
      ? trackTagHeading(current.track.tags, true)
      : ''
  const playerTagTitle = playerTagPriority && (
    <>
      <strong title={currentTagHeading || currentTitle}>
        {currentTagHeading || currentTitle}
      </strong>
      {currentTagHeading && <small title={currentTitle}>{currentTitle}</small>}
    </>
  )
  const detailTags =
    sharedLibrary &&
    (compactPlayer || dockedPlayer) &&
    playerExpanded &&
    current
      ? [
          ...uniqueTags(
            current.track.tags.flatMap((tag) => danceStyle(tag) ?? []),
          ),
          ...otherTrackTags(current.track.tags),
        ]
      : []
  const detailPreviewTags = currentTagHeading
    ? otherTrackTags(detailTags)
    : detailTags
  const playerTrackTitle =
    sharedLibrary && current ? (
      <ScrollingTrackTitle as="strong" title={currentTitle} />
    ) : (
      <strong>{currentTitle}</strong>
    )
  const nextTrack = allTracks.find(
    ({ track }) => track.id === player?.nextPlayback?.trackId,
  )
  const nextPlayback =
    player?.nextPlayback === null
      ? null
      : player?.nextPlayback && nextTrack
        ? { title: nextTrack.track.title, final: player.nextPlayback.final }
        : undefined
  const showNextPlayback = !!current && nextPlayback !== undefined
  const progressPercent = Math.min(
    100,
    Math.max(0, ((player?.position ?? 0) / (player?.duration || 1)) * 100),
  )
  const reservation = allTracks.find(
    ({ track }) => track.id === player?.reservation?.trackId,
  )
  const album = library?.albums.find((item) => item.id === albumId)
  const activeAlbumMenu = album ? albumActions?.(album.id) : undefined
  const managedAlbumCopy =
    album && client?.albumSaveStatus?.(album.id)?.managedByPC
  const playlist = library?.playlists.find((item) => item.id === playlistId)
  const group = library?.groups.find((item) => item.id === selectedGroupId)
  const groupAlbums =
    library?.albums.filter((item) => group?.albumIds.includes(item.id)) ?? []
  const entityKey = useCallback(
    (type: LibraryViewEntity, id: number) =>
      (client?.libraryViewKey ? client.libraryViewKey(type, id) : String(id)) ??
      null,
    [client],
  )
  const canRestoreView = libraryViewReady
  useEffect(() => {
    if (!savedView || !library || !canRestoreView) return
    const findGroup = (key: string | null) =>
      library.groups.find(
        (item) => entityKey('group', item.id) === key && key !== null,
      )
    const selectedGroup = findGroup(savedView.group)
    const selectedPlaylist = library.playlists.find(
      (item) =>
        savedView.playlist !== null &&
        entityKey('playlist', item.id) === savedView.playlist,
    )
    const selectedAlbum = library.albums.find(
      (item) =>
        savedView.album !== null &&
        entityKey('album', item.id) === savedView.album &&
        (savedView.tab !== 'groups' ||
          selectedGroup?.albumIds.includes(item.id)),
    )
    setTab(savedView.tab)
    setAlbumId(selectedAlbum?.id ?? null)
    setPlaylistId(selectedPlaylist?.id ?? null)
    setSelectedGroupId(selectedGroup?.id ?? null)
    setGroupId(findGroup(savedView.groupFilter)?.id ?? 0)
    const hasView =
      (!savedView.album || !!selectedAlbum) &&
      (!savedView.group || !!selectedGroup) &&
      (!savedView.playlist || !!selectedPlaylist)
    setQuery(hasView ? savedView.query : '')
    albumList.current = selectedAlbum ? (savedView.albumList ?? null) : null
    setRestoredScroll(hasView ? savedView.scroll : 0)
    setSavedView(null)
  }, [canRestoreView, entityKey, library, savedView])
  const groupFilter = library?.groups.find((item) => item.id === groupId)
  useSaveViewState(
    storageKey,
    library && canRestoreView && !savedView
      ? {
          tab,
          album:
            album && tab !== 'playlists' ? entityKey('album', album.id) : null,
          group:
            group && tab === 'groups' ? entityKey('group', group.id) : null,
          groupFilter: groupFilter ? entityKey('group', groupFilter.id) : null,
          playlist:
            playlist && tab === 'playlists'
              ? entityKey('playlist', playlist.id)
              : null,
          query,
          albumList: album ? albumList.current : null,
        }
      : null,
    scrollPanel,
  )
  const normalized = query.normalize('NFKC').toLowerCase().trim()
  const matches = (value: string) =>
    value.normalize('NFKC').toLowerCase().includes(normalized)
  const styleOptions = useMemo(
    () => albumDanceStyles(album?.tracks ?? []),
    [album],
  )
  const selectedStyles = useMemo(
    () => albumStyles.filter((style) => styleOptions.includes(style)),
    [albumStyles, styleOptions],
  )
  const albumPlaybackFilter: AlbumTrackFilter | undefined =
    selectedStyles.length === 0
      ? undefined
      : selectedStyles.length === 1
        ? { style: selectedStyles[0], query: normalized }
        : { styles: selectedStyles, query: normalized }
  const visibleAlbumTracks = useMemo(
    () =>
      album?.tracks.flatMap((track, index) =>
        matchesAlbumTrack(track, album.title, normalized, selectedStyles)
          ? [{ track, index }]
          : [],
      ) ?? [],
    [album, normalized, selectedStyles],
  )
  function scrollToTop() {
    scrollLibraryTo(scrollPanel.current, 0)
  }
  useLayoutEffect(() => {
    if (albumId === null && albumReturnTop.current !== null) {
      scrollLibraryTo(scrollPanel.current, albumReturnTop.current)
      albumReturnTop.current = null
    }
  }, [albumId])
  function backFromAlbum() {
    albumReturnTop.current = albumList.current?.top ?? 0
    setQuery(albumList.current?.query ?? '')
    albumList.current = null
    setAlbumId(null)
    setAlbumStyles([])
  }
  function backFromGroup() {
    setSelectedGroupId(null)
    setQuery('')
    scrollToTop()
  }
  function backFromPlaylist() {
    setPlaylistId(null)
    setQuery('')
    scrollToTop()
  }
  const backAction = desktopLayout
    ? undefined
    : tab === 'playlists'
      ? playlist
        ? backFromPlaylist
        : undefined
      : album
        ? backFromAlbum
        : tab === 'groups' && group
          ? backFromGroup
          : undefined
  const librarySwipe = useSwipe('right', backAction)
  const miniPlayerSwipe = useSwipe('up', () => setPlayerExpanded(true))

  function openAlbum(id: number, inGroup = false) {
    setSavedView(null)
    if (id !== albumId) setAlbumStyles([])
    if (tab === (inGroup ? 'groups' : 'albums')) {
      if (!album)
        albumList.current = {
          top: libraryScrollTop(scrollPanel.current),
          query,
        }
    } else albumList.current = null
    if (!inGroup) setTab('albums')
    setAlbumId(id)
    setPlaylistId(null)
    setQuery('')
    scrollToTop()
  }
  function openPlayingAlbum() {
    if (!current) return
    if (!dockedPlayer) setPlayerExpanded(false)
    openAlbum(current.album.id)
  }
  const openSettings = () => {
    if (!disabled) setSettingsFor(session!.controlId)
  }
  async function changeCollectionSource(source: 'pc' | 'device') {
    if (
      !client?.collections ||
      collectionBusy ||
      source === collections?.source
    )
      return
    setCollectionBusy(true)
    try {
      await client.collections.setSource(source)
      setPlaylistId(null)
      setSelectedGroupId(null)
      setAlbumId(null)
      setGroupId(0)
      setQuery('')
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : 'リストを切り替えられませんでした。',
      )
    } finally {
      setCollectionBusy(false)
    }
  }
  async function deleteCollection(
    kind: CollectionKind,
    id: number,
    name: string,
  ) {
    if (!client?.collections || collectionBusy) return
    const record = collections?.playlists.find((item) => item.id === id)
    const playingEntry =
      kind === 'playlists' &&
      record?.entries.some(
        (entry) => entry.id === client.collections?.activeEntryId(),
      )
    if (
      !confirm(
        `この端末の${kind === 'groups' ? 'グループ' : 'プレイリスト'}「${name}」を削除しますか？保存した音源は残ります。${playingEntry ? 'このリストからの端末再生は停止します。' : ''}`,
      )
    )
      return
    setCollectionBusy(true)
    try {
      await client.collections.remove(kind, id)
      setGroupId(0)
      setPlaylistId(null)
      setSelectedGroupId(null)
      setAlbumId(null)
      setQuery('')
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : 'リストを削除できませんでした。',
      )
    } finally {
      setCollectionBusy(false)
    }
  }
  function collectionActions(
    kind: CollectionKind,
    item: { id: number; name: string },
  ) {
    return (
      deviceLists && (
        <RemoteCollectionActions
          kind={kind}
          name={item.name}
          busy={collectionBusy || !!collections?.error}
          onEdit={() => setCollectionEditor({ kind, id: item.id })}
          onDelete={() => void deleteCollection(kind, item.id, item.name)}
        />
      )
    )
  }
  const fadeText =
    player?.fadeRemaining != null
      ? player.fading
        ? `フェード中・あと${player.fadeRemaining}秒`
        : `フェードまで ${time(player.fadeRemaining)}`
      : null
  const statusText = loadingTrack
    ? '読み込み中'
    : player?.waiting != null
      ? `開始まであと ${player.waiting} 秒`
      : fadeText
        ? `${fadeText}${player?.playing ? '' : '（一時停止）'}`
        : player?.fading
          ? 'フェードアウト中'
          : player?.playing
            ? '再生中'
            : '停止・一時停止中'
  const filteredAlbums =
    library?.albums.filter(
      (item) =>
        (!groupId ||
          library.groups
            .find((group) => group.id === groupId)
            ?.albumIds.includes(item.id)) &&
        matchesAlbum(item),
    ) ?? []
  const visibleAlbums =
    tab === 'groups' ? groupAlbums.filter(matchesAlbum) : filteredAlbums
  const showEmptyAlbumAction =
    !!emptyAlbumAction &&
    libraryViewReady &&
    tab === 'albums' &&
    library?.albums.length === 0
  const filteredGroups =
    library?.groups.filter((item) => matches(item.name)) ?? []
  function matchesAlbum(item: RemoteLibrary['albums'][number]) {
    if (
      savedAlbumsOnly &&
      !item.tracks.some((track) => savedTrackIds?.has(track.id))
    )
      return false
    return (
      matches(item.title) || item.tracks.some((track) => matches(track.title))
    )
  }
  function albumFullySaved(item: RemoteLibrary['albums'][number]) {
    const status = client?.albumSaveStatus?.(item.id)
    return client?.albumSaveStatus
      ? !!status &&
          status.total !== null &&
          status.total > 0 &&
          status.saved === status.total
      : item.tracks.length > 0 &&
          item.tracks.every((track) => savedTrackIds?.has(track.id))
  }
  function albumSourceLabel(id: number) {
    const status = client?.albumSaveStatus?.(id)
    if (status?.managedByPC) return 'PCで管理'
    const source = status?.source
    return source ? ALBUM_SOURCE_LABELS[source] : null
  }
  function albumSaveLabel(item: RemoteLibrary['albums'][number], id?: string) {
    const status = client?.albumSaveStatus?.(item.id)
    if (!status) return null
    const complete = albumFullySaved(item)
    return (
      <span
        id={id}
        className="remote-album-save-status"
        data-save-state={
          complete ? 'complete' : status.saved ? 'partial' : 'empty'
        }
      >
        {complete && <CheckCircle2 size={13} aria-hidden="true" />}
        <span>
          {status.total !== null && (
            <>
              <span>{status.total}曲中</span>
              <wbr />
            </>
          )}
          <span>{status.saved}曲保存済み</span>
          {status.total === null && (
            <>
              <wbr />
              <span>（総曲数未確認）</span>
            </>
          )}
        </span>
      </span>
    )
  }
  function albumCards(items: RemoteLibrary['albums'], inGroup = false) {
    return (
      <div className="remote-albums remote-album-cards">
        {items.map((item) => {
          const source = albumSourceLabel(item.id)
          const sourceId = `album-source-${item.id}`
          const statusId = `album-save-status-${item.id}`
          return (
            <button
              key={item.id}
              aria-label={`${item.title} ${item.tracks.length}曲`}
              aria-describedby={source ? `${sourceId} ${statusId}` : undefined}
              onClick={() => openAlbum(item.id, inGroup)}
            >
              <RemoteCover album={item} />
              <span className="remote-card-text">
                <strong>{item.title}</strong>
                <small>
                  {source ? (
                    <>
                      <span className="remote-audio-source" id={sourceId}>
                        {source}
                      </span>
                      {item.artist && ` · ${item.artist}`}
                    </>
                  ) : (
                    item.artist || 'アーティスト未登録'
                  )}
                </small>
                {client?.albumSaveStatus ? (
                  albumSaveLabel(item, statusId)
                ) : (
                  <span>{item.tracks.length}曲</span>
                )}
              </span>
            </button>
          )
        })}
      </div>
    )
  }
  function trackRow(
    item: (typeof allTracks)[number],
    index: number,
    entryId?: string,
    fromPlaylist = false,
    albumFilter?: AlbumTrackFilter,
  ) {
    const actions = trackActions?.(item.album.id, item.track.id)
    const play: RemoteCommand =
      fromPlaylist && playlist && entryId
        ? { type: 'playPlaylist', playlistId: playlist.id, entryId }
        : { type: 'playTrack', trackId: item.track.id, albumFilter }
    const select: RemoteCommand =
      fromPlaylist && playlist && entryId
        ? { type: 'selectPlaylist', playlistId: playlist.id, entryId }
        : { type: 'selectTrack', trackId: item.track.id, albumFilter }
    const active = entryId
      ? player?.queueEntryId === entryId
      : player?.trackId === item.track.id
    const saved = savedTrackIds?.has(item.track.id)
    const source = client?.albumSaveStatus?.(item.album.id)?.source
    const sourceKind =
      source === 'pc' && saved
        ? 'downloaded'
        : (source ?? (saved ? 'saved' : null))
    const indicator = sourceKind ? TRACK_SOURCE_INDICATORS[sourceKind] : null
    const trackKey = entryId ?? item.track.id
    const sourceId = `track-source-${trackKey}`
    const tagHeading = trackTagHeading(item.track.tags, tagPriority)
    const otherTags = sharedLibrary ? otherTrackTags(item.track.tags) : []
    const tagHeadingId = tagHeading ? `track-tags-${trackKey}` : undefined
    const bpm = tagHeading ? item.track.bpm : undefined
    const duration = item.track.duration
    const timingId =
      sharedLibrary && (bpm != null || duration != null)
        ? `track-timing-${trackKey}`
        : undefined
    const description =
      [tagHeadingId, indicator ? sourceId : undefined, timingId]
        .filter(Boolean)
        .join(' ') || undefined
    const unavailable =
      local && canPlayTrack && !canPlayTrack(item.track.id)
        ? '端末に未保存'
        : item.track.missing && !local
          ? '音源が見つかりません'
          : null
    const details =
      unavailable ??
      (tab === 'albums' || tab === 'groups'
        ? item.track.artist || (indicator ? '' : 'アーティスト未登録')
        : item.album.title)
    const title = (
      <>
        {tagHeading && (
          <strong id={tagHeadingId} title={tagHeading}>
            {tagHeading}
          </strong>
        )}
        <TrackTagTitle
          title={item.track.title}
          otherTagCount={tagPriority ? otherTags.length : 0}
          primary={!tagHeading}
          status={tagPriority ? unavailable : null}
        />
        {!tagPriority && (
          <small className="remote-track-details">
            {details && (
              <span className="remote-track-detail-label" title={details}>
                {details}
              </span>
            )}
            <span className="remote-track-time">
              {details && ' · '}
              {time(duration)}
            </span>
          </small>
        )}
      </>
    )
    const timing = (
      <>
        <TrackBpm value={bpm} tags={item.track.tags} unit={tempoUnit} />
        <span
          className="remote-duration"
          aria-hidden={(sharedLibrary && duration == null) || undefined}
        >
          {time(duration)}
        </span>
      </>
    )
    return (
      <div
        className={`remote-track ${active ? 'active' : ''}${tagHeading ? ' portable-track-tag-priority' : ''}`}
        data-tag-priority={tagPriority || undefined}
        aria-disabled={pending || undefined}
        key={entryId ?? item.track.id}
        aria-current={active ? 'true' : undefined}
      >
        <span className="remote-track-number" aria-hidden="true">
          {!sharedLibrary && active && player?.playing ? (
            <AudioIndicator />
          ) : (
            String(index + 1).padStart(2, '0')
          )}
        </span>
        {fromPlaylist && (
          <RemoteCover album={item.album} className="remote-track-cover" />
        )}
        <button
          className={
            sharedLibrary
              ? 'remote-track-title remote-track-title-with-timing'
              : 'remote-track-title'
          }
          aria-label={`${item.track.title} ${item.album.title}`}
          aria-describedby={description}
          disabled={
            disabled ||
            (fromPlaylist && deviceLists && !local) ||
            (canPlayTrack ? !canPlayTrack(item.track.id) : item.track.missing)
          }
          onClick={() => void command(select)}
        >
          {sharedLibrary ? (
            <>
              <span className="remote-track-label">{title}</span>
              <span className="remote-track-timing" id={timingId}>
                {timing}
              </span>
            </>
          ) : (
            title
          )}
        </button>
        {!sharedLibrary && timing}
        {indicator && (
          <span
            className="remote-track-source"
            id={sourceId}
            data-saved={saved || undefined}
            role="img"
            aria-label={indicator.label}
            title={indicator.label}
          >
            <indicator.Icon size={18} aria-hidden="true" />
          </span>
        )}
        {!sharedLibrary && (
          <button
            className="remote-icon remote-row-play"
            aria-label={`${item.track.title}を再生`}
            disabled={
              disabled ||
              (fromPlaylist && deviceLists && !local) ||
              (canPlayTrack ? !canPlayTrack(item.track.id) : item.track.missing)
            }
            onClick={() => void command(play)}
          >
            <Play size={20} fill="currentColor" />
          </button>
        )}
        <RemoteTrackActions
          title={item.track.title}
          actions={actions}
          sourceLabel={indicator?.label}
          onShowOtherTags={
            otherTags.length
              ? () =>
                  setTrackOtherTags({
                    title: item.track.title,
                    tags: otherTags,
                  })
              : undefined
          }
          playlist={
            saved && collections
              ? {
                  disabled:
                    !collections.ready || !!collections.error || collectionBusy,
                  onSelect: (trigger) =>
                    setPlaylistTrack({
                      id: item.track.id,
                      title: item.track.title,
                      trigger,
                    }),
                }
              : undefined
          }
          storage={
            actions
              ? undefined
              : saved
                ? onRemoveSaved
                  ? {
                      saved: true,
                      disabled: removeSavedDisabled,
                      onSelect: () => onRemoveSaved(item.track.id),
                    }
                  : undefined
                : onDownload
                  ? {
                      saved: false,
                      disabled:
                        downloadDisabled ||
                        (downloadableTrackIds
                          ? !downloadableTrackIds.has(item.track.id)
                          : item.track.missing),
                      onSelect: () => onDownload(item.track.id),
                    }
                  : undefined
          }
          disabled={disabled}
          reserveDisabled={
            !player?.trackId ||
            (canPlayTrack ? !canPlayTrack(item.track.id) : item.track.missing)
          }
          onReserve={(kind) =>
            void command({ type: 'reserve', trackId: item.track.id, kind })
          }
        />
      </div>
    )
  }
  const countdownOnArtwork = sharedLibrary && modalPlayerOpen
  const desktopCountdown =
    sharedLibrary && desktopLayout && !compactPlayer ? player?.waiting : null
  const compactCountdown = sharedLibrary ? player?.waiting : null
  const countdown = player?.waiting != null && (
    <div
      className={`remote-countdown${countdownOnArtwork ? ' remote-countdown-overlay' : ''}`}
    >
      <Timer size={18} aria-hidden="true" />
      <span>
        開始まであと{' '}
        {countdownOnArtwork ? (
          <strong>{player.waiting}</strong>
        ) : (
          player.waiting
        )}{' '}
        秒
      </span>
      <button
        disabled={disabled}
        onClick={() => void command({ type: 'startNow' })}
      >
        今すぐ再生
      </button>
    </div>
  )
  const reservationControls = reservation && (
    <div className="remote-reservation">
      {(!dockedPlayer || !showNextPlayback) && (
        <span>
          {player?.reservation?.kind === 'final' ? '最後の曲' : '次に再生'}：
          {reservation.track.title}
        </span>
      )}
      <button
        disabled={disabled}
        onClick={() => void command({ type: 'cancelReservation' })}
      >
        予約を解除
      </button>
    </div>
  )
  const playPauseButton = (inInfo = false) => {
    const waiting = player?.waiting != null
    const startNow = inInfo && waiting
    const label = waiting
      ? startNow
        ? '今すぐ再生'
        : '開始待ちを中止'
      : player?.playing
        ? '一時停止'
        : '再生'
    return (
      <button
        className="remote-primary remote-play"
        aria-label={inInfo ? `パネルで${label}` : label}
        title={label}
        data-playback-shortcut={startNow ? undefined : ''}
        disabled={disabled || loadingTrack || !player?.trackId}
        onMouseDown={preventPlaybackButtonFocus}
        onClick={() => void command({ type: startNow ? 'startNow' : 'toggle' })}
      >
        {player?.playing ? (
          <Pause size={27} fill="currentColor" />
        ) : (
          <Play size={27} fill="currentColor" />
        )}
      </button>
    )
  }
  const stopButton = (inInfo = false) => (
    <button
      className="remote-icon"
      aria-label={inInfo ? 'パネルで停止' : '停止'}
      title="停止"
      data-playback-shortcut
      disabled={disabled || !player?.trackId}
      onMouseDown={preventPlaybackButtonFocus}
      onClick={() => void command({ type: 'stop' })}
    >
      <Square size={22} />
    </button>
  )
  const nextButton = (
    <button
      className="remote-icon remote-next"
      data-playback-shortcut
      aria-label="次の曲"
      title="次の曲"
      disabled={disabled || !player?.canNext}
      onMouseDown={preventPlaybackButtonFocus}
      onClick={() => void command({ type: 'step', direction: 1 })}
    >
      <SkipForward size={21} />
    </button>
  )
  const settingsButton = (label?: string) => (
    <button
      type="button"
      className="remote-icon remote-mode-chip remote-transport-options"
      aria-label={
        label ?? (compactPlayer || dockedPlayer ? '再生設定' : undefined)
      }
      aria-haspopup="dialog"
      title={`再生設定（${MODE_LABELS[player?.mode ?? 'single']}）`}
      disabled={disabled}
      onMouseDown={label ? preventPlaybackButtonFocus : undefined}
      onClick={openSettings}
    >
      {label ? (
        <Settings2 size={18} aria-hidden="true" />
      ) : (
        <SlidersHorizontal size={18} aria-hidden="true" />
      )}
      <span className="remote-sr-only">
        {MODE_LABELS[player?.mode ?? 'single']}
      </span>
    </button>
  )
  const seekControl = (label = '再生位置') => (
    <div className="remote-seek">
      <span>{time(seekDisplay.value)}</span>
      <CommitRange
        key={seekKey}
        label={label}
        value={seekDisplay.value}
        max={player?.duration || 1}
        step={0.1}
        disabled={!seekKey}
        onCommit={(seconds) => void command({ type: 'seek', seconds })}
      />
      <span>{time(player?.duration ?? 0)}</span>
    </div>
  )
  const modeSelect = (ariaLabel?: string) => (
    <PlaybackModeSelect
      className="remote-icon portable-footer-mode"
      mode={player?.mode ?? 'single'}
      labels={MODE_LABELS}
      ariaLabel={ariaLabel}
      disabled={disabled}
      onChange={(value) => void command({ type: 'mode', value })}
    />
  )
  const playerTimeline = (label?: string) => (
    <div className="remote-player-timeline">
      {seekControl(label)}
      {dockedPlayer ? (
        <div className="portable-footer-options">
          {modeSelect()}
          {settingsButton()}
        </div>
      ) : (
        settingsButton()
      )}
    </div>
  )
  const playbackAdjustments = (
    <div className="remote-adjustments">
      <div className="remote-speed">
        <span>速度</span>
        <button
          className="remote-icon"
          aria-label="速度を5%下げる"
          disabled={disabled || (player?.speed ?? 100) <= 50}
          onClick={() => void command({ type: 'adjustSpeed', direction: -1 })}
        >
          <Minus size={18} />
        </button>
        <strong>{player?.speed ?? 100}%</strong>
        <button
          className="remote-icon"
          aria-label="速度を5%上げる"
          disabled={disabled || (player?.speed ?? 100) >= 150}
          onClick={() => void command({ type: 'adjustSpeed', direction: 1 })}
        >
          <Plus size={18} />
        </button>
        <button
          className="remote-icon"
          aria-label="速度を100%に戻す"
          title="100%に戻す"
          disabled={disabled || (player?.speed ?? 100) === 100}
          onClick={() => void command({ type: 'speed', value: 100 })}
        >
          <RotateCcw size={18} />
        </button>
      </div>
      <div className="remote-volume">
        <button
          className="remote-icon"
          aria-label={player?.muted ? 'ミュート解除' : 'ミュート'}
          disabled={disabled}
          onClick={() => void command({ type: 'muted', value: !player?.muted })}
        >
          {player?.muted ? <VolumeX size={19} /> : <Volume2 size={19} />}
        </button>
        <CommitRange
          key={controlKey}
          label="音量"
          value={displayedVolume}
          max={1}
          step={0.01}
          disabled={disabled}
          onCommit={(value) => void command({ type: 'volume', value })}
        />
        <span>{Math.round(displayedVolume * 100)}%</span>
      </div>
    </div>
  )

  const transportControls = (inInfo = false) => {
    const dockedFooter = dockedPlayer && !inInfo
    return (
      <div
        className="remote-transport"
        role={inInfo ? 'group' : undefined}
        aria-label={inInfo ? '再生操作' : undefined}
      >
        <div className="remote-transport-main" data-playback-shortcut>
          {playPauseButton(inInfo)}
        </div>
        <div className="remote-transport-secondary">
          {stopButton(inInfo)}
          {!dockedFooter && nextButton}
          {!dockedPlayer && !compactPlayer && settingsButton()}
        </div>
      </div>
    )
  }
  const playbackControls = (
    <>
      <div className="remote-control-main">
        {!dockedPlayer && reservationControls}
        {!dockedPlayer && (
          <div className="remote-player-top">
            <span>{local ? '音楽はこの端末から再生' : '音楽はPCから再生'}</span>
          </div>
        )}
        <div
          className={`remote-transport-area${desktopCountdown != null ? ' portable-desktop-waiting' : ''}`}
        >
          {transportControls()}
          {!countdownOnArtwork && !dockedPlayer && countdown}
          {compactPlayer ? playerTimeline() : seekControl()}
          {dockedPlayer && (
            <div className="portable-footer-options">
              {modeSelect('再生バーのモード')}
              {settingsButton('再生バーから再生設定を開く')}
            </div>
          )}
          {desktopCountdown != null && (
            <section
              className="remote-countdown portable-desktop-countdown"
              aria-label="再生開始までのカウントダウン"
            >
              <div className="portable-desktop-countdown-label">
                <Timer size={16} aria-hidden="true" />
                <span>
                  開始まであと <strong role="timer">{desktopCountdown}</strong>{' '}
                  秒
                </span>
              </div>
              <div className="portable-desktop-countdown-actions">
                <button
                  className="remote-primary"
                  disabled={disabled}
                  onClick={() => void command({ type: 'startNow' })}
                >
                  <Play size={15} aria-hidden="true" /> 今すぐ再生
                </button>
                <button
                  disabled={disabled}
                  onClick={() => void command({ type: 'stop' })}
                >
                  開始待ちを中止
                </button>
              </div>
            </section>
          )}
        </div>
      </div>
      {!dockedPlayer && playbackAdjustments}
    </>
  )
  const InfoToggleIcon = infoToggleOnLeft ? PanelLeft : PanelRight
  const infoToggle = dockedPlayer && (
    <button
      {...playerInfoButtonProps}
      ref={playerDetailsTrigger}
      type="button"
      className="remote-icon portable-info-toggle"
      aria-label={
        playerExpanded ? '再生バーから再生詳細を閉じる' : '再生詳細を開く'
      }
      aria-haspopup="dialog"
      aria-expanded={playerExpanded}
      aria-controls={playerExpanded ? playerDetailsId : undefined}
      title={playerExpanded ? '曲の情報を閉じる' : '曲の情報を表示'}
      onClick={() => setPlayerExpanded(!playerExpanded)}
    >
      <InfoToggleIcon size={19} aria-hidden="true" />
    </button>
  )
  const navigation = (
    <nav className="remote-tabs" aria-label="音楽一覧">
      {(desktopLayout
        ? (['albums', 'playlists', 'groups'] as const)
        : (['albums', 'groups', 'playlists'] as const)
      )
        .filter((item) => sharedLibrary || !local || item === 'albums')
        .map((item) => (
          <button
            key={item}
            aria-label={
              item === 'albums'
                ? desktopLayout
                  ? 'CD棚'
                  : 'アルバム'
                : item === 'groups'
                  ? 'グループ'
                  : 'プレイリスト'
            }
            aria-pressed={tab === item}
            onClick={() => {
              setSavedView(null)
              setTab(item)
              setAlbumId(null)
              setPlaylistId(null)
              setSelectedGroupId(null)
              setQuery('')
              scrollToTop()
            }}
          >
            {item === 'albums' ? (
              <Library size={18} />
            ) : item === 'groups' ? (
              <FolderOpen size={18} />
            ) : (
              <ListMusic size={18} />
            )}
            <span>
              {item === 'albums'
                ? desktopLayout
                  ? 'CD棚'
                  : 'アルバム'
                : item === 'groups'
                  ? 'グループ'
                  : 'プレイリスト'}
            </span>
            <small>
              {item === 'albums'
                ? library?.albums.length
                : item === 'groups'
                  ? library?.groups.length
                  : library?.playlists.length}
            </small>
          </button>
        ))}
    </nav>
  )
  const pageTitle =
    album?.title ??
    playlist?.name ??
    group?.name ??
    (tab === 'albums'
      ? 'CD棚'
      : tab === 'playlists'
        ? 'プレイリスト'
        : 'グループ')
  const ownershipPanel = session && !local && (
    <section className="remote-ownership" aria-label="端末と操作権">
      <div>
        <small>この端末：{session.device.name}</small>
        <strong>
          {!session.enabled
            ? 'PCの端末接続がオフです'
            : session.controlId
              ? `${session.device.name}で操作中`
              : session.controller
                ? `${session.controller.name}が操作中`
                : '操作できます'}
        </strong>
      </div>
      {session.controlId ? (
        <button
          disabled={pending || phase !== 'connected'}
          onClick={() => {
            if (session.controlId)
              void ownership({ type: 'release', controlId: session.controlId })
          }}
        >
          操作を解除
        </button>
      ) : (
        <button
          className="remote-primary"
          disabled={
            pending ||
            phase !== 'connected' ||
            !session.enabled ||
            !player?.ready
          }
          onClick={(event) => {
            const action = {
              type: 'claim',
              controller: session.controller,
            } as const
            if (action.controller) {
              ownershipTrigger.current = event.currentTarget
              setOwnershipAction(action)
            } else void ownership(action)
          }}
        >
          {session.controller ? '操作を引き継ぐ' : '操作する'}
        </button>
      )}
    </section>
  )
  const albumOpen = album && (tab === 'albums' || (tab === 'groups' && group))
  const librarySearch = (
    <div className="remote-search">
      {albumOpen && styleOptions.length > 0 ? (
        <AlbumSearch
          key={album.id}
          query={query}
          styles={selectedStyles}
          options={styleOptions}
          onApply={(search) => {
            setQuery(search.query)
            setAlbumStyles(search.styles)
          }}
        />
      ) : (
        <div>
          <Search size={19} />
          <input
            type="search"
            aria-label={
              tab === 'groups' && !group
                ? 'グループを検索'
                : '曲・アルバムを検索'
            }
            placeholder={
              tab === 'groups' && !group
                ? 'グループ名で検索'
                : '曲名・アルバム名で検索'
            }
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {query && (
            <button
              className="remote-icon"
              aria-label="検索をクリア"
              onClick={() => setQuery('')}
            >
              <X size={17} />
            </button>
          )}
        </div>
      )}
      {tab === 'albums' && !album && !!library?.groups.length && (
        <select
          aria-label="グループで絞り込み"
          value={groupId}
          onChange={(event) => setGroupId(Number(event.target.value))}
        >
          <option value={0}>すべてのグループ</option>
          {library.groups.map((group) => (
            <option value={group.id} key={group.id}>
              {group.name}
            </option>
          ))}
        </select>
      )}
    </div>
  )
  return (
    <CoverLoaderContext.Provider value={coverLoader}>
      <div
        ref={scrollPanel}
        className={`remote-shell portable-shell${desktopLayout ? ` portable-desktop portable-sidebar-${sidebarLayout}` : ''}${dockedPlayerOpen ? ` portable-player-open portable-player-${playerDetailsSide}` : ''}`}
        aria-busy={pending}
      >
        {renderSidebar?.(navigation)}
        <div className="remote-topbar">
          {typeof header === 'function'
            ? header({ title: pageTitle, openOwnership })
            : header}
          {albumOpen && (
            <div className="remote-album-back">
              <button className="remote-back" onClick={backFromAlbum}>
                <ArrowLeft size={18} />
                {tab === 'groups' ? 'グループに戻る' : 'アルバム一覧'}
              </button>
            </div>
          )}
        </div>
        {renderManagement({
          ownership: ownershipPanel,
          openSettings,
          settingsDisabled: disabled,
        })}
        {notifications}
        {toolbar}
        {error && !onNotice && (
          <p className="remote-error" role="alert">
            {error}
          </p>
        )}
        <div className="remote-workspace">
          <main
            className="remote-library"
            data-swipe-back={backAction ? '' : undefined}
            {...librarySwipe}
            onClickCapture={(event) => {
              librarySwipe.onClickCapture(event)
              if (!event.defaultPrevented && savedView) setSavedView(null)
            }}
            onInputCapture={() => savedView && setSavedView(null)}
          >
            {!renderSidebar && navigation}
            {collections && (tab === 'groups' || tab === 'playlists') && (
              <>
                <div
                  className="remote-collection-source"
                  role="group"
                  aria-label="リストの保存先"
                >
                  <button
                    aria-pressed={!deviceLists}
                    disabled={collectionBusy || !collections.ready}
                    onClick={() => void changeCollectionSource('pc')}
                  >
                    PCのリスト
                  </button>
                  <button
                    aria-pressed={deviceLists}
                    disabled={collectionBusy || !collections.ready}
                    onClick={() => void changeCollectionSource('device')}
                  >
                    この端末のリスト
                  </button>
                </div>
                {deviceLists && collections.error && (
                  <p className="remote-error" role="alert">
                    {collections.error}
                  </p>
                )}
              </>
            )}
            {desktopLayout && tab === 'albums' && !album && libraryIntro}
            {!albumOpen && librarySearch}
            {(tab === 'albums' || (tab === 'groups' && group)) &&
              (album ? (
                <>
                  <div className="remote-album-heading">
                    <RemoteCover album={album} />
                    <div className="remote-album-description">
                      <small
                        className={
                          client?.albumSaveStatus
                            ? 'remote-audio-source'
                            : undefined
                        }
                      >
                        {albumSourceLabel(album.id) ?? 'ALBUM'}
                      </small>
                      <h2 className="remote-section-title">{album.title}</h2>
                      <p>{album.artist || 'アーティスト未登録'}</p>
                      {activeAlbumMenu && album.memo && (
                        <p className="portable-edit-memo">{album.memo}</p>
                      )}
                      {activeAlbumMenu && !!album.tags.length && (
                        <span className="portable-edit-tags">
                          {album.tags.map((tag) => (
                            <span key={tag}>{tag}</span>
                          ))}
                        </span>
                      )}
                      {client?.albumSaveStatus ? (
                        albumSaveLabel(album)
                      ) : (
                        <span>{album.tracks.length}曲</span>
                      )}
                      {onDownloadAlbum && albumFullySaved(album) && (
                        <span>すべて保存済み</span>
                      )}
                    </div>
                    {(onDownloadAlbum ||
                      onRemoveSavedAlbum ||
                      activeAlbumMenu) && (
                      <RemoteAlbumActions
                        title={album.title}
                        menu={activeAlbumMenu}
                        download={
                          onDownloadAlbum &&
                          !activeAlbumMenu &&
                          !albumFullySaved(album)
                            ? {
                                disabled:
                                  downloadDisabled ||
                                  !album.tracks.some(
                                    (track) =>
                                      !savedTrackIds?.has(track.id) &&
                                      (downloadableTrackIds
                                        ? downloadableTrackIds.has(track.id)
                                        : !track.missing),
                                  ),
                                onSelect: () => onDownloadAlbum(album.id),
                              }
                            : undefined
                        }
                        remove={
                          onRemoveSavedAlbum &&
                          (!activeAlbumMenu || managedAlbumCopy) &&
                          album.tracks.some((track) =>
                            savedTrackIds?.has(track.id),
                          )
                            ? {
                                disabled: removeSavedDisabled,
                                onSelect: () => onRemoveSavedAlbum(album.id),
                              }
                            : undefined
                        }
                      />
                    )}
                  </div>
                  {librarySearch}
                  {visibleAlbumTracks.map(({ track, index }, visibleIndex) =>
                    trackRow(
                      { album, track },
                      albumPlaybackFilter ? index : visibleIndex,
                      undefined,
                      false,
                      albumPlaybackFilter,
                    ),
                  )}
                  {!visibleAlbumTracks.length && (
                    <p className="remote-message">一致する曲がありません。</p>
                  )}
                </>
              ) : (
                <>
                  {tab === 'groups' && group && (
                    <>
                      <button className="remote-back" onClick={backFromGroup}>
                        <ArrowLeft size={18} />
                        グループ一覧
                      </button>
                      <div className="remote-album-heading">
                        <PlaylistCover albums={groupAlbums} />
                        <div className="remote-album-description">
                          <small>GROUP</small>
                          <h2 className="remote-section-title">{group.name}</h2>
                          <span>
                            {groupAlbums.length}枚 ·{' '}
                            {groupAlbums.reduce(
                              (sum, item) => sum + item.tracks.length,
                              0,
                            )}
                            曲
                          </span>
                        </div>
                        {collectionActions('groups', group)}
                      </div>
                    </>
                  )}
                  <div className="remote-results-heading">
                    <h2>{desktopLayout ? 'すべてのCD' : 'アルバム'}</h2>
                    {onSavedAlbumsOnlyChange && (
                      <div
                        className="remote-album-filter"
                        role="group"
                        aria-label="アルバムの保存状態"
                      >
                        <button
                          aria-pressed={!savedAlbumsOnly}
                          onClick={() => onSavedAlbumsOnlyChange(false)}
                        >
                          すべて
                        </button>
                        <button
                          aria-pressed={savedAlbumsOnly}
                          onClick={() => onSavedAlbumsOnlyChange(true)}
                        >
                          端末に保存あり
                        </button>
                      </div>
                    )}
                    <span>{visibleAlbums.length}枚</span>
                  </div>
                  {albumCards(visibleAlbums, tab === 'groups')}
                  {showEmptyAlbumAction ? (
                    <div className="remote-message remote-empty-albums">
                      <p>まだ曲がありません。</p>
                      {emptyAlbumAction}
                    </div>
                  ) : tab === 'groups' && !groupAlbums.length ? (
                    <p className="remote-message">
                      {deviceLists &&
                      collections?.groups.find((item) => item.id === group?.id)
                        ?.albums.length
                        ? 'このグループのアルバムには、端末に保存済みの曲がありません。'
                        : 'このグループにはアルバムがありません。'}
                    </p>
                  ) : (
                    !visibleAlbums.length && (
                      <p className="remote-message">
                        {savedAlbumsOnly
                          ? '保存済みの曲があるアルバムが見つかりません。絞り込みや検索を変更してください。'
                          : '一致するアルバムがありません。検索やグループを変更してください。'}
                      </p>
                    )
                  )}
                </>
              ))}
            {tab === 'groups' && !group && (
              <>
                <div className="remote-results-heading">
                  <h2>グループ</h2>
                  {deviceLists && (
                    <button
                      className="remote-collection-create"
                      disabled={
                        collectionBusy ||
                        !collections?.ready ||
                        !!collections?.error
                      }
                      onClick={() =>
                        setCollectionEditor({ kind: 'groups', id: null })
                      }
                    >
                      <Plus size={17} />
                      グループを作成
                    </button>
                  )}
                  <span>{filteredGroups.length}件</span>
                </div>
                <div className="remote-albums remote-groups">
                  {filteredGroups.map((item) => {
                    const albums = library!.albums.filter((album) =>
                      item.albumIds.includes(album.id),
                    )
                    return (
                      <button
                        key={item.id}
                        aria-label={`${item.name} ${albums.length}枚`}
                        onClick={() => {
                          setSelectedGroupId(item.id)
                          setAlbumId(null)
                          setQuery('')
                          scrollToTop()
                        }}
                      >
                        <PlaylistCover albums={albums} />
                        <span className="remote-card-text">
                          <strong>{item.name}</strong>
                          <span>
                            {albums.length}枚 ·{' '}
                            {albums.reduce(
                              (sum, album) => sum + album.tracks.length,
                              0,
                            )}
                            曲
                          </span>
                        </span>
                      </button>
                    )
                  })}
                </div>
                {!library?.groups.length ? (
                  <p className="remote-message">
                    {deviceLists
                      ? 'この端末のグループを作成して、保存済みアルバムをまとめられます。'
                      : 'PCで作成したグループがここに表示されます。'}
                  </p>
                ) : (
                  !filteredGroups.length && (
                    <p className="remote-message">
                      一致するグループがありません。
                    </p>
                  )
                )}
              </>
            )}
            {tab === 'playlists' &&
              (playlist ? (
                <>
                  <button className="remote-back" onClick={backFromPlaylist}>
                    <ArrowLeft size={18} />
                    プレイリスト一覧
                  </button>
                  <div className="remote-album-heading">
                    <PlaylistCover
                      albums={
                        library?.albums.filter((item) =>
                          playlist.entries.some((entry) =>
                            item.tracks.some(
                              (track) => track.id === entry.trackId,
                            ),
                          ),
                        ) ?? []
                      }
                    />
                    <div className="remote-album-description">
                      <small>PLAYLIST</small>
                      <h2 className="remote-section-title">{playlist.name}</h2>
                      <span>{playlist.entries.length}曲</span>
                    </div>
                    {collectionActions('playlists', playlist)}
                  </div>
                  {deviceLists && !local && (
                    <p className="remote-collection-help">
                      この端末のプレイリストは「端末で再生」に切り替えて再生できます。
                    </p>
                  )}
                  {playlist.entries.map((entry, index) => {
                    const item = allTracks.find(
                      ({ track }) => track.id === entry.trackId,
                    )
                    const missing = collections?.playlists
                      .find((item) => item.id === playlist.id)
                      ?.entries.find((item) => item.id === entry.id)
                    return item &&
                      (matches(item.track.title) ||
                        matches(item.album.title)) ? (
                      trackRow(item, index, entry.id, true)
                    ) : deviceLists &&
                      !item &&
                      missing &&
                      (matches(missing.title) || matches(missing.album)) ? (
                      <div className="remote-track" key={entry.id}>
                        <span className="remote-track-number">{index + 1}</span>
                        <span className="remote-collection-missing">
                          <strong>{missing.title}</strong>
                          <small>
                            端末に未保存 · 情報・内容を編集から変更できます
                          </small>
                        </span>
                      </div>
                    ) : null
                  })}
                </>
              ) : (
                <>
                  <div className="remote-results-heading">
                    <h2>プレイリスト</h2>
                    {deviceLists && (
                      <button
                        className="remote-collection-create"
                        disabled={
                          collectionBusy ||
                          !collections?.ready ||
                          !!collections?.error
                        }
                        onClick={() =>
                          setCollectionEditor({
                            kind: 'playlists',
                            id: null,
                          })
                        }
                      >
                        <Plus size={17} />
                        プレイリストを作成
                      </button>
                    )}
                    <span>{library?.playlists.length}件</span>
                  </div>
                  <div className="remote-albums">
                    {library?.playlists
                      .filter((item) => matches(item.name))
                      .map((item) => (
                        <button
                          key={item.id}
                          aria-label={`${item.name} ${item.entries.length}曲`}
                          onClick={() => setPlaylistId(item.id)}
                        >
                          <PlaylistCover
                            albums={library.albums.filter((album) =>
                              item.entries.some((entry) =>
                                album.tracks.some(
                                  (track) => track.id === entry.trackId,
                                ),
                              ),
                            )}
                          />
                          <span className="remote-card-text">
                            <strong>{item.name}</strong>
                            <span>{item.entries.length}曲</span>
                          </span>
                        </button>
                      ))}
                  </div>
                  {!library?.playlists.length && (
                    <p className="remote-message">
                      {deviceLists
                        ? 'この端末のプレイリストを作成して、保存済みの曲をまとめられます。'
                        : 'PCで作成したプレイリストがここに表示されます。'}
                    </p>
                  )}
                </>
              ))}
          </main>
          <aside className="remote-listening">
            <section className="remote-now" aria-label="再生中の曲">
              <button
                className="remote-now-cover"
                disabled={!current}
                aria-label="再生中のアルバムを表示"
                onClick={() => current && openAlbum(current.album.id)}
              >
                <RemoteCover album={current?.album} />
              </button>
              <span className="remote-play-status">{statusText}</span>
              <h2>{currentTitle}</h2>
              <p>
                {current?.album.title ??
                  (local
                    ? '音楽はこの端末から再生します'
                    : '音楽はPCから再生します')}
                {showNextPlayback && <PlaybackNext next={nextPlayback} />}
              </p>
            </section>
            <footer
              ref={playerPanel}
              {...(compactPlayer ? miniPlayerSwipe : {})}
              className={`remote-player ${compactPlayer ? 'remote-compact-player' : ''} ${modalPlayerOpen ? 'remote-obscured' : ''}`}
              role="contentinfo"
              aria-label="再生操作"
              aria-disabled={(!local && !compactPlayer && pending) || undefined}
            >
              {!modalPlayerOpen && playbackNotice}
              {compactPlayer ? (
                <>
                  <div
                    className={`remote-compact-timeline${sharedLibrary ? ' portable-compact-timeline' : ''}`}
                  >
                    {compactCountdown != null ? (
                      <div
                        className="portable-compact-timer"
                        role="timer"
                        aria-label="再生開始までの待ち時間"
                      >
                        <span>
                          <Timer size={15} aria-hidden="true" />
                          再生開始まで
                        </span>
                        <span>
                          <strong>{compactCountdown}</strong> 秒
                        </span>
                      </div>
                    ) : sharedLibrary ? (
                      seekControl()
                    ) : (
                      <>
                        <span aria-hidden="true">
                          {time(player?.position ?? 0)}
                        </span>
                        <div
                          className="remote-compact-progress"
                          role="progressbar"
                          aria-label="再生位置"
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-valuenow={Math.round(progressPercent)}
                          aria-valuetext={`${time(player?.position ?? 0)} / ${time(player?.duration ?? 0)}`}
                        >
                          <span style={{ width: `${progressPercent}%` }} />
                        </div>
                        <span aria-hidden="true">
                          {time(player?.duration ?? 0)}
                        </span>
                      </>
                    )}
                  </div>
                  <div className="remote-compact-bar">
                    <button
                      ref={playerDetailsTrigger}
                      type="button"
                      className="remote-compact-track"
                      aria-label="再生詳細を開く"
                      aria-describedby={
                        playerTagPriority
                          ? playerTrackLabelId
                          : showNextPlayback
                            ? nextLabelId
                            : undefined
                      }
                      aria-haspopup="dialog"
                      aria-expanded={playerExpanded}
                      aria-controls={
                        playerExpanded ? playerDetailsId : undefined
                      }
                      onMouseDown={preventPlaybackButtonFocus}
                      onClick={() => setPlayerExpanded(true)}
                    >
                      <RemoteCover album={current?.album} />
                      <span
                        id={playerTagPriority ? playerTrackLabelId : undefined}
                      >
                        {playerTagTitle || (
                          <>
                            {playerTrackTitle}
                            <small
                              title={
                                compactCountdown == null
                                  ? statusText
                                  : undefined
                              }
                            >
                              {loadingTrack ||
                              (!sharedLibrary && player?.waiting != null) ||
                              player?.fading ||
                              fadeText
                                ? statusText
                                : (current?.album.title ??
                                  (local
                                    ? '音楽はこの端末から再生します'
                                    : '音楽はPCから再生します'))}
                            </small>
                            {showNextPlayback && (
                              <PlaybackNext
                                next={nextPlayback}
                                id={nextLabelId}
                              />
                            )}
                          </>
                        )}
                      </span>
                    </button>
                    <div
                      className="remote-compact-buttons"
                      data-playback-shortcut
                      aria-disabled={(!local && pending) || undefined}
                    >
                      <button
                        className={`remote-icon${compactCountdown != null ? ' portable-compact-start' : ''}`}
                        aria-label={
                          compactCountdown != null
                            ? '今すぐ再生'
                            : player?.waiting != null
                              ? '開始待ちを中止'
                              : player?.playing
                                ? '一時停止'
                                : '再生'
                        }
                        title={
                          compactCountdown != null ? '今すぐ再生' : undefined
                        }
                        disabled={disabled || loadingTrack || !player?.trackId}
                        onClick={() =>
                          void command({
                            type:
                              compactCountdown != null ? 'startNow' : 'toggle',
                          })
                        }
                      >
                        {compactCountdown == null && player?.waiting != null ? (
                          <Square size={21} />
                        ) : compactCountdown == null && player?.playing ? (
                          <Pause size={23} fill="currentColor" />
                        ) : (
                          <Play size={23} fill="currentColor" />
                        )}
                      </button>
                      <button
                        className="remote-icon"
                        aria-label={
                          compactCountdown != null ? '開始待ちを中止' : '停止'
                        }
                        title={
                          compactCountdown != null
                            ? '開始待ちを中止'
                            : undefined
                        }
                        disabled={disabled || !player?.trackId}
                        onClick={() =>
                          void command({
                            type: compactCountdown != null ? 'toggle' : 'stop',
                          })
                        }
                      >
                        <Square size={20} />
                      </button>
                    </div>
                  </div>
                </>
              ) : (
                <>
                  <div className="remote-mini-track">
                    {infoToggleOnLeft && infoToggle}
                    {dockedPlayer ? (
                      <button
                        type="button"
                        className="portable-mini-track-content"
                        aria-label="再生中のアルバムを開く"
                        aria-describedby={
                          playerTagPriority ? playerTrackLabelId : undefined
                        }
                        title={
                          current ? `${current.album.title}を開く` : undefined
                        }
                        disabled={!current}
                        onMouseDown={preventPlaybackButtonFocus}
                        onClick={openPlayingAlbum}
                      >
                        <RemoteCover album={current?.album} />
                        <span
                          id={
                            playerTagPriority ? playerTrackLabelId : undefined
                          }
                        >
                          {playerTagTitle || (
                            <>
                              {playerTrackTitle}
                              {current && (
                                <small className="remote-play-status">
                                  {statusText}
                                </small>
                              )}
                            </>
                          )}
                        </span>
                      </button>
                    ) : (
                      <>
                        <button
                          disabled={!current}
                          aria-label="再生中のアルバムを開く"
                          aria-describedby={
                            showNextPlayback ? nextLabelId : undefined
                          }
                          onClick={() => current && openAlbum(current.album.id)}
                        >
                          <RemoteCover album={current?.album} />
                          <span>
                            {playerTrackTitle}
                            <small>
                              {current?.album.title ??
                                (local
                                  ? '音楽はこの端末から再生します'
                                  : '音楽はPCから再生します')}
                            </small>
                            {showNextPlayback && (
                              <PlaybackNext
                                next={nextPlayback}
                                id={nextLabelId}
                              />
                            )}
                          </span>
                        </button>
                        <span className="remote-play-status">
                          {statusText}
                          <small>{MODE_LABELS[player?.mode ?? 'single']}</small>
                        </span>
                      </>
                    )}
                  </div>
                  {playbackControls}
                  {!infoToggleOnLeft && infoToggle}
                </>
              )}
            </footer>
            {(compactPlayer || dockedPlayer) && playerExpanded && (
              <PlayerDetails
                id={playerDetailsId}
                docked={dockedPlayer}
                side={playerDetailsSide}
                onSideChange={onPlayerDetailsSideChange}
                trigger={playerDetailsTrigger}
                onClose={() => setPlayerExpanded(false)}
                onShowTags={
                  detailTags.length
                    ? () =>
                        setTrackOtherTags({
                          title: currentTitle,
                          tags: detailTags,
                          label: 'タグ',
                        })
                    : undefined
                }
              >
                <section
                  className="remote-player-detail-art"
                  aria-label="再生中の曲"
                >
                  <div className="remote-player-detail-jacket">
                    <RemoteCover album={current?.album} />
                    {countdownOnArtwork && countdown}
                  </div>
                  <span
                    className={`remote-play-status${countdownOnArtwork && countdown ? ' remote-obscured' : ''}`}
                  >
                    {statusText}
                  </span>
                  {currentTagHeading ? (
                    <>
                      <h3
                        className="remote-player-detail-tag-heading"
                        title={currentTagHeading}
                      >
                        {currentTagHeading}
                      </h3>
                      <span
                        className="remote-player-detail-original-title"
                        title={currentTitle}
                      >
                        {currentTitle}
                      </span>
                    </>
                  ) : sharedLibrary ? (
                    <ScrollingTrackTitle title={currentTitle} />
                  ) : (
                    <h3>{currentTitle}</h3>
                  )}
                  <div
                    className="remote-player-detail-meta"
                    data-tag-priority={currentTagHeading ? true : undefined}
                  >
                    {sharedLibrary && current ? (
                      <button
                        type="button"
                        className="portable-player-album-link"
                        aria-label={`${current.album.title}を開く`}
                        title={`${current.album.title}を開く`}
                        onMouseDown={preventPlaybackButtonFocus}
                        onClick={openPlayingAlbum}
                      >
                        <span>{current.album.title}</span>
                        <ChevronRight size={16} aria-hidden="true" />
                      </button>
                    ) : (
                      <button disabled={!current} onClick={openPlayingAlbum}>
                        {current?.album.title ??
                          (local
                            ? '音楽はこの端末から再生します'
                            : '音楽はPCから再生します')}
                      </button>
                    )}
                    {detailPreviewTags.length > 0 && (
                      <div
                        className="remote-player-detail-tags"
                        role="group"
                        aria-label={`タグ ${detailPreviewTags.join('、')}`}
                      >
                        <TrackTagPreview tags={detailPreviewTags} />
                      </div>
                    )}
                    {playerTagPriority && current && (
                      <TrackBpm
                        value={current.track.bpm}
                        tags={current.track.tags}
                        unit={tempoUnit}
                      />
                    )}
                  </div>
                  {showNextPlayback && <PlaybackNext next={nextPlayback} />}
                  {!session?.controlId && (
                    <p>
                      {session?.controller
                        ? `${session.controller.name}が操作中です`
                        : '操作するには一覧画面で操作権を取得してください'}
                    </p>
                  )}
                </section>
                {dockedPlayer ? (
                  <div
                    className="portable-info-controls"
                    aria-disabled={(!local && pending) || undefined}
                  >
                    {playbackNotice}
                    {transportControls(true)}
                    {playerTimeline('パネルの再生位置')}
                    {reservationControls}
                    {playbackAdjustments}
                  </div>
                ) : (
                  <div
                    className="remote-player-detail-controls"
                    role="contentinfo"
                    aria-label="再生操作"
                    aria-disabled={(!local && pending) || undefined}
                  >
                    {playbackNotice}
                    {playbackControls}
                  </div>
                )}
              </PlayerDetails>
            )}
          </aside>
        </div>

        {settingsFor &&
          settingsFor === session?.controlId &&
          player?.settings &&
          phase === 'connected' && (
            <RemoteSettingsDialog
              local={local}
              settings={player.settings}
              leadInEnabled={local ? leadInEnabled : undefined}
              disabled={disabled}
              busy={pending}
              onSave={(value, leadIn) =>
                command({ type: 'settings', value }, leadIn)
              }
              onClose={() => setSettingsFor(null)}
            />
          )}
        {ownershipAction && phase === 'connected' && (
          <OwnershipConfirmation
            action={ownershipAction}
            returnFocusRef={ownershipTrigger}
            busy={pending}
            disabled={
              ownershipAction.type === 'claim' &&
              (!session?.enabled || !player?.ready)
            }
            onCancel={() => setOwnershipAction(null)}
            onConfirm={() => void ownership(ownershipAction)}
          />
        )}
        {collectionEditor && collections && client?.collections && (
          <RemoteCollectionEditor
            key={`${collectionEditor.kind}:${collectionEditor.id}`}
            draft={collectionEditor}
            snapshot={collections}
            activeEntryId={client.collections.activeEntryId()}
            onClose={() => setCollectionEditor(null)}
            onSave={async (details) => {
              if (!client.collections) return
              const id =
                collectionEditor.kind === 'playlists'
                  ? await client.collections.savePlaylist(
                      collectionEditor.id,
                      details,
                    )
                  : await client.collections.saveGroup(
                      collectionEditor.id,
                      details,
                    )
              if (collectionEditor.kind === 'playlists') setPlaylistId(id)
              else setSelectedGroupId(id)
              setQuery('')
              setCollectionEditor(null)
            }}
          />
        )}
        {trackOtherTags && (
          <TrackOtherTagsDialog
            details={trackOtherTags}
            onClose={() => setTrackOtherTags(null)}
          />
        )}
        {playlistTrack && client?.collections && (
          <RemotePlaylistAdd
            track={playlistTrack}
            manager={client.collections}
            onClose={() => setPlaylistTrack(null)}
            onAdded={() => {
              setPlaylistTrack(null)
              onNotice?.(
                'success',
                `「${playlistTrack.title}」をプレイリストに追加しました。`,
              )
            }}
          />
        )}
      </div>
    </CoverLoaderContext.Provider>
  )
}

function PlayerDetails({
  id,
  docked,
  side,
  onSideChange,
  trigger,
  children,
  onClose,
  onShowTags,
}: {
  id: string
  docked: boolean
  side: PlayerDetailsSide
  onSideChange?: (side: PlayerDetailsSide) => void
  trigger: RefObject<HTMLButtonElement | null>
  children: ReactNode
  onClose: () => void
  onShowTags?: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const dismissedWithPointer = useRef(false)
  const actions = useRemoteActionMenu()
  const switchSide = docked ? onSideChange : undefined
  const nextSide = side === 'left' ? 'right' : 'left'
  const SideIcon = nextSide === 'left' ? PanelLeft : PanelRight
  const detailsSwipe = useSwipe('down', () => {
    dismissedWithPointer.current = true
    onClose()
  })
  useEffect(() => {
    if (docked) return
    const element = dialog.current
    const returnFocus = trigger.current
    element?.showModal()
    heading.current?.focus({ preventScroll: true })
    return () => {
      element?.close()
      if (!dismissedWithPointer.current && returnFocus?.isConnected) {
        returnFocus.focus({ preventScroll: true })
      }
    }
  }, [docked, trigger])
  return (
    <dialog
      ref={dialog}
      id={id}
      open={docked || undefined}
      className={`remote-player-details${docked ? ' portable-player-info' : ''}`}
      aria-labelledby={`${id}-title`}
      aria-modal={!docked}
      onKeyDown={(event) => {
        if (!docked || event.key !== 'Escape' || event.defaultPrevented) return
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
    >
      <header {...(!docked ? detailsSwipe : {})}>
        <button
          {...(docked
            ? playerInfoButtonProps
            : { onMouseDown: preventPlaybackButtonFocus })}
          className="remote-icon"
          aria-label="再生詳細を閉じる"
          onClick={(event) => {
            dismissedWithPointer.current = event.detail > 0
            onClose()
          }}
        >
          {docked ? <X size={19} /> : <ChevronDown size={24} />}
        </button>
        <h2 ref={heading} id={`${id}-title`} tabIndex={docked ? undefined : -1}>
          {docked ? '曲の情報' : '再生コントロール'}
        </h2>
        <div className="remote-player-detail-actions">
          {(onShowTags || switchSide) && (
            <details
              ref={actions}
              className="remote-track-actions"
              onKeyDown={(event) => {
                if (event.key === 'Escape' && actions.current?.open) {
                  event.preventDefault()
                  event.stopPropagation()
                  actions.current.open = false
                  actions.current.querySelector('summary')?.focus()
                }
              }}
            >
              <summary
                role="button"
                aria-label={
                  docked ? '曲の情報のメニュー' : '再生中の曲のメニュー'
                }
              >
                <MoreHorizontal size={21} />
              </summary>
              <div className="remote-track-menu">
                {switchSide && (
                  <button
                    type="button"
                    onMouseDown={preventPlaybackButtonFocus}
                    onClick={(event) => {
                      const menu = actions.current!
                      menu.open = false
                      if (event.detail === 0)
                        menu
                          .querySelector('summary')
                          ?.focus({ preventScroll: true })
                      switchSide(nextSide)
                    }}
                  >
                    <SideIcon size={18} aria-hidden="true" />
                    曲の情報を{nextSide === 'left' ? '左' : '右'}に表示
                  </button>
                )}
                {onShowTags && (
                  <button
                    type="button"
                    onClick={() => {
                      const menu = actions.current!
                      menu.open = false
                      menu
                        .querySelector('summary')
                        ?.focus({ preventScroll: true })
                      onShowTags()
                    }}
                  >
                    <Tag size={18} />
                    タグ一覧
                  </button>
                )}
              </div>
            </details>
          )}
        </div>
      </header>
      <div className="remote-player-details-body">{children}</div>
    </dialog>
  )
}

function AudioIndicator() {
  return (
    <span className="remote-playing-indicator">
      <i />
      <i />
      <i />
    </span>
  )
}

function OwnershipConfirmation({
  action,
  returnFocusRef,
  busy,
  disabled,
  onCancel,
  onConfirm,
}: {
  action: OwnershipAction
  returnFocusRef: RefObject<HTMLButtonElement | null>
  busy: boolean
  disabled: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const owner = action.type === 'claim' ? action.controller?.name : null
  const releasing = action.type === 'release'
  useEffect(() => {
    const element = dialog.current
    const trigger = returnFocusRef.current
    element?.showModal()
    return () => {
      element?.close()
      trigger?.focus({ preventScroll: true })
    }
  }, [returnFocusRef])
  return (
    <dialog
      ref={dialog}
      className="remote-takeover"
      aria-labelledby="remote-ownership-title"
      onCancel={(event) => {
        event.preventDefault()
        if (!busy) onCancel()
      }}
    >
      <h2 id="remote-ownership-title">
        {releasing
          ? '操作を解除しますか？'
          : owner
            ? '操作を引き継ぎますか？'
            : 'PCの操作権'}
      </h2>
      {releasing ? (
        <p>この端末の操作権を解除します。PCでの再生は続きます。</p>
      ) : owner ? (
        <>
          <p>現在は「{owner}」が操作中です。この端末に切り替えます。</p>
          <p>音楽はそのまま流れ、元の端末は操作待ちに戻ります。</p>
        </>
      ) : (
        <p>現在、操作中の端末はありません。</p>
      )}
      <div>
        <button disabled={busy} autoFocus onClick={onCancel}>
          キャンセル
        </button>
        <button
          className="remote-primary"
          disabled={busy || disabled}
          onClick={onConfirm}
        >
          {releasing ? '操作を解除' : owner ? '引き継ぐ' : '操作する'}
        </button>
      </div>
    </dialog>
  )
}

function useRangeAcknowledgement(
  value: number,
  context: string | null,
  tolerance: number,
) {
  const [request, setRequest] = useState<{
    value: number
    previousValue: number
    context: string | null
    accepted: boolean
  } | null>(null)
  const active = !!context && request?.context === context
  const confirmed =
    active &&
    request.accepted &&
    (value !== request.previousValue || value === request.value) &&
    Math.abs(value - request.value) <= tolerance

  useLayoutEffect(() => {
    if (!request) return
    const clear = () =>
      setRequest((current) => (current === request ? null : current))
    if (!active || confirmed) {
      clear()
      return
    }
    // The PC can acknowledge a command before publishing the updated value.
    if (request.accepted) {
      const timeout = setTimeout(clear, 1500)
      return () => clearTimeout(timeout)
    }
  }, [request, active, confirmed])

  const pending = active && !confirmed
  return {
    value: pending ? request.value : value,
    pending,
    clear: () => setRequest(null),
    begin(requestedValue: number) {
      const update = {
        value: requestedValue,
        previousValue: value,
        context,
        accepted: false,
      }
      setRequest(update)
      return (accepted: boolean) =>
        setRequest((current) => {
          if (current !== update) return current
          return accepted ? { ...update, accepted: true } : null
        })
    },
  }
}

function CommitRange({
  label,
  value,
  max,
  step,
  disabled,
  onCommit,
}: {
  label: string
  value: number
  max: number
  step: number
  disabled: boolean
  onCommit: (value: number) => void
}) {
  const [draft, setDraft] = useState<number | null>(null)
  function commit(value: number) {
    onCommit(value)
    setDraft(null)
  }
  return (
    <input
      type="range"
      aria-label={label}
      min={0}
      max={max}
      step={step}
      value={draft ?? Math.min(value, max)}
      disabled={disabled}
      onChange={(event) => setDraft(Number(event.target.value))}
      onPointerUp={(event) => commit(Number(event.currentTarget.value))}
      onPointerCancel={() => setDraft(null)}
      onBlur={() => setDraft(null)}
      onKeyUp={(event) => {
        if (
          [
            'ArrowLeft',
            'ArrowRight',
            'ArrowUp',
            'ArrowDown',
            'Home',
            'End',
          ].includes(event.key)
        )
          commit(Number(event.currentTarget.value))
      }}
    />
  )
}
