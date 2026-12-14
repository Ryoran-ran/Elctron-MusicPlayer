import { version } from '../package.json'
import { UpdatePanel } from './components/UpdatePanel'
import { ToastViewport } from './components/ToastViewport'
import { ToastStore } from './components/toast-store'
import { createPortal } from 'react-dom'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  ArrowLeft,
  ArrowUpRight,
  Disc3,
  FolderOpen,
  Folder,
  Grid2X2,
  ImagePlus,
  Library,
  LoaderCircle,
  Music2,
  Play,
  RefreshCw,
  X,
  Download,
  Upload,
  Pencil,
  Plus,
  Trash2,
  RotateCcw,
  Move,
  ListMusic,
  ListChecks,
  ListPlus,
  Clock,
  Tablet,
  Unplug,
  Settings,
  Tag,
  Info,
  PanelLeftClose,
  PanelLeftOpen,
} from 'lucide-react'
import type {
  Album,
  AlbumDetails,
  LibrarySnapshot,
  LibraryApi,
  Track,
  TrackDetails,
} from '../shared/types'
import { coverUrl, mediaUrl } from '../shared/types'
import { Cover } from './components/Cover'
import { HistoryPanel } from './components/HistoryPanel'
import { recordHistory } from './features/player/history'
import { AppIcon } from './components/AppIcon'
import { BackupPanel } from './components/BackupPanel'
import { SettingsPanel } from './components/SettingsPanel'
import type { BackupProgress, RestoreResult } from '../shared/backup'
import { ImportProgressPanel } from './components/ImportProgress'
import { AudioDropZone } from './components/AudioDropZone'
import { AudioImportDialog } from './components/AudioImportDialog'
import {
  GroupsView,
  GroupEditor,
  GroupDeletion,
  type GroupEditorDraft,
} from './components/Groups'
import type { AlbumGroup, AlbumGroupDetails } from '../shared/groups'
import type { AudioImportDraft, ImportProgress } from '../shared/import'
import { Player, formatTime } from './components/Player'
import { PlaybackSettingsDialog } from './components/PlaybackSettings'
import { usePlayer } from './features/player/usePlayer'
import { usePlaybackShortcuts } from './features/player/usePlaybackShortcuts'
import { useRemoteHost } from './features/player/useRemoteHost'
import { RemoteConnection } from './components/RemoteConnection'
import { AlbumEditor } from './components/AlbumEditor'
import { AlbumSearch } from './components/AlbumSearch'
import { AlbumTrackCsvDialog } from './components/AlbumTrackCsvDialog'
import {
  DanceStyleBatchDialog,
  danceStyleBatchLabel,
} from './components/DanceStyleBatchDialog'
import { useTrackSelection } from './components/useTrackSelection'
import { ALBUM_CSV_EXPORT, ALBUM_CSV_IMPORT } from '../shared/album-track-csv'
import { CoverEditor } from './components/CoverEditor'
import {
  PlaylistAddDialog,
  PlaylistDeleteDialog,
  PlaylistNameDialog,
  PlaylistView,
} from './components/Playlists'
import type { Playlist, PlaylistDetails } from '../shared/playlists'
import { TrackMenu, type TrackMenuItem } from './components/TrackMenu'
import { TrackBpm } from './components/TrackBpm'
import type { TempoUnit } from '../shared/tempo'
import {
  TrackOtherTagsDialog,
  TrackTagTitle,
  type TrackOtherTagDetails,
} from './components/TrackOtherTags'
import { ReservationDialog, ReservationStatus } from './components/Reservations'
import type { CoverAdjustment } from '../shared/cover'
import {
  AlbumDeletion,
  TrackEditor,
  TrackDeletion,
  DeletedTracks,
} from './components/TrackDialogs'
import { errorMessage } from './utils/errors'
import { TagFilter, TagList } from './components/Tags'
import {
  albumDanceStyles,
  albumMatchesTags,
  matchesAlbumTrack,
  otherTrackTags,
  trackMatchesTags,
  trackTagHeading,
  uniqueTags,
  type DanceStyle,
} from '../shared/tags'

import {
  desktopViewSchema,
  readViewState,
  useRestoreViewScroll,
  useSaveViewState,
} from './features/library/view-state'

const desktopViewKey = 'dance-desktop-library-view-v1'

export default function App() {
  const [library, setLibrary] = useState<LibrarySnapshot | null>(null)
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [busyState, setBusy] = useState(true)
  const [importProgress, setImportProgress] = useState<ImportProgress | null>(
    null,
  )
  const [audioImportDraft, setAudioImportDraft] =
    useState<AudioImportDraft | null>(null)
  const preparingAudio = useRef(false)
  const [cancellingImportId, setCancellingImportId] = useState<string | null>(
    null,
  )
  const [backupProgress, setBackupProgress] = useState<BackupProgress | null>(
    null,
  )
  const [showBackup, setShowBackup] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [showPlaybackSettings, setShowPlaybackSettings] = useState(false)
  const [showUpdates, setShowUpdates] = useState(false)
  const [showHistory, setShowHistory] = useState(false)
  useEffect(() => {
    const record = (detail: string) =>
      recordHistory({
        kind: 'error',
        track: null,
        position: null,
        speed: null,
        detail: detail.slice(0, 2000),
      })
    const error = (event: ErrorEvent) =>
      record(event.message || '画面で予期しないエラーが発生しました。')
    const rejection = (event: PromiseRejectionEvent) =>
      record(errorMessage(event.reason))
    window.addEventListener('error', error)
    window.addEventListener('unhandledrejection', rejection)
    return () => {
      window.removeEventListener('error', error)
      window.removeEventListener('unhandledrejection', rejection)
    }
  }, [])
  const [showRemote, setShowRemote] = useState<'connect' | 'devices' | null>(
    null,
  )
  const busy = busyState || importProgress !== null || backupProgress !== null
  const [ready, setReady] = useState(false)
  const [startupNotice, setStartupNotice] = useState<string | null>(null)
  const toasts = useMemo(() => new ToastStore(1), [])
  const playerBarRef = useRef<HTMLElement>(null)
  useEffect(() => toasts.activate(), [toasts])
  const [enlarged, setEnlarged] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [editingAlbum, setEditingAlbum] = useState<Album | null>(null)
  const [adjustingCover, setAdjustingCover] = useState<Album | null>(null)
  const [editingTrack, setEditingTrack] = useState<Track | null>(null)
  const [csvAlbumId, setCsvAlbumId] = useState<number | null>(null)
  const [trackOtherTags, setTrackOtherTags] =
    useState<TrackOtherTagDetails | null>(null)
  const [deletingAlbum, setDeletingAlbum] = useState<{
    album: Album
    token: string
  } | null>(null)
  const [deletingTrack, setDeletingTrack] = useState<Track | null>(null)
  const [showDeleted, setShowDeleted] = useState(false)
  const [showPlaylists, setShowPlaylists] = useState(false)
  const [showGroups, setShowGroups] = useState(false)
  const [selectedGroupId, setSelectedGroupId] = useState<number | null>(null)
  const [groupDraft, setGroupDraft] = useState<GroupEditorDraft | null>(null)
  const [deletingGroup, setDeletingGroup] = useState<AlbumGroup | null>(null)
  const [selectedPlaylistId, setSelectedPlaylistId] = useState<number | null>(
    null,
  )
  const [playlistDraft, setPlaylistDraft] = useState<{
    id: number | null
    details: PlaylistDetails
  } | null>(null)
  const [addingToPlaylist, setAddingToPlaylist] = useState<{
    trackIds?: number[]
    playlistId?: number
  } | null>(null)
  const [deletingPlaylist, setDeletingPlaylist] = useState<Playlist | null>(
    null,
  )
  const [selectingTracks, setSelectingTracks] = useState(false)
  const {
    ids: selectedTrackIds,
    change: changeTrackSelection,
    include: includeTracks,
    clear: clearTrackSelection,
  } = useTrackSelection()
  const [danceStyleBatchAlbumId, setDanceStyleBatchAlbumId] = useState<
    number | null
  >(null)
  const [reservingTrackId, setReservingTrackId] = useState<number | null>(null)
  const [tagFilters, setTagFilters] = useState<string[]>([])
  const [albumSearch, setAlbumSearch] = useState<{
    query: string
    styles: DanceStyle[]
  }>({ query: '', styles: [] })
  const [tagPriority, setTagPriority] = useState(false)
  const [tempoUnit, setTempoUnit] = useState<TempoUnit>('bpm')
  const [showOtherTagSuggestions, setShowOtherTagSuggestions] = useState(true)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const scrollRef = useRef<HTMLElement | null>(null)
  const shelfScroll = useRef(0)
  const groupScroll = useRef(0)
  const returningToGroup = useRef(false)
  const [restoredScroll, setRestoredScroll] = useState<number | null>(null)
  useRestoreViewScroll(scrollRef, restoredScroll)
  const reportError = useCallback(
    (message: string) => toasts.push('error', message),
    [toasts],
  )
  const player = usePlayer(reportError, library)
  const remote = useRemoteHost(player, library, ready, busy)
  usePlaybackShortcuts(
    ready && player.selection !== null && !remote.status.controlled,
    player.toggle,
    player.stop,
  )
  const { restore, clear } = player
  useEffect(() => {
    if (!remote.status.controlled) return
    setShowBackup(false)
    setShowSettings(false)
    setShowPlaybackSettings(false)
    setShowHistory(false)
    setEnlarged(false)
    setEditingAlbum(null)
    setAdjustingCover(null)
    setEditingTrack(null)
    setCsvAlbumId(null)
    setDanceStyleBatchAlbumId(null)
    setDeletingTrack(null)
    setShowDeleted(false)
    setPlaylistDraft(null)
    setAddingToPlaylist(null)
    setDeletingPlaylist(null)
    setReservingTrackId(null)
    setGroupDraft(null)
    setDeletingGroup(null)
    setAudioImportDraft(null)
  }, [remote.status.controlled])
  const selected =
    library?.albums.find((album) => album.id === selectedId) ?? null
  const danceStyleBatchAlbum = library?.albums.find(
    (album) => album.id === danceStyleBatchAlbumId,
  )
  const csvAlbum = library?.albums.find((album) => album.id === csvAlbumId)
  const selectedPlaylist = library?.playlists.find(
    (item) => item.id === selectedPlaylistId,
  )
  const selectedGroup = library?.groups.find(
    (group) => group.id === selectedGroupId,
  )
  useSaveViewState(
    desktopViewKey,
    ready && library
      ? {
          root: library.root,
          tab: showGroups ? 'groups' : showPlaylists ? 'playlists' : 'albums',
          albumPath:
            showGroups || showPlaylists ? null : (selected?.folderPath ?? null),
          groupId: showPlaylists ? null : (selectedGroup?.id ?? null),
          playlistId: showPlaylists ? (selectedPlaylist?.id ?? null) : null,
          tags: tagFilters,
          shelfScroll: shelfScroll.current,
          groupScroll: groupScroll.current,
        }
      : null,
    scrollRef,
  )
  const pickedTracks =
    selected?.tracks.filter(
      (track) => selectedTrackIds.includes(track.id) && !track.missing,
    ) ?? []
  const trackCount =
    library?.albums.reduce((count, album) => count + album.tracks.length, 0) ??
    0
  const allTags = uniqueTags(
    library?.albums.flatMap((album) => [
      ...album.tags,
      ...album.tracks.flatMap((track) => track.tags),
    ]) ?? [],
  ).sort((a, b) => a.localeCompare(b, 'ja'))
  const filteredAlbums =
    library?.albums.filter((album) => albumMatchesTags(album, tagFilters)) ?? []
  const styleOptions = useMemo(
    () => albumDanceStyles(selected?.tracks ?? []),
    [selected],
  )
  const selectedStyles = useMemo(
    () => albumSearch.styles.filter((style) => styleOptions.includes(style)),
    [albumSearch.styles, styleOptions],
  )
  const albumQuery = albumSearch.query.normalize('NFKC').toLowerCase().trim()
  const filteredTracks = useMemo(
    () =>
      selected?.tracks.filter(
        (track) =>
          matchesAlbumTrack(
            track,
            selected.title,
            albumQuery,
            selectedStyles,
          ) && trackMatchesTags(selected, track, tagFilters),
      ) ?? [],
    [selected, albumQuery, selectedStyles, tagFilters],
  )
  const albumTrackIds = useMemo(
    () =>
      selectedStyles.length
        ? new Set(filteredTracks.map((track) => track.id))
        : undefined,
    [filteredTracks, selectedStyles.length],
  )
  const matchingTracks = tagFilters.length
    ? filteredAlbums.flatMap((album) =>
        album.tracks
          .filter((track) => trackMatchesTags(album, track, tagFilters))
          .map((track) => ({ album, track })),
      )
    : []

  useEffect(() => {
    let active = true
    setReady(false)
    if (!window.libraryApi) {
      setStartupNotice(
        'Electronアプリから起動してください。ターミナルで npm run dev を実行します。',
      )
      setBusy(false)
      return
    }
    const methods: (keyof LibraryApi)[] = [
      'initialize',
      'openPortablePreview',
      'getUpdateInfo',
      'checkForUpdates',
      'openReleasePage',
      'recordHistory',
      'getHistory',
      'setHistoryEnabled',
      'exportHistory',
      'getRemoteStatus',
      'startRemote',
      'copyRemoteUrl',
      'setPortableRemoteEnabled',
      'disconnectRemote',
      'stopRemote',
      'forgetRemoteDevice',
      'renameRemoteDevice',
      'onRemoteStatus',
      'publishRemotePlayback',
      'onRemoteCommand',
      'completeRemoteCommand',
      'importAudio',
      'chooseAudioImport',
      'prepareDroppedAudio',
      'confirmAudioImport',
      'discardAudioImport',
      'getImportProgress',
      'onImportProgress',
      'cancelImport',
      'createBackup',
      'chooseBackup',
      'restoreBackup',
      'openBackupFolder',
      'getBackupProgress',
      'onBackupProgress',
      'cancelBackup',
      'updateAlbum',
      'addTracks',
      'updateTrack',
      'exportAlbumTrackCsv',
      'previewAlbumTrackCsv',
      'applyAlbumTrackCsv',
      'setAlbumDanceStyle',
      'deleteAlbum',
      'deleteTrack',
      'purgeTrack',
      'purgeDeletedTracks',
      'restoreTrack',
      'showTrackInFolder',
      'openAlbumFolder',
      'rescan',
      'chooseCover',
      'importCover',
      'adjustCover',
      'savePlaylist',
      'deletePlaylist',
      'saveGroup',
      'deleteGroup',
      'savePreferences',
      'saveTagPriority',
      'saveTempoUnit',
      'saveOtherTagSuggestions',
    ]
    if (
      methods.some((method) => typeof window.libraryApi[method] !== 'function')
    ) {
      setStartupNotice(
        'アプリの更新を反映するため、アプリを完全に終了してから起動し直してください。開発中の場合はターミナルの起動処理も停止し、npm run dev を実行し直してください。',
      )
      setBusy(false)
      return
    }
    let receivedProgress = false
    const unsubscribeImport = window.libraryApi.onImportProgress((progress) => {
      receivedProgress = true
      if (active) setImportProgress(progress)
    })
    const unsubscribePortableAlbum =
      window.libraryApi.onPortableAlbumImported?.((snapshot) => {
        if (!active) return
        setLibrary((current) =>
          current?.token === snapshot.token ? snapshot : current,
        )
        const result = snapshot.importSummary
        if (result)
          toasts.push(
            result.imported ? 'success' : 'info',
            `スマホから${result.imported}曲を取り込みました。${result.skipped}曲は取り込み済みです。`,
          )
      })
    let receivedBackup = false
    const unsubscribeBackup = window.libraryApi.onBackupProgress((progress) => {
      receivedBackup = true
      if (active) {
        setBackupProgress(progress)
        if (progress) setShowBackup(true)
      }
    })
    void Promise.all([
      window.libraryApi.initialize(),
      window.libraryApi.getImportProgress(),
      window.libraryApi.getBackupProgress(),
    ])
      .then(([state, progress, backup]) => {
        if (!active) return
        if (!receivedProgress) setImportProgress(progress)
        if (!receivedBackup) {
          setBackupProgress(backup)
          if (backup) setShowBackup(true)
        }
        setLibrary(state.library)
        const view = readViewState(desktopViewKey, desktopViewSchema)
        if (view && state.library && view.root === state.library.root) {
          const { albums, groups, playlists } = state.library
          const group = groups.find((group) => group.id === view.groupId)
          const playlist = playlists.find(
            (playlist) => playlist.id === view.playlistId,
          )
          const album = albums.find(
            (album) => album.folderPath === view.albumPath,
          )
          const showGroups =
            view.tab === 'groups' || (!!group && !album && !!view.albumPath)
          const showPlaylists = view.tab === 'playlists'
          setShowGroups(showGroups)
          setShowPlaylists(showPlaylists)
          setSelectedGroupId(group?.id ?? null)
          setSelectedPlaylistId(playlist?.id ?? null)
          setSelectedId(album?.id ?? null)
          const availableTags = new Set(
            albums.flatMap((album) => [
              ...album.tags,
              ...album.tracks.flatMap((track) => track.tags),
            ]),
          )
          setTagFilters(view.tags.filter((tag) => availableTags.has(tag)))
          const hasView =
            (!view.albumPath || !!album) &&
            (view.tab !== 'groups' || !view.groupId || !!group) &&
            (view.tab !== 'playlists' || !view.playlistId || !!playlist)
          shelfScroll.current =
            !showGroups && !showPlaylists && !album && hasView
              ? view.scroll
              : view.shelfScroll
          groupScroll.current = view.groupScroll ?? 0
          setRestoredScroll(hasView ? view.scroll : 0)
        }
        restore(state.preferences)
        setTagPriority(state.preferences.tagPriority)
        setTempoUnit(state.preferences.tempoUnit)
        setShowOtherTagSuggestions(state.preferences.showOtherTagSuggestions)
        setSidebarCollapsed(state.preferences.sidebarCollapsed)
        setStartupNotice(state.library ? null : state.notice)
        if (state.library && state.notice) toasts.push('info', state.notice)
        setReady(true)
      })
      .catch((error: unknown) => {
        if (active) setStartupNotice(errorMessage(error))
      })
      .finally(() => {
        if (active) setBusy(false)
      })
    return () => {
      active = false
      unsubscribeImport()
      unsubscribePortableAlbum?.()
      unsubscribeBackup()
    }
  }, [restore, toasts])

  useEffect(() => {
    if (!ready) return
    void window.libraryApi
      .savePreferences({
        speed: player.speed,
        volume: player.volume,
        playbackMode: player.playbackMode,
        startDelay: player.startDelay,
        trackGap: player.trackGap,
        startDelayEnabled: player.startDelayEnabled,
        trackGapEnabled: player.trackGapEnabled,
        selectOnly: player.selectOnly,
        fadeOutEnabled: player.fadeOutEnabled,
        fadeOutAfter: player.fadeOutAfter,
      })
      .catch(() => reportError('再生設定を保存できませんでした。'))
  }, [
    player.speed,
    player.volume,
    player.playbackMode,
    player.startDelay,
    player.trackGap,
    player.startDelayEnabled,
    player.trackGapEnabled,
    player.selectOnly,
    player.fadeOutEnabled,
    player.fadeOutAfter,
    ready,
    reportError,
  ])

  useEffect(() => {
    if (!selectedId && !showGroups && !showPlaylists && scrollRef.current)
      scrollRef.current.scrollTop = shelfScroll.current
  }, [selectedId, showPlaylists, showGroups])

  useLayoutEffect(() => {
    if (showGroups && returningToGroup.current && scrollRef.current) {
      returningToGroup.current = false
      scrollRef.current.scrollTop = groupScroll.current
    }
  }, [showGroups])

  function acceptImportSnapshot(snapshot: LibrarySnapshot | null) {
    if (snapshot) {
      if (snapshot.token !== library?.token) {
        clear()
        setTagFilters([])
        setSelectedId(null)
        setSelectedGroupId(null)
        setShowGroups(false)
        shelfScroll.current = 0
      }
      setLibrary(snapshot)
      setStartupNotice(null)
      const summary = snapshot.importSummary
      if (summary?.cancelled)
        toasts.push(
          'info',
          '取り込みを中止しました。今回の音源は追加していません。元の音源と既存のライブラリはそのままです。',
        )
      else if (summary)
        toasts.push(
          summary.imported ? 'success' : 'info',
          `${summary.imported}曲をアプリに保存しました。${summary.skipped}曲は取り込み済みのためスキップしました。`,
        )
    }
  }

  async function operation(
    action: () => Promise<LibrarySnapshot | null>,
    successMessage?: string,
  ) {
    if (busy || !ready) return
    setBusy(true)
    try {
      const snapshot = await action()
      acceptImportSnapshot(snapshot)
      if (snapshot && successMessage) toasts.push('success', successMessage)
    } catch (error) {
      reportError(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  async function cancelAudioImport() {
    if (!importProgress?.canCancel || cancellingImportId) return
    setCancellingImportId(importProgress.id)
    try {
      await window.libraryApi.cancelImport(importProgress.id)
    } catch (error) {
      reportError(errorMessage(error))
    } finally {
      setCancellingImportId(null)
    }
  }

  async function beginAudioImport(files?: File[], albumId?: number) {
    if (busy || !ready || audioImportDraft || preparingAudio.current) return
    if (!library && !files) {
      await operation(() => window.libraryApi.importAudio())
      return
    }
    preparingAudio.current = true
    setBusy(true)
    try {
      const draft = files
        ? await window.libraryApi.prepareDroppedAudio(files, albumId)
        : await window.libraryApi.chooseAudioImport()
      if (!draft) return
      if (draft.albumId !== undefined) {
        acceptImportSnapshot(
          await window.libraryApi.confirmAudioImport(
            draft.id,
            draft.albums.map((album) => album.title),
          ),
        )
      } else setAudioImportDraft(draft)
    } catch (error) {
      reportError(errorMessage(error))
    } finally {
      preparingAudio.current = false
      setBusy(false)
    }
  }

  function closeAudioImport() {
    if (audioImportDraft)
      void window.libraryApi
        .discardAudioImport(audioImportDraft.id)
        .catch((error: unknown) => reportError(errorMessage(error)))
    setAudioImportDraft(null)
  }

  function acceptRestoredLibrary(result: RestoreResult) {
    clear()
    setLibrary(result.library)
    setShowSettings(false)
    setSelectedId(null)
    setShowPlaylists(false)
    setShowGroups(false)
    setSelectedGroupId(null)
    setGroupDraft(null)
    setDeletingGroup(null)
    setSelectedPlaylistId(null)
    setTagFilters([])
    setSelectingTracks(false)
    clearTrackSelection()
    setReservingTrackId(null)
    setStartupNotice(null)
    shelfScroll.current = 0
    if (scrollRef.current) scrollRef.current.scrollTop = 0
  }

  function openAlbum(album: Album, fromGroup = false) {
    if (fromGroup && showGroups)
      groupScroll.current = scrollRef.current?.scrollTop ?? 0
    if (selectedId === null && !showPlaylists && !showGroups)
      shelfScroll.current = scrollRef.current?.scrollTop ?? 0
    setShowPlaylists(false)
    setShowGroups(false)
    if (!fromGroup) setSelectedGroupId(null)
    setSelectingTracks(false)
    clearTrackSelection()
    if (selectedId !== album.id || showPlaylists || showGroups)
      setAlbumSearch({ query: '', styles: [] })
    setSelectedId(album.id)
    if (scrollRef.current) scrollRef.current.scrollTop = 0
  }

  function openPlaylist(id: number | null) {
    if (!showPlaylists && !showGroups && selectedId === null)
      shelfScroll.current = scrollRef.current?.scrollTop ?? 0
    setShowPlaylists(true)
    setShowGroups(false)
    setSelectedGroupId(null)
    setSelectedPlaylistId(id)
    setSelectingTracks(false)
    clearTrackSelection()
    if (scrollRef.current) scrollRef.current.scrollTop = 0
  }

  function openShelf() {
    setShowPlaylists(false)
    setShowGroups(false)
    setSelectedGroupId(null)
    setSelectedId(null)
    setSelectingTracks(false)
    clearTrackSelection()
  }

  function openGroup(id: number | null) {
    returningToGroup.current =
      id !== null &&
      !showGroups &&
      selectedId !== null &&
      selectedGroupId === id
    if (selectedId === null && !showPlaylists && !showGroups)
      shelfScroll.current = scrollRef.current?.scrollTop ?? 0
    if (selectedGroupId !== id) setTagFilters([])
    setShowGroups(true)
    setShowPlaylists(false)
    setSelectedGroupId(id)
    setSelectedId(null)
    setSelectingTracks(false)
    clearTrackSelection()
    if (scrollRef.current) scrollRef.current.scrollTop = 0
  }

  async function saveGroup(
    id: number | null,
    details: AlbumGroupDetails,
  ): Promise<void> {
    await commitChange(async () => {
      const snapshot = await window.libraryApi.saveGroup(id, details)
      if (id === null) {
        const created = snapshot.groups.find(
          (group) => group.name === details.name,
        )
        if (created) openGroup(created.id)
      }
      return snapshot
    }, 'グループを保存しました。')
  }

  function openPlayingAlbum() {
    const current = player.selection
    if (!current || current.token !== library?.token) return
    const album = library.albums.find((item) => item.id === current.album.id)
    if (album) openAlbum(album)
  }

  async function commitChange(
    action: () => Promise<LibrarySnapshot>,
    successMessage: string,
  ): Promise<void> {
    if (busy || !ready)
      throw new Error('読み込みの完了後にもう一度保存してください。')
    setBusy(true)
    try {
      const snapshot = await action()
      setLibrary(snapshot)
      toasts.push('success', successMessage)
    } finally {
      setBusy(false)
    }
  }

  function trackMenuItems(track: Track): TrackMenuItem[] {
    const unavailable = track.missing || !!track.deletedAt
    const items: TrackMenuItem[] = [
      {
        label: '情報を編集',
        ariaLabel: `${track.title}の情報を編集`,
        icon: <Pencil size={16} />,
        disabled: !!track.deletedAt,
        onSelect: () => setEditingTrack(track),
      },
      {
        label: 'プレイリストに追加…',
        ariaLabel: `${track.title}をプレイリストに追加`,
        icon: <ListMusic size={16} />,
        disabled: unavailable,
        onSelect: () =>
          setAddingToPlaylist({
            trackIds: [track.id],
            playlistId: selectedPlaylistId ?? undefined,
          }),
      },
      {
        label: '再生予約…',
        ariaLabel: `${track.title}の再生予約`,
        icon: <Clock size={16} />,
        disabled: unavailable || !player.selection,
        title: player.selection
          ? '次に再生・最後の曲として予約'
          : '曲を再生してから予約できます',
        onSelect: () => setReservingTrackId(track.id),
      },
      {
        label: 'Finderで表示',
        ariaLabel: `${track.title}をFinderで表示`,
        icon: <FolderOpen size={16} />,
        disabled: unavailable,
        onSelect: () =>
          void openSavedLocation(() =>
            window.libraryApi.showTrackInFolder(track.id),
          ),
      },
    ]
    const tags = otherTrackTags(track.tags)
    if (tags.length)
      items.push({
        label: 'その他のタグ',
        ariaLabel: `${track.title}のその他のタグを表示`,
        icon: <Tag size={16} />,
        onSelect: () => setTrackOtherTags({ title: track.title, tags }),
      })
    return items
  }

  function renderTrackMenu(track: Track) {
    return (
      <TrackMenu
        label={`${track.title}のその他の操作`}
        disabled={busy || !ready}
        items={[
          ...trackMenuItems(track),
          {
            label: '曲を削除…',
            ariaLabel: `${track.title}を削除`,
            icon: <Trash2 size={16} />,
            danger: true,
            onSelect: () => setDeletingTrack(track),
          },
        ]}
      />
    )
  }

  async function savePlaylist(
    id: number | null,
    details: PlaylistDetails,
  ): Promise<void> {
    const existing = new Set(library?.playlists.map((item) => item.id) ?? [])
    await commitChange(async () => {
      const next = await window.libraryApi.savePlaylist(id, details)
      const created = next.playlists.find((item) => !existing.has(item.id))
      if (id !== null) setSelectedPlaylistId(id)
      else if (created) setSelectedPlaylistId(created.id)
      return next
    }, 'プレイリストを保存しました。')
  }

  async function removePlaylist(): Promise<void> {
    if (!deletingPlaylist) return
    await commitChange(
      () => window.libraryApi.deletePlaylist(deletingPlaylist.id),
      'プレイリストを削除しました。',
    )
    if (selectedPlaylistId === deletingPlaylist.id) setSelectedPlaylistId(null)
  }

  async function openSavedLocation(action: () => Promise<void>) {
    if (busy || !ready) return
    try {
      await action()
    } catch (error) {
      reportError(errorMessage(error))
    }
  }

  async function saveAlbum(details: AlbumDetails): Promise<void> {
    const album = editingAlbum
    if (!album) throw new Error('編集するアルバムが見つかりません。')
    await commitChange(
      () => window.libraryApi.updateAlbum(album.id, details),
      'アルバム情報を保存しました。',
    )
  }

  async function saveCoverAdjustment(
    adjustment: CoverAdjustment,
  ): Promise<void> {
    if (!adjustingCover?.coverPath)
      throw new Error('調整する画像が見つかりません。')
    const album = adjustingCover
    await commitChange(
      () =>
        window.libraryApi.adjustCover(album.id, adjustment, album.coverPath!),
      '画像の調整を保存しました。',
    )
  }

  async function saveTrack(details: TrackDetails): Promise<void> {
    const track = editingTrack
    if (!track) throw new Error('編集する曲が見つかりません。')
    await commitChange(
      () => window.libraryApi.updateTrack(track.id, details),
      '曲の情報を保存しました。',
    )
  }

  async function exportAlbumTrackCsv(albumId: number) {
    try {
      if (await window.libraryApi.exportAlbumTrackCsv(albumId))
        toasts.push('success', '曲情報をCSVで書き出しました。')
    } catch (failure) {
      reportError(errorMessage(failure))
    }
  }

  async function removeTrack(): Promise<void> {
    const track = deletingTrack
    if (!track) throw new Error('削除する曲が見つかりません。')
    await commitChange(
      () => window.libraryApi.deleteTrack(track.id),
      '曲を削除しました。',
    )
  }

  async function removeAlbum(): Promise<void> {
    if (!deletingAlbum) return
    const { album, token } = deletingAlbum
    const trackIds = [...album.tracks, ...album.deletedTracks].map(
      (track) => track.id,
    )
    await commitChange(
      () => window.libraryApi.deleteAlbum(album.id, trackIds, token),
      `「${album.title}」を削除しました。`,
    )
    if (selectedId === album.id) {
      if (selectedGroupId === null) openShelf()
      else openGroup(selectedGroupId)
    }
  }

  async function dropCover(event: React.DragEvent) {
    event.preventDefault()
    event.stopPropagation()
    setDragging(false)
    if (!selected || busy) return
    const files = Array.from(event.dataTransfer.files)
    const file = files[0]
    if (
      files.length !== 1 ||
      !file ||
      !/\.(jpe?g|png|webp)$/i.test(file.name)
    ) {
      toasts.push('warning', 'JPEG・PNG・WebP画像を1枚ドロップしてください。')
      return
    }
    if (file.size > 20 * 1024 * 1024) {
      toasts.push('warning', '画像は20MB以下にしてください。')
      return
    }
    await operation(
      async () =>
        window.libraryApi.importCover(selected.id, await file.arrayBuffer()),
      'ジャケット画像を保存しました。',
    )
  }

  const sidebarToggleLabel = sidebarCollapsed
    ? 'サイドバーを広げる'
    : 'サイドバーを折りたたむ'

  return (
    <div
      className="app"
      data-sidebar-collapsed={sidebarCollapsed || undefined}
      inert={remote.status.controlled}
      onClickCapture={(event) => {
        if (
          remote.status.controlled &&
          event.target instanceof Element &&
          event.target.closest('.app')
        ) {
          event.preventDefault()
          event.stopPropagation()
        }
      }}
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => event.preventDefault()}
    >
      <aside
        id="library-sidebar"
        className="sidebar"
        aria-label="ライブラリのサイドバー"
      >
        <div className="brand">
          <div className="brand-mark">
            <AppIcon size={42} />
          </div>
          <div>
            <strong>Dance Music</strong>
            <span>LIBRARY</span>
          </div>
        </div>
        <div className="sidebar-section-label">マイライブラリ</div>
        <button
          className={`nav-item ${!showPlaylists && !showGroups && !selectedGroup ? 'active' : ''}`}
          aria-label={sidebarCollapsed ? 'CD棚' : undefined}
          title={sidebarCollapsed ? 'CD棚' : undefined}
          aria-current={
            !showPlaylists && !showGroups && !selectedGroup ? 'page' : undefined
          }
          onClick={openShelf}
        >
          <Library size={19} />
          <span>CD棚</span>
          <span className="nav-count">{library?.albums.length ?? 0}</span>
        </button>
        <button
          className={`nav-item ${showPlaylists ? 'active' : ''}`}
          aria-label={sidebarCollapsed ? 'プレイリスト' : undefined}
          title={sidebarCollapsed ? 'プレイリスト' : undefined}
          aria-current={showPlaylists ? 'page' : undefined}
          disabled={busy || !ready || !library}
          onClick={() => openPlaylist(null)}
        >
          <ListMusic size={19} />
          <span>プレイリスト</span>
          <span className="nav-count">{library?.playlists?.length ?? 0}</span>
        </button>
        <button
          className={`nav-item ${showGroups || selectedGroup ? 'active' : ''}`}
          aria-label={sidebarCollapsed ? 'グループ' : undefined}
          title={sidebarCollapsed ? 'グループ' : undefined}
          aria-current={showGroups || selectedGroup ? 'page' : undefined}
          disabled={busy || !ready || !library}
          onClick={() => openGroup(null)}
        >
          <Folder size={19} />
          <span>グループ</span>
          <span className="nav-count">{library?.groups.length ?? 0}</span>
        </button>
        <div className="sidebar-library">
          <span className="status-dot" />
          <span>ローカルライブラリ</span>
        </div>
        <div className="sidebar-bottom">
          <button
            className="nav-item"
            aria-label="音源を追加"
            title={sidebarCollapsed ? '音源を追加' : undefined}
            disabled={busy || !ready}
            onClick={() => void beginAudioImport()}
          >
            <Download size={19} />
            <span>音源を追加</span>
            <ArrowUpRight size={15} />
          </button>
          <button
            className="nav-item"
            aria-label="設定"
            title={sidebarCollapsed ? '設定' : undefined}
            disabled={!ready}
            onClick={() => setShowSettings(true)}
          >
            <Settings size={19} />
            <span>設定</span>
          </button>
          <button
            className="version"
            aria-label="アプリのバージョン・更新"
            title={sidebarCollapsed ? 'アプリのバージョン・更新' : undefined}
            disabled={!ready}
            onClick={() => setShowUpdates(true)}
          >
            {sidebarCollapsed ? (
              <Info size={19} aria-hidden="true" />
            ) : (
              `Dance Music Library · v${version}`
            )}
          </button>
        </div>
      </aside>
      <div className="workspace">
        <header className="topbar">
          <div className="topbar-library">
            <button
              type="button"
              className="icon-button sidebar-toggle"
              aria-label={sidebarToggleLabel}
              title={sidebarToggleLabel}
              aria-controls="library-sidebar"
              aria-expanded={!sidebarCollapsed}
              disabled={!ready}
              onClick={() => {
                const collapsed = !sidebarCollapsed
                setSidebarCollapsed(collapsed)
                void window.libraryApi
                  .saveSidebarCollapsed(collapsed)
                  .catch(() =>
                    reportError('サイドバーの表示を保存できませんでした。'),
                  )
              }}
            >
              {sidebarCollapsed ? (
                <PanelLeftOpen size={20} aria-hidden="true" />
              ) : (
                <PanelLeftClose size={20} aria-hidden="true" />
              )}
            </button>
            <div className="breadcrumb">
              <span>ライブラリ</span>
              <span>/</span>
              <strong>
                {showPlaylists
                  ? (selectedPlaylist?.name ?? 'プレイリスト')
                  : showGroups
                    ? (selectedGroup?.name ?? 'グループ')
                    : selectedGroup
                      ? `${selectedGroup.name} / ${selected?.title ?? ''}`
                      : (selected?.title ?? 'CD棚')}
              </strong>
            </div>
          </div>
          <div className="topbar-actions">
            <button
              className="device-connect"
              disabled={!ready || busy}
              onClick={() => setShowRemote('connect')}
              aria-label="端末接続"
            >
              <Tablet size={17} />
              端末接続
            </button>
            <span className="local-badge">
              <span className="status-dot" /> ローカル保存
            </span>
          </div>
        </header>
        <ReservationStatus
          player={player}
          busy={busy || !ready}
          onChange={setReservingTrackId}
        />
        {selected && !showGroups && !showPlaylists && (
          <div className="album-back-bar">
            <button
              className="back-link"
              onClick={() =>
                selectedGroup ? openGroup(selectedGroup.id) : openShelf()
              }
            >
              <ArrowLeft size={16} />
              {selectedGroup ? 'グループに戻る' : 'CD棚に戻る'}
            </button>
          </div>
        )}
        <main ref={scrollRef} className="main-content" aria-busy={busy}>
          {importProgress && (
            <ImportProgressPanel
              progress={importProgress}
              cancelling={cancellingImportId === importProgress.id}
              onCancel={() => void cancelAudioImport()}
            />
          )}
          {startupNotice && (
            <div className="notice" role="alert">
              <span>{startupNotice}</span>
              <button
                className="icon-button"
                aria-label="通知を閉じる"
                onClick={() => setStartupNotice(null)}
              >
                <X size={16} />
              </button>
            </div>
          )}
          {library && library.warnings.length > 0 && (
            <details className="warnings">
              <summary>
                {library.warnings.length}件のお知らせ・ファイルの確認
              </summary>
              <ul>
                {library.warnings.slice(0, 100).map((warning, index) => (
                  <li key={index}>{warning}</li>
                ))}
              </ul>
              {library.warnings.length > 100 && (
                <p>ほか {library.warnings.length - 100} 件</p>
              )}
            </details>
          )}
          {showGroups && library ? (
            <GroupsView
              key={selectedGroupId ?? 'groups'}
              library={library}
              selectedId={selectedGroupId}
              busy={busy || !ready}
              tags={tagFilters}
              onTags={setTagFilters}
              onSelect={openGroup}
              onOpenAlbum={(album) => openAlbum(album, true)}
              onNew={() =>
                setGroupDraft({
                  id: null,
                  details: { name: '', albumIds: [] },
                  mode: 'create',
                })
              }
              onEdit={(group, mode) =>
                setGroupDraft({
                  id: group.id,
                  details: { name: group.name, albumIds: group.albumIds },
                  mode,
                })
              }
              onDelete={setDeletingGroup}
              onSave={saveGroup}
            />
          ) : showPlaylists && library ? (
            <PlaylistView
              key={selectedPlaylistId ?? 'shelf'}
              library={library}
              selectedId={selectedPlaylistId}
              onSelect={openPlaylist}
              onBack={() => openPlaylist(null)}
              busy={busy || !ready}
              onNew={() =>
                setPlaylistDraft({
                  id: null,
                  details: { name: '', entries: [] },
                })
              }
              onRename={(playlist) =>
                setPlaylistDraft({
                  id: playlist.id,
                  details: { name: playlist.name, entries: playlist.entries },
                })
              }
              onAdd={(id) => setAddingToPlaylist({ playlistId: id })}
              onDelete={setDeletingPlaylist}
              onSave={savePlaylist}
              onPlay={player.playPlaylist}
              selectOnly={player.selectOnly}
              tagPriority={tagPriority}
              tempoUnit={tempoUnit}
              trackMenuItems={trackMenuItems}
            />
          ) : selected && library ? (
            <>
              <section className="album-detail">
                <div
                  className={`cover-drop ${dragging ? 'dragging' : ''}`}
                  onDragOver={(event) => {
                    event.preventDefault()
                    setDragging(true)
                  }}
                  onDragLeave={() => setDragging(false)}
                  onDrop={(event) => void dropCover(event)}
                >
                  <button
                    className="cover-zoom"
                    aria-label="ジャケットを拡大"
                    onClick={() => setEnlarged(true)}
                  >
                    <Cover
                      key={selected.coverPath}
                      album={selected}
                      token={library.token}
                    />
                  </button>
                  <div className="cover-actions">
                    <button
                      className="cover-edit"
                      disabled={busy || !ready}
                      onClick={() =>
                        void operation(
                          () => window.libraryApi.chooseCover(selected.id),
                          'ジャケット画像を保存しました。',
                        )
                      }
                    >
                      <ImagePlus size={16} /> 画像を
                      {selected.coverPath ? '変更' : '登録'}
                    </button>
                    {selected.coverPath && (
                      <button
                        className="cover-edit"
                        aria-label="画像の位置を調整"
                        disabled={busy || !ready}
                        onClick={() => setAdjustingCover(selected)}
                      >
                        <Move size={15} /> 位置を調整
                      </button>
                    )}
                  </div>
                  <span className="drop-hint">
                    ドラッグ＆ドロップで画像を登録
                  </span>
                </div>
                <div className="album-information">
                  <span className="eyebrow accent">YOUR CD COLLECTION</span>
                  <h1>{selected.title}</h1>
                  <p>{selected.artist || 'アーティスト未登録'}</p>
                  <div
                    className="album-actions"
                    role="group"
                    aria-label="アルバムの編集操作"
                  >
                    <button
                      className="button secondary"
                      disabled={busy || !ready}
                      onClick={() => setEditingAlbum(selected)}
                    >
                      <Pencil size={16} /> 情報を編集
                    </button>
                    <TrackMenu
                      label={`${selected.title}のアルバム操作`}
                      disabled={busy || !ready}
                      items={[
                        {
                          label: danceStyleBatchLabel,
                          ariaLabel: danceStyleBatchLabel,
                          icon: <ListChecks size={16} />,
                          disabled: !selected.tracks.some(
                            (track) => !track.missing,
                          ),
                          onSelect: () =>
                            setDanceStyleBatchAlbumId(selected.id),
                        },
                        {
                          label: ALBUM_CSV_EXPORT,
                          ariaLabel: ALBUM_CSV_EXPORT,
                          icon: <Download size={16} />,
                          disabled: !selected.tracks.length,
                          onSelect: () => void exportAlbumTrackCsv(selected.id),
                        },
                        {
                          label: ALBUM_CSV_IMPORT,
                          ariaLabel: ALBUM_CSV_IMPORT,
                          icon: <Upload size={16} />,
                          disabled: !selected.tracks.length,
                          onSelect: () => setCsvAlbumId(selected.id),
                        },
                        {
                          label: 'アルバムを削除',
                          ariaLabel: 'アルバムを削除',
                          icon: <Trash2 size={16} />,
                          danger: true,
                          onSelect: () =>
                            setDeletingAlbum({
                              album: selected,
                              token: library.token,
                            }),
                        },
                      ]}
                    />
                  </div>
                  <TagList tags={selected.tags} />
                  <div className="album-stats">
                    <Disc3 size={16} />
                    <span>{selected.tracks.length}曲</span>
                    <span>·</span>
                    <span>
                      {formatTime(
                        selected.tracks.reduce(
                          (sum, track) => sum + (track.duration ?? 0),
                          0,
                        ),
                      )}
                    </span>
                  </div>
                  <p className="folder-label">
                    <FolderOpen size={14} />
                    アプリに保存済み
                    <button
                      className="saved-folder-button"
                      disabled={busy || !ready}
                      title="アプリに保存したアルバムのフォルダをFinderで開く"
                      onClick={() =>
                        void openSavedLocation(() =>
                          window.libraryApi.openAlbumFolder(selected.id),
                        )
                      }
                    >
                      保存先を開く <ArrowUpRight size={12} />
                    </button>
                  </p>
                  {selected.memo && (
                    <p className="album-memo">{selected.memo}</p>
                  )}
                </div>
              </section>
              <AudioDropZone
                label="このアルバムに音源を追加"
                disabled={busy || !ready || audioImportDraft !== null}
                onFiles={(files) => void beginAudioImport(files, selected.id)}
              >
                <div className="track-heading">
                  <h2>収録曲</h2>
                  <div className="track-tools">
                    <span className="track-hint">
                      {player.selectOnly
                        ? '曲名で選択し、▶で再生します'
                        : '曲を選ぶと再生します'}
                    </span>
                    <button
                      className="button secondary"
                      disabled={busy || !ready || !selected.tracks.length}
                      onClick={() => {
                        setSelectingTracks(!selectingTracks)
                        clearTrackSelection()
                      }}
                    >
                      {selectingTracks ? '選択を終了' : '曲を選択'}
                    </button>
                    <button
                      className="button secondary"
                      aria-label="削除した曲を表示"
                      disabled={
                        busy || !ready || !selected.deletedTracks.length
                      }
                      onClick={() => setShowDeleted(true)}
                    >
                      <RotateCcw size={15} /> 削除した曲 (
                      {selected.deletedTracks.length})
                    </button>
                    <button
                      className="button primary"
                      disabled={busy || !ready}
                      onClick={() =>
                        void operation(() =>
                          window.libraryApi.addTracks(selected.id),
                        )
                      }
                    >
                      <Plus size={16} /> 曲を追加
                    </button>
                  </div>
                </div>
                <AlbumSearch
                  key={selected.id}
                  query={albumSearch.query}
                  styles={selectedStyles}
                  options={styleOptions}
                  tags={tagFilters}
                  tagOptions={otherTrackTags(allTags)}
                  onApply={({ tags, ...search }) => {
                    setAlbumSearch(search)
                    setTagFilters(tags)
                  }}
                />
                {selectingTracks && (
                  <div
                    className="track-selection-bar"
                    role="group"
                    aria-label="アルバムの曲を選択"
                  >
                    <strong>{pickedTracks.length}曲を選択中</strong>
                    <button
                      className="button secondary"
                      disabled={busy || !ready}
                      onClick={() =>
                        includeTracks(
                          filteredTracks
                            .filter((track) => !track.missing)
                            .map((track) => track.id),
                        )
                      }
                    >
                      表示中の曲をすべて選択
                    </button>
                    <button
                      className="button secondary"
                      disabled={busy || !pickedTracks.length}
                      onClick={() => clearTrackSelection()}
                    >
                      選択を解除
                    </button>
                    <button
                      className="button primary"
                      disabled={busy || !ready || !pickedTracks.length}
                      onClick={() =>
                        setAddingToPlaylist({
                          trackIds: pickedTracks.map((track) => track.id),
                          playlistId: selectedPlaylistId ?? undefined,
                        })
                      }
                    >
                      <ListPlus size={15} />
                      プレイリストに追加
                    </button>
                  </div>
                )}
                <table className="track-table">
                  <thead>
                    <tr>
                      {selectingTracks && (
                        <th className="selection-column">
                          <span className="sr-only">選択</span>
                        </th>
                      )}
                      <th className="number-column">#</th>
                      <th>
                        {tagPriority ? 'タグ / 曲名' : '曲名 / アーティスト'}
                      </th>
                      <th className="time-column">時間</th>
                      <th className="action-column">
                        <span className="sr-only">操作</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredTracks.map((track) => {
                      const tagHeading = trackTagHeading(
                        track.tags,
                        tagPriority,
                      )
                      const missingStatus = track.missing
                        ? 'ファイルが見つかりません'
                        : null
                      const current =
                        player.selection?.track.id === track.id &&
                        player.selection.token === library.token
                      return (
                        <tr
                          key={track.id}
                          className={`${current ? 'current' : ''} ${track.missing ? 'missing' : ''} ${selectingTracks && selectedTrackIds.includes(track.id) ? 'track-selected' : ''}${tagHeading ? ' track-tag-priority' : ''}`}
                          data-tag-priority={tagPriority || undefined}
                        >
                          {selectingTracks && (
                            <td className="selection-column">
                              <input
                                type="checkbox"
                                aria-label={`${track.title}を選択`}
                                checked={
                                  selectedTrackIds.includes(track.id) &&
                                  !track.missing
                                }
                                disabled={busy || track.missing}
                                onChange={(event) =>
                                  changeTrackSelection(
                                    track.id,
                                    event,
                                    filteredTracks
                                      .filter((item) => !item.missing)
                                      .map((item) => item.id),
                                  )
                                }
                              />
                            </td>
                          )}
                          <td className="number-column">
                            {current && player.playing ? (
                              <span className="equalizer">♫</span>
                            ) : (
                              String(track.trackNumber).padStart(2, '0')
                            )}
                          </td>
                          <td>
                            <button
                              className="track-title"
                              data-playback-shortcut
                              aria-keyshortcuts="Space"
                              aria-label={
                                player.selectOnly
                                  ? `${track.title}を選択`
                                  : undefined
                              }
                              onClick={() =>
                                player.selectTrack(
                                  selected,
                                  track,
                                  library.token,
                                  albumTrackIds,
                                )
                              }
                            >
                              {tagHeading && (
                                <strong title={tagHeading}>{tagHeading}</strong>
                              )}
                              <TrackTagTitle
                                title={track.title}
                                otherTagCount={
                                  tagPriority
                                    ? otherTrackTags(track.tags).length
                                    : 0
                                }
                                primary={!tagHeading}
                                status={tagPriority ? missingStatus : null}
                              />
                              {!tagPriority && (
                                <>
                                  <span>
                                    {missingStatus ?? (track.artist || '—')}
                                  </span>
                                  {track.memo && (
                                    <span
                                      className="track-memo"
                                      title={track.memo}
                                    >
                                      {track.memo}
                                    </span>
                                  )}
                                  <TagList tags={track.tags} />
                                </>
                              )}
                            </button>
                          </td>
                          <td className="time-column">
                            <TrackBpm
                              value={tagHeading ? track.bpm : undefined}
                              tags={track.tags}
                              unit={tempoUnit}
                            />
                            {formatTime(track.duration)}
                          </td>
                          <td>
                            <div className="track-actions">
                              <button
                                className="track-play"
                                data-playback-shortcut
                                aria-keyshortcuts="Space"
                                aria-label={`${track.title}を再生`}
                                onClick={() =>
                                  player.playTrack(
                                    selected,
                                    track,
                                    library.token,
                                    albumTrackIds,
                                  )
                                }
                              >
                                <Play size={17} fill="currentColor" />
                              </button>
                              {renderTrackMenu(track)}
                            </div>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
                {!selected.tracks.length && (
                  <p className="empty-tracks">
                    このアルバムには曲がありません。「曲を追加」または「削除した曲」から追加・復元できます。
                  </p>
                )}
                {selected.tracks.length > 0 && !filteredTracks.length && (
                  <p className="empty-tracks">一致する曲がありません。</p>
                )}
              </AudioDropZone>
            </>
          ) : (
            <AudioDropZone
              label="新しいアルバムとして取り込む"
              disabled={busy || !ready || audioImportDraft !== null}
              onFiles={(files) => void beginAudioImport(files)}
            >
              <div className="page-heading">
                <div>
                  <span className="eyebrow accent">
                    YOUR MUSIC, YOUR MOMENT
                  </span>
                  <h1>
                    わたしのCD棚<span className="heading-dot">.</span>
                  </h1>
                  <p>いつものジャケットから、今日のダンスを。</p>
                </div>
                <div className="page-actions">
                  {Boolean(library?.albums.length) && (
                    <button
                      className="button primary"
                      disabled={busy || !ready}
                      onClick={() => void beginAudioImport()}
                    >
                      <Download size={16} /> 音源を取り込む
                    </button>
                  )}
                  <button
                    className="button secondary"
                    disabled={busy || !ready || !library}
                    onClick={() =>
                      void operation(
                        () => window.libraryApi.rescan(),
                        'ライブラリを再読み込みしました。',
                      )
                    }
                  >
                    {busy ? (
                      <LoaderCircle size={16} className="spin" />
                    ) : (
                      <RefreshCw size={16} />
                    )}{' '}
                    再読み込み
                  </button>
                </div>
              </div>
              <div className="collection-toolbar">
                <div>
                  <span className="collection-label">
                    <Grid2X2 size={17} />{' '}
                    {tagFilters.length ? '一致するCD' : 'すべてのCD'}
                  </span>
                  <span className="collection-count">
                    {tagFilters.length
                      ? filteredAlbums.length
                      : (library?.albums.length ?? 0)}
                    枚のCD <span>·</span>{' '}
                    {tagFilters.length ? matchingTracks.length : trackCount}曲
                  </span>
                </div>
                <span className="sort-label">CD名順</span>
              </div>
              <TagFilter
                tags={allTags}
                selected={tagFilters}
                onChange={setTagFilters}
              />
              {busy && !library ? (
                <div className="empty-state">
                  <LoaderCircle size={36} className="spin" />
                  <h2>ライブラリを読み込み中</h2>
                  <p>音楽ファイルを確認しています。</p>
                </div>
              ) : library?.albums.length ? (
                <div className="album-grid">
                  {filteredAlbums.map((album) => (
                    <button
                      className="album-card"
                      key={album.id}
                      aria-label={album.title}
                      onClick={() => openAlbum(album)}
                    >
                      <div className="album-art">
                        <Cover
                          key={album.coverPath}
                          album={album}
                          token={library.token}
                        />
                        <span className="album-open">
                          <ArrowUpRight size={22} />
                        </span>
                      </div>
                      <strong title={album.title}>{album.title}</strong>
                      <span className="album-caption">
                        {album.tracks.length}曲 <span>·</span>{' '}
                        {album.artist || 'CDコレクション'}
                      </span>
                      <TagList tags={album.tags} />
                    </button>
                  ))}
                </div>
              ) : (
                <div className="empty-state">
                  <div className="empty-icon">
                    <Disc3 size={48} strokeWidth={1.25} />
                    <Music2 className="mini-note" size={20} />
                  </div>
                  <h2>CD棚を、ここから。</h2>
                  <p>
                    音源やCDフォルダを取り込むと、アプリにコピーして保存します。
                    <br />
                    取り込み後は、元の保存場所を気にせず再生できます。
                  </p>
                  <button
                    className="button primary"
                    disabled={busy || !ready}
                    onClick={() => void beginAudioImport()}
                  >
                    <Download size={18} /> 音源を取り込む
                  </button>
                  <span className="empty-caption">
                    MP3 / WAV / M4A に対応 · 元の音源はそのまま
                  </span>
                </div>
              )}
              {tagFilters.length > 0 && library && (
                <section className="tag-results" aria-label="タグに一致する曲">
                  <h2>
                    一致する曲 <span>{matchingTracks.length}曲</span>
                  </h2>
                  {!filteredAlbums.length && (
                    <p>選んだタグに一致するアルバムはありません。</p>
                  )}
                  {!matchingTracks.length && (
                    <p>選んだタグに一致する曲はありません。</p>
                  )}
                  {matchingTracks.map(({ album, track }) => {
                    const tagHeading = trackTagHeading(track.tags, tagPriority)
                    return (
                      <div
                        className={`tag-result${tagHeading ? ' track-tag-priority' : ''}`}
                        data-tag-priority={tagPriority || undefined}
                        key={track.id}
                      >
                        <button
                          className="track-title"
                          data-playback-shortcut
                          aria-keyshortcuts="Space"
                          aria-label={`${track.title}を${player.selectOnly ? '選択' : '再生'}`}
                          onClick={() =>
                            player.selectTrack(album, track, library.token)
                          }
                        >
                          {tagHeading && (
                            <strong title={tagHeading}>{tagHeading}</strong>
                          )}
                          <TrackTagTitle
                            title={track.title}
                            otherTagCount={
                              tagPriority
                                ? otherTrackTags(track.tags).length
                                : 0
                            }
                            primary={!tagHeading}
                            status={
                              tagPriority && track.missing
                                ? 'ファイルが見つかりません'
                                : null
                            }
                          />
                          {!tagPriority && (
                            <>
                              <span>
                                {track.artist || '—'}
                                {track.missing && ' · ファイルが見つかりません'}
                              </span>
                              <TagList tags={track.tags} />
                            </>
                          )}
                        </button>
                        <button
                          className="tag-album-link"
                          title={tagPriority ? album.title : undefined}
                          onClick={() => openAlbum(album)}
                        >
                          <span>{album.title}</span>
                          <ArrowUpRight size={14} />
                        </button>
                        <span className="track-result-duration">
                          <TrackBpm
                            value={tagHeading ? track.bpm : undefined}
                            tags={track.tags}
                            unit={tempoUnit}
                          />
                          {formatTime(track.duration)}
                        </span>
                        <div className="track-actions">
                          {player.selectOnly && (
                            <button
                              className="track-play"
                              data-playback-shortcut
                              aria-keyshortcuts="Space"
                              aria-label={`${track.title}を再生`}
                              disabled={track.missing}
                              onClick={() =>
                                player.playTrack(album, track, library.token)
                              }
                            >
                              <Play size={17} fill="currentColor" />
                            </button>
                          )}
                          {renderTrackMenu(track)}
                        </div>
                      </div>
                    )
                  })}
                </section>
              )}
              {library && (
                <div className="library-path" title={library.root}>
                  <FolderOpen size={14} />
                  <span>アプリの保存先: {library.root}</span>
                </div>
              )}
            </AudioDropZone>
          )}
          {busy && library && !importProgress && (
            <div className="busy-badge" role="status">
              <LoaderCircle className="spin" size={17} /> ライブラリを更新中…
            </div>
          )}
        </main>
      </div>
      <Player
        player={player}
        footerRef={playerBarRef}
        onOpenAlbum={openPlayingAlbum}
        tagPriority={tagPriority}
        tempoUnit={tempoUnit}
        onOpenPlaybackSettings={() => setShowPlaybackSettings(true)}
      />
      {groupDraft && library && (
        <GroupEditor
          key={`${groupDraft.id ?? 'new'}:${groupDraft.mode}`}
          draft={groupDraft}
          library={library}
          onSave={saveGroup}
          onClose={() => setGroupDraft(null)}
        />
      )}
      {deletingGroup && (
        <GroupDeletion
          group={deletingGroup}
          onDelete={async () => {
            await commitChange(
              () => window.libraryApi.deleteGroup(deletingGroup.id),
              'グループを削除しました。',
            )
            openGroup(null)
          }}
          onClose={() => setDeletingGroup(null)}
        />
      )}
      {showSettings && (
        <SettingsPanel
          backupDisabled={!ready || (busy && !backupProgress)}
          tagPriority={tagPriority}
          tempoUnit={tempoUnit}
          showOtherTagSuggestions={showOtherTagSuggestions}
          displayDisabled={!ready}
          onPlaybackSettings={() => setShowPlaybackSettings(true)}
          onTagPriorityChange={async (enabled) => {
            await window.libraryApi.saveTagPriority(enabled)
            setTagPriority(enabled)
          }}
          onTempoUnitChange={async (unit) => {
            await window.libraryApi.saveTempoUnit(unit)
            setTempoUnit(unit)
          }}
          onOtherTagSuggestionsChange={async (enabled) => {
            await window.libraryApi.saveOtherTagSuggestions(enabled)
            setShowOtherTagSuggestions(enabled)
          }}
          onBackup={() => setShowBackup(true)}
          onHistory={() => setShowHistory(true)}
          onClose={() => setShowSettings(false)}
        />
      )}
      {showPlaybackSettings && !remote.status.controlled && (
        <PlaybackSettingsDialog
          startDelay={player.startDelay}
          trackGap={player.trackGap}
          startDelayEnabled={player.startDelayEnabled}
          trackGapEnabled={player.trackGapEnabled}
          selectOnly={player.selectOnly}
          fadeOutEnabled={player.fadeOutEnabled}
          fadeOutAfter={player.fadeOutAfter}
          onSave={player.setSettings}
          onClose={() => setShowPlaybackSettings(false)}
        />
      )}
      {showBackup && (
        <BackupPanel
          library={library}
          progress={backupProgress}
          otherBusy={importProgress !== null}
          onBusyChange={setBusy}
          onStopPlayback={clear}
          onRestored={acceptRestoredLibrary}
          onClose={() => setShowBackup(false)}
        />
      )}
      {showUpdates && <UpdatePanel onClose={() => setShowUpdates(false)} />}
      {showHistory && <HistoryPanel onClose={() => setShowHistory(false)} />}
      {playlistDraft && (
        <PlaylistNameDialog
          key={playlistDraft.id ?? 'new'}
          draft={playlistDraft}
          onSave={async (id, details) => {
            await savePlaylist(id, details)
            setShowPlaylists(true)
            setShowGroups(false)
            setSelectedGroupId(null)
            setSelectingTracks(false)
            clearTrackSelection()
            if (scrollRef.current) scrollRef.current.scrollTop = 0
          }}
          onClose={() => setPlaylistDraft(null)}
        />
      )}
      {addingToPlaylist && library && (
        <PlaylistAddDialog
          library={library}
          initialTrackIds={addingToPlaylist.trackIds}
          initialPlaylistId={addingToPlaylist.playlistId}
          onSave={async (id, details) => {
            await savePlaylist(id, details)
            setShowPlaylists(true)
            setShowGroups(false)
            setSelectedGroupId(null)
            setSelectingTracks(false)
            clearTrackSelection()
            if (scrollRef.current) scrollRef.current.scrollTop = 0
          }}
          onClose={() => setAddingToPlaylist(null)}
        />
      )}
      {deletingPlaylist && (
        <PlaylistDeleteDialog
          playlist={deletingPlaylist}
          onDelete={removePlaylist}
          onClose={() => setDeletingPlaylist(null)}
        />
      )}
      {reservingTrackId !== null && library && (
        <ReservationDialog
          key={reservingTrackId}
          library={library}
          player={player}
          trackId={reservingTrackId}
          onClose={() => setReservingTrackId(null)}
        />
      )}
      {editingTrack && (
        <TrackEditor
          key={editingTrack.id}
          track={editingTrack}
          tagSuggestions={allTags}
          showOtherTagSuggestions={showOtherTagSuggestions}
          onSave={saveTrack}
          onClose={() => setEditingTrack(null)}
        />
      )}
      {danceStyleBatchAlbum && library && (
        <DanceStyleBatchDialog
          key={`${library.token}:${danceStyleBatchAlbum.id}`}
          title={danceStyleBatchAlbum.title}
          tracks={danceStyleBatchAlbum.tracks.filter((track) => !track.missing)}
          loadPreview={(id) => mediaUrl(library.token, 'track', id)}
          previewOutput={{
            active: player.playing || player.waiting !== null,
            volume: player.volume,
            muted: player.muted,
          }}
          fetchCdCatalog={window.libraryApi.fetchCdCatalog}
          catalogArtwork={
            !danceStyleBatchAlbum.coverPath &&
            typeof window.libraryApi.fetchCdCatalogCover === 'function'
              ? {
                  fetch: window.libraryApi.fetchCdCatalogCover,
                  save: (image) =>
                    commitChange(
                      async () =>
                        window.libraryApi.importCover(
                          danceStyleBatchAlbum.id,
                          await image.arrayBuffer(),
                          { token: library.token },
                        ),
                      'ジャケット画像を保存しました。',
                    ),
                }
              : undefined
          }
          onSave={(tracks, message) =>
            commitChange(
              () =>
                window.libraryApi.setAlbumDanceStyle({
                  albumId: danceStyleBatchAlbum.id,
                  token: library.token,
                  tracks,
                }),
              message,
            )
          }
          onClose={() => setDanceStyleBatchAlbumId(null)}
        />
      )}
      {csvAlbum && (
        <AlbumTrackCsvDialog
          key={csvAlbum.id}
          title={csvAlbum.title}
          onPreview={(csv) =>
            window.libraryApi.previewAlbumTrackCsv(csvAlbum.id, csv)
          }
          onApply={(csv, preview) =>
            commitChange(
              () =>
                window.libraryApi.applyAlbumTrackCsv(
                  csvAlbum.id,
                  csv,
                  preview.revision,
                ),
              `${preview.changes.length}曲の情報を更新しました。`,
            )
          }
          onClose={() => setCsvAlbumId(null)}
        />
      )}
      {trackOtherTags && (
        <TrackOtherTagsDialog
          details={trackOtherTags}
          onClose={() => setTrackOtherTags(null)}
        />
      )}
      {deletingTrack && (
        <TrackDeletion
          key={deletingTrack.id}
          track={deletingTrack}
          playing={player.selection?.track.id === deletingTrack.id}
          onDelete={removeTrack}
          onClose={() => setDeletingTrack(null)}
        />
      )}
      {deletingAlbum && (
        <AlbumDeletion
          key={deletingAlbum.album.id}
          album={deletingAlbum.album}
          playing={player.selection?.album.id === deletingAlbum.album.id}
          onDelete={removeAlbum}
          onClose={() => setDeletingAlbum(null)}
        />
      )}
      {showDeleted && selected && library && (
        <DeletedTracks
          album={selected}
          onRestore={(id) =>
            commitChange(
              () => window.libraryApi.restoreTrack(id),
              '曲を復元しました。',
            )
          }
          onPurge={(id) =>
            commitChange(
              () => window.libraryApi.purgeTrack(id, library.token),
              '曲を完全に削除しました。',
            )
          }
          onPurgeAll={(ids) =>
            commitChange(async () => {
              const result = await window.libraryApi.purgeDeletedTracks(
                selected.id,
                ids,
                library.token,
              )
              if (result.failure) {
                setLibrary(result.library)
                throw new Error(result.failure)
              }
              return result.library
            }, `${ids.length}曲を完全に削除しました。`)
          }
          onClose={() => setShowDeleted(false)}
        />
      )}
      {audioImportDraft && audioImportDraft.albumId === undefined && (
        <AudioImportDialog
          key={audioImportDraft.id}
          draft={audioImportDraft}
          onClose={closeAudioImport}
          onConfirm={(names) => {
            const draft = audioImportDraft
            setAudioImportDraft(null)
            void operation(() =>
              window.libraryApi.confirmAudioImport(draft.id, names),
            )
          }}
        />
      )}
      {editingAlbum && (
        <AlbumEditor
          key={editingAlbum.id}
          album={editingAlbum}
          tagSuggestions={allTags}
          showOtherTagSuggestions={showOtherTagSuggestions}
          onSave={saveAlbum}
          onClose={() => setEditingAlbum(null)}
        />
      )}
      {adjustingCover?.coverPath && library && (
        <CoverEditor
          key={`${adjustingCover.id}:${adjustingCover.coverPath}`}
          title={adjustingCover.title}
          imageUrl={coverUrl(
            library.token,
            adjustingCover.id,
            adjustingCover.coverPath,
          )}
          initialAdjustment={adjustingCover.coverAdjustment}
          onSave={saveCoverAdjustment}
          onClose={() => setAdjustingCover(null)}
        />
      )}
      {enlarged && selected && library && (
        <div className="modal-backdrop" onClick={() => setEnlarged(false)}>
          <div
            className="cover-modal"
            role="dialog"
            aria-modal="true"
            aria-label="ジャケット画像"
            onClick={(event) => event.stopPropagation()}
          >
            <button
              autoFocus
              className="modal-close icon-button"
              aria-label="拡大画像を閉じる"
              onClick={() => setEnlarged(false)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') setEnlarged(false)
              }}
            >
              <X />
            </button>
            <Cover
              key={selected.coverPath}
              album={selected}
              token={library.token}
            />
            <h2>{selected.title}</h2>
          </div>
        </div>
      )}
      {createPortal(
        <>
          <ToastViewport store={toasts} bottomBarRef={playerBarRef} />
          {remote.status.controlled && (
            <div className="remote-lock-banner" role="status">
              <Tablet size={20} />
              <strong>
                {remote.status.connected
                  ? `${remote.status.controllerName}が操作中`
                  : `${remote.status.controllerName}の再接続待ち`}
              </strong>
              <span>音楽はPCで再生しています</span>
              <button
                className="button secondary"
                onClick={() => setShowRemote('devices')}
              >
                端末の管理
              </button>
              <button
                className="button primary"
                onClick={() =>
                  void window.libraryApi
                    .disconnectRemote()
                    .catch((error: unknown) => reportError(errorMessage(error)))
                }
              >
                <Unplug size={16} />
                接続を解除
              </button>
            </div>
          )}
          {showRemote && (
            <RemoteConnection
              status={remote.status}
              initialTab={showRemote}
              onClose={() => setShowRemote(null)}
            />
          )}
        </>,
        document.body,
      )}
    </div>
  )
}
