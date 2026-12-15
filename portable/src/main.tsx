import { createRoot } from 'react-dom/client'
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { version } from '../package.json'
import {
  RemoteApp,
  type PlayerDetailsSide,
  type RemoteHeaderContext,
} from '../../src/remote/RemoteApp'
import type { RemoteAlbumMenu } from '../../src/remote/RemoteAlbumActions'
import { RemoteProvider } from './providers/remote'
import { LocalPlayback } from './providers/local'
import { LocalClient } from './providers/local-client'
import { PortableClient } from './providers/portable-client'
import { fetchPreviewCdCatalog } from './preview/cd-catalog'
import { activateAppUpdate, findAppUpdate, watchAppUpdates } from './app-update'
import {
  readPlaybackSelection,
  savePlaybackSelection,
} from './storage/playback-selection'
import { readPortableLaunch } from '../../shared/portable'
import { EMPTY_PREVIEW_QUERY } from '../../shared/preview'
import { ALBUM_CSV_IMPORT } from '../../shared/album-track-csv'
import type { PortableAlbumRecovery } from '../../shared/portable-album-transfer'
import { downloadAlbumTrackCsv } from './storage/album-track-csv'
import {
  deleteTracks,
  forgetPair,
  getSetting,
  pairs,
  savedAlbumKey,
  setSetting,
  type SavedPair,
  type SavedTrack,
} from './storage/library'
import {
  Menu,
  Wifi,
  WifiOff,
  LockKeyhole,
  LockKeyholeOpen,
  LoaderCircle,
  RotateCw,
  SlidersHorizontal,
  HardDrive,
  RefreshCw,
  PanelLeftClose,
  PanelLeftOpen,
  Download,
  Upload,
  CloudDownload,
  Settings2,
  ScanQrCode,
  ChevronRight,
  ImagePlus,
  Move,
  ListOrdered,
  ListChecks,
  Pencil,
  Plus,
  Trash2,
  Undo2,
  Activity,
} from 'lucide-react'
import { AppIcon } from '../../src/components/AppIcon'
import { TempoUnitSetting } from '../../src/components/TempoUnitSetting'
import type { TempoUnit } from '../../shared/tempo'
import { danceStyleBatchLabel } from '../../src/components/DanceStyleBatchDialog'
import { PortableDrawer } from './PortableDrawer'
import { PortablePage } from './PortablePage'
import { PortableStoragePage } from './PortableStoragePage'
import { PortableAudioImport } from './PortableAudioImport'
import { PortableLibraryDialog } from './PortableLibraryDialog'
import { handOffAlbumToPC } from './storage/album-edits'
import {
  PortableLibraryEditors,
  type LibraryEditor,
} from './PortableLibraryEditors'
import type { RemoteLibraryAction } from '../../src/remote/useRemoteActionMenu'
import { PortableQRScanner } from './PortableQRScanner'
import { PortableQRPhoto } from './PortableQRPhoto'
import { PortableDiagnostics } from './PortableDiagnostics'
import { DiagnosticJournal, DIAGNOSTIC_REVISION } from './diagnostics/journal'
import { diagnosticPersistence } from './storage/diagnostics'
import {
  readConnectionPreferences,
  saveConnectionPreferences,
  clearConnectionURL,
  connectionBase,
} from './storage/connection-preferences'
import { ToastViewport } from '../../src/components/ToastViewport'
import { ToastStore, type ToastKind } from '../../src/components/toast-store'
import { usePlaybackShortcuts } from '../../src/features/player/usePlaybackShortcuts'
import './portable.css'

type Target = 'local' | 'remote'
type ManagementPage =
  'connection' | 'import' | 'storage' | 'diagnostics' | 'display'
const message = (error: unknown) =>
  error instanceof DOMException && error.name === 'QuotaExceededError'
    ? '保存容量が不足しています。既存の音源は変更していません。'
    : error instanceof Error
      ? error.message
      : '操作を完了できませんでした。'
const sideBySideLayout =
  '(min-width: 1000px) and (min-height: 560px) and (min-aspect-ratio: 1/1)'
const fullSidebarLayout = '(min-width: 1280px)'
const isDesktopPreview =
  document.documentElement.dataset.portablePreview === 'true'

function App() {
  const [launch] = useState(() => {
    try {
      return { connection: readPortableLaunch(location.hash), error: null }
    } catch (error) {
      return { connection: null, error: message(error) }
    }
  })
  const [remote] = useState(() => new RemoteProvider())
  const [diagnostics] = useState(
    () => new DiagnosticJournal(diagnosticPersistence(), version),
  )
  const [playback] = useState(
    () => new LocalPlayback(undefined, diagnostics.record),
  )
  const [local] = useState(() => new LocalClient(playback))
  const [client] = useState(() => new PortableClient(remote, local))
  useSyncExternalStore(client.subscribe, client.snapshot)
  const state = useSyncExternalStore(remote.subscribe, remote.snapshot)
  const localState = useSyncExternalStore(local.subscribe, local.snapshot)
  const outputRecovery = useSyncExternalStore(
    playback.subscribe,
    playback.recoveryStatus,
  )
  const [mode, setMode] = useState<Target>('local')
  const [switchTo, setSwitchTo] = useState<Target | null>(null)
  const [registered, setRegistered] = useState<SavedPair[]>([])
  const [storedConnection] = useState(() => readConnectionPreferences())
  const [connection, setConnection] = useState(
    launch.connection ?? storedConnection?.url ?? '',
  )
  const [name, setName] = useState(storedConnection?.name || '持ち出し端末')
  const [registrationConnection, setRegistrationConnection] = useState(
    storedConnection?.registrationUrl ?? '',
  )
  const nameRef = useRef(name)
  const [page, setPage] = useState<ManagementPage | null>(
    launch.connection || launch.error ? 'connection' : null,
  )
  const pageReturnFocus = useRef<HTMLElement>(null)
  const [libraryEditor, setLibraryEditor] = useState<LibraryEditor | null>(null)
  const [deleteConfirmation, setDeleteConfirmation] = useState<{
    description: string
    affectsCurrent: () => boolean
    remove: () => Promise<void>
  } | null>(null)
  const [albumToSend, setAlbumToSend] = useState<{
    id: number
    title: string
    trackCount: number
    hostId: string
    recovery?: PortableAlbumRecovery
    trackId?: number
  } | null>(null)
  const connectionNoticeShown = useRef(false)
  const [toasts] = useState(() => new ToastStore())
  const [menuOpen, setMenuOpen] = useState(false)
  const [scannerOpen, setScannerOpen] = useState(false)
  const [photoBusy, setPhotoBusy] = useState(false)
  const scannerButton = useRef<HTMLButtonElement>(null)
  const connectionInput = useRef<HTMLInputElement>(null)
  const nameInput = useRef<HTMLInputElement>(null)
  const menuButton = useRef<HTMLButtonElement>(null)
  const managementButton = useRef<HTMLButtonElement>(null)
  const [desktop, setDesktop] = useState(
    () => matchMedia(sideBySideLayout).matches,
  )
  const [fullWidth, setFullWidth] = useState(
    () => matchMedia(fullSidebarLayout).matches,
  )
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(true)
  const [tabletSidebarOpen, setTabletSidebarOpen] = useState(false)
  const sidebarOpen = fullWidth ? desktopSidebarOpen : tabletSidebarOpen
  const [playerDetailsSide, setPlayerDetailsSide] =
    useState<PlayerDetailsSide>('right')
  const [savedAlbumsOnly, setSavedAlbumsOnly] = useState(false)
  const [tagPriority, setTagPriority] = useState(false)
  const [tempoUnit, setTempoUnit] = useState<TempoUnit>('bpm')
  const [showOtherTagSuggestions, setShowOtherTagSuggestions] = useState(true)
  useEffect(() => {
    const wide = matchMedia(sideBySideLayout)
    const full = matchMedia(fullSidebarLayout)
    const resize = () => {
      setDesktop(wide.matches)
      setFullWidth(full.matches)
    }
    resize()
    wide.addEventListener('change', resize)
    full.addEventListener('change', resize)
    return () => {
      wide.removeEventListener('change', resize)
      full.removeEventListener('change', resize)
    }
  }, [])
  const [initializationError, setInitializationError] = useState<string | null>(
    null,
  )
  const [offlineError, setOfflineError] = useState<string | null>(null)
  const [connectionError, setConnectionError] = useState<string | null>(
    launch.error,
  )
  const notify = useCallback(
    (text: string, kind: ToastKind = 'info') => toasts.push(kind, text),
    [toasts],
  )
  const reportError = useCallback(
    (text: string) => toasts.push('error', text),
    [toasts],
  )
  useEffect(() => {
    const record = (event: Event) => {
      diagnostics.record(`page:${event.type}`, playback.diagnosticSnapshot())
      if (event.type === 'pagehide' || document.visibilityState === 'hidden')
        void diagnostics.flush()
    }
    diagnostics.record('session-start', playback.diagnosticSnapshot(), {
      version,
      diagnosticsRevision: DIAGNOSTIC_REVISION,
      userAgent: navigator.userAgent,
      standalone: matchMedia('(display-mode: standalone)').matches,
    })
    document.addEventListener('visibilitychange', record)
    for (const event of ['pageshow', 'pagehide', 'online', 'offline'])
      window.addEventListener(event, record)
    return () => {
      document.removeEventListener('visibilitychange', record)
      for (const event of ['pageshow', 'pagehide', 'online', 'offline'])
        window.removeEventListener(event, record)
      diagnostics.record('session-end', playback.diagnosticSnapshot())
      diagnostics.dispose()
    }
  }, [diagnostics, playback])
  const notifyConnectionFailure = useCallback(
    (text: string) => {
      if (connectionNoticeShown.current) return
      connectionNoticeShown.current = true
      toasts.push('warning', text)
    },
    [toasts],
  )
  useEffect(() => {
    const syncConnectionNotice = () => {
      const { connected, error } = remote.snapshot()
      if (connected) connectionNoticeShown.current = false
      else if (mode === 'remote' && error) notifyConnectionFailure(error)
    }
    syncConnectionNotice()
    return remote.subscribe(syncConnectionNotice)
  }, [remote, mode, notifyConnectionFailure])
  const rememberConnection = useCallback(
    (url: string, deviceName: string) => {
      try {
        const saved = saveConnectionPreferences(url, deviceName)
        setRegistrationConnection(saved.registrationUrl ?? '')
      } catch {
        reportError(
          '接続情報を端末に保存できませんでした。ブラウザーの保存設定を確認してください。',
        )
      }
    },
    [reportError],
  )
  const updateConnection = useCallback(
    (value: string) => {
      setConnection(value)
      rememberConnection(value, nameRef.current)
    },
    [rememberConnection],
  )
  useEffect(() => {
    if (launch.error) toasts.push('error', launch.error)
    else if (launch.connection)
      toasts.push(
        'info',
        'PCの接続先を読み取りました。端末名を確認して登録してください。',
      )
    return () => toasts.dispose()
  }, [launch, toasts])
  const closeScanner = useCallback(() => setScannerOpen(false), [])
  const pasteConnection = useCallback(() => {
    setScannerOpen(false)
  }, [])
  const readConnection = useCallback(
    (value: string) => {
      updateConnection(value)
      setConnectionError(null)
      setScannerOpen(false)
      requestAnimationFrame(() => nameInput.current?.focus())
      notify(
        '接続先を読み取りました。端末名を確認して「PCへ接続・登録」を押してください。',
      )
    },
    [notify, updateConnection],
  )
  const [busy, setBusy] = useState(false)
  const [initialized, setInitialized] = useState(false)
  const [download, setDownload] = useState<string | null>(null)
  const [sendingAlbum, setSendingAlbum] = useState(false)
  const transfer = useRef<AbortController | null>(null)
  const [offlineReady, setOfflineReady] = useState(false)
  const [updateRegistration, setUpdateRegistration] =
    useState<ServiceWorkerRegistration | null>(null)
  const [updateAvailable, setUpdateAvailable] = useState(false)
  const [updatingApp, setUpdatingApp] = useState(false)
  const [storage, setStorage] = useState<{
    usage?: number
    quota?: number
    persistent?: boolean
  }>({})
  const gate = useRef(false)
  const playing =
    mode === 'local'
      ? localState.loadingTrack ||
        localState.player?.playing ||
        localState.player?.waiting != null
      : state.player?.playing || state.player?.waiting != null
  const toggleLocal = useCallback(() => {
    void local
      .command({ type: 'toggle' })
      .catch((error) => reportError(message(error)))
  }, [local, reportError])
  const stopLocal = useCallback(() => playback.stop(), [playback])
  usePlaybackShortcuts(
    mode === 'local' && initialized && !!localState.player?.trackId,
    toggleLocal,
    stopLocal,
  )
  async function refresh() {
    setRegistered(await pairs())
    await local.reconnect()
    client.refreshAlbumPlayback()
    const estimate = await navigator.storage?.estimate?.()
    const persistent = await navigator.storage?.persisted?.()
    setStorage({ ...estimate, persistent })
  }
  async function saveLibrary(edit: () => Promise<void>) {
    if (gate.current || transfer.current)
      throw new Error('進行中の操作が終わってからお試しください。')
    gate.current = true
    setBusy(true)
    try {
      try {
        await edit()
      } finally {
        await refresh()
      }
    } finally {
      gate.current = false
      setBusy(false)
    }
  }
  function albumActions(albumId: number): RemoteAlbumMenu | undefined {
    const restore = recoveryAction(albumId)
    const selected = client.deviceAlbum(albumId, true)
    if (!selected) return restore && { primary: [restore], other: [] }
    const disabled = busy || !!download
    const exportZip: RemoteLibraryAction = {
      label: 'PC取り込み用ZIPを書き出す',
      icon: <Download size={18} />,
      disabled: disabled || !selected.album.tracks.length,
      action: () =>
        void action(async () => {
          const tracks = selected.album.tracks.map((track) =>
            client.deviceTrack(track.id, selected.key),
          )
          if (!tracks.every((track) => track !== undefined))
            throw new Error('端末で取り込んだ曲が見つかりません。')
          const { exportPortableAlbum } = await import('./album-transfer')
          await exportPortableAlbum(selected.key, selected.album, tracks)
          await local.reconnect()
          notify('PC取り込み用ZIPを書き出しました。')
        }),
    }
    const exportCsv: RemoteLibraryAction = {
      label: 'CSVを書き出す',
      icon: <Download size={18} />,
      disabled: disabled || !selected.album.tracks.length,
      action: () => {
        const tracks = selected.album.tracks.map((track) =>
          client.deviceTrack(track.id, selected.key),
        )
        if (!tracks.every((track) => track !== undefined)) {
          reportError('端末で取り込んだ曲が見つかりません。')
          return
        }
        downloadAlbumTrackCsv(selected.album.title, tracks)
      },
    }
    if (local.albumManagedByPC(selected.key))
      return {
        primary: [...(restore ? [restore] : []), exportZip, exportCsv],
        other: [],
      }
    const open =
      (
        kind:
          | 'album'
          | 'cover'
          | 'adjust'
          | 'add'
          | 'reorder'
          | 'deleted'
          | 'csv'
          | 'dance-style',
      ) =>
      () =>
        setLibraryEditor({ kind, albumId })
    const primary: RemoteLibraryAction[] = [
      {
        label: 'アルバム情報を編集',
        icon: <Pencil size={18} />,
        action: open('album'),
        disabled,
      },
      {
        label: danceStyleBatchLabel,
        icon: <ListChecks size={18} />,
        action: open('dance-style'),
        disabled: disabled || !selected.album.tracks.length,
      },
      {
        label: '曲を追加',
        icon: <Plus size={18} />,
        action: open('add'),
        disabled,
      },
      {
        label: 'PCへ送る',
        icon: <Upload size={18} />,
        disabled: disabled || !state.connected || !selected.album.tracks.length,
        action: () => {
          const hostId = remote.pair?.hostId
          if (hostId)
            setAlbumToSend({
              id: albumId,
              title: selected.album.title,
              trackCount: selected.album.tracks.length,
              hostId,
            })
        },
      },
    ]
    if (selected.album.tracks.length > 1)
      primary.push({
        label: '曲を並べ替え',
        icon: <ListOrdered size={18} />,
        action: open('reorder'),
        disabled,
      })
    const other: RemoteLibraryAction[] = [
      exportZip,
      {
        label: selected.album.coverUrl ? '画像を変更・削除' : '画像を登録',
        icon: <ImagePlus size={18} />,
        action: open('cover'),
        disabled,
      },
      ...(selected.album.coverUrl
        ? [
            {
              label: '画像の位置を調整',
              icon: <Move size={18} />,
              action: open('adjust'),
              disabled,
            },
          ]
        : []),
      exportCsv,
      {
        label: ALBUM_CSV_IMPORT,
        icon: <Upload size={18} />,
        disabled: disabled || !selected.album.tracks.length,
        action: open('csv'),
      },
      ...(selected.deleted.length
        ? [
            {
              label: '削除した曲',
              icon: <Undo2 size={18} />,
              action: open('deleted'),
              disabled,
            },
          ]
        : []),
      {
        label: 'アルバムを削除',
        icon: <Trash2 size={18} />,
        action: () =>
          removeDeviceAlbum(
            selected.key,
            selected.album.title,
            selected.album.tracks.length + selected.deleted.length,
          ),
        disabled,
        danger: true,
      },
    ]
    return { primary, other }
  }
  function trackActions(
    albumId: number,
    trackId: number,
  ): RemoteLibraryAction[] | undefined {
    if (!client.deviceAlbum(albumId) || !client.deviceTrack(trackId)) {
      const restore = recoveryAction(albumId, trackId)
      return restore ? [restore] : undefined
    }
    const disabled = busy || !!download
    return [
      {
        label: '曲の情報を編集',
        icon: <Pencil size={18} />,
        action: () => setLibraryEditor({ kind: 'track', albumId, trackId }),
        disabled,
      },
      {
        label: '曲を削除',
        icon: <Trash2 size={18} />,
        action: () => setLibraryEditor({ kind: 'delete', albumId, trackId }),
        disabled,
        danger: true,
      },
    ]
  }
  function recoverySelection(
    albumId: number,
    trackId: number | undefined,
    hostId: string,
  ) {
    const { connected, library } = remote.snapshot()
    if (!connected || !library || remote.pair?.hostId !== hostId) return
    const album = client
      .snapshot()
      .library?.albums.find(({ id }) => id === albumId)
    if (!album) return
    const candidates = album.tracks.flatMap((track) => {
      if (
        client.hasPCTrack(track.id) ||
        (trackId !== undefined && track.id !== trackId)
      )
        return []
      const record = client
        .savedTracks(track.id)
        .find((item) => !item.deletedAt && item.metadata?.hostId === hostId)
      return record?.metadata
        ? [{ track, record, metadata: record.metadata }]
        : []
    })
    const original = candidates[0]?.metadata.album.id
    if (
      !original ||
      candidates.some(({ metadata }) => metadata.album.id !== original)
    )
      return
    return {
      key: savedAlbumKey(candidates[0].record),
      album: { ...album, tracks: candidates.map(({ track }) => track) },
      tracks: candidates.map(({ record }) => record),
      recovery: {
        hostId,
        albumId: original,
        tracks: candidates.map(({ record, metadata }) => ({
          id: metadata.track.id,
          hash: record.hash,
        })),
      },
    }
  }
  function selectedRecovery(request: NonNullable<typeof albumToSend>) {
    if (!request.recovery) return
    const selected = recoverySelection(
      request.id,
      request.trackId,
      request.hostId,
    )
    if (
      selected &&
      JSON.stringify(selected.recovery) === JSON.stringify(request.recovery)
    )
      return selected
  }
  function recoveryAction(
    albumId: number,
    trackId?: number,
  ): RemoteLibraryAction | undefined {
    const hostId = remote.pair?.hostId
    if (!hostId || !state.connected) return
    const selected = recoverySelection(albumId, trackId, hostId)
    if (!selected) return
    return {
      label:
        trackId === undefined ? '保存済みの曲をPCへ復旧…' : 'この曲をPCへ復旧…',
      icon: <Upload size={18} />,
      disabled: busy || !!download,
      action: () =>
        setAlbumToSend({
          id: albumId,
          title: selected.album.title,
          trackCount: selected.tracks.length,
          hostId,
          recovery: selected.recovery,
          trackId,
        }),
    }
  }
  async function action(fn: () => Promise<unknown>, connecting = false) {
    if (gate.current) return
    gate.current = true
    setBusy(true)
    try {
      await fn()
      if (connecting) {
        const { connected, error } = remote.snapshot()
        if (!connected && error) notifyConnectionFailure(error)
      }
    } catch (error) {
      if (connecting && !remote.snapshot().connected)
        notifyConnectionFailure(message(error))
      else reportError(message(error))
    } finally {
      gate.current = false
      setBusy(false)
    }
  }
  function updateApp() {
    if (!updateRegistration || transfer.current) return
    const playbackInProgress = () => {
      const pcPlayback = mode === 'remote' ? remote.snapshot().player : null
      return (
        playback.loadingTrack ||
        playback.playing ||
        playback.waiting !== null ||
        pcPlayback?.playing ||
        pcPlayback?.waiting != null
      )
    }
    void action(async () => {
      if (playbackInProgress()) {
        reportError('再生を停止してからアプリを更新してください。')
        return
      }
      setUpdatingApp(true)
      try {
        const worker = await findAppUpdate(updateRegistration)
        if (!worker) {
          notify('アプリは最新版です。')
          return
        }
        if (playbackInProgress()) {
          reportError('再生を停止してからアプリを更新してください。')
          return
        }
        await activateAppUpdate(worker)
        location.reload()
      } catch {
        reportError(
          'アプリを更新できませんでした。接続を確認して、もう一度お試しください。',
        )
      } finally {
        setUpdatingApp(false)
      }
    })
  }
  useEffect(() => {
    // Clear the invitation from browser history; registration remains explicit.
    if (launch.connection)
      rememberConnection(launch.connection, nameRef.current)
    if (location.hash)
      history.replaceState(null, '', location.pathname + location.search)
    const receive = () => {
      try {
        const connection = readPortableLaunch(location.hash)
        if (connection) {
          updateConnection(connection)
          setMenuOpen(false)
          setPage('connection')
          setConnectionError(null)
          notify(
            'PCの接続先を読み取りました。端末名を確認して「PCへ接続・登録」を押してください。',
          )
        }
      } catch (error) {
        setConnectionError(message(error))
        setMenuOpen(false)
        setPage('connection')
        reportError(message(error))
      } finally {
        history.replaceState(null, '', location.pathname + location.search)
      }
    }
    window.addEventListener('hashchange', receive)
    return () => window.removeEventListener('hashchange', receive)
  }, [notify, reportError, launch, rememberConnection, updateConnection])
  useEffect(() => {
    playback.audio.hidden = true
    document.body.append(playback.audio)
    let active = true
    const selection = readPlaybackSelection()
    let restoringSelection = !!selection
    const saveSelection = () => {
      if (restoringSelection && !playback.track) return
      savePlaybackSelection(
        playback.track
          ? {
              trackKey: playback.track.key,
              entryId: playback.queueEntryId,
              albumTrackKeys: playback.filteredAlbumTrackKeys,
            }
          : null,
      )
    }
    window.addEventListener('pagehide', saveSelection)
    void (async () => {
      if (isDesktopPreview && location.search !== EMPTY_PREVIEW_QUERY) {
        try {
          const { seedPreviewSamples } = await import('./preview/samples')
          const added = await seedPreviewSamples()
          if (active && added)
            notify(`サンプル音源を${added}曲追加しました。`, 'info')
        } catch (error) {
          if (active)
            reportError(`サンプル音源を追加できませんでした。${message(error)}`)
        }
      }
      await refresh()
      await client.initialize()
      const previous = await getSetting<Target>('mode')
      const savedSidebar = await getSetting<boolean>('sidebarOpen')
      const savedTabletSidebar = await getSetting<boolean>('tabletSidebarOpen')
      const savedPlayerDetailsSide =
        await getSetting<PlayerDetailsSide>('playerDetailsSide')
      const savedAlbumFilter = await getSetting<boolean>('savedAlbumsOnly')
      const savedTagPriority = await getSetting<boolean>('tagPriority')
      const savedTempoUnit = await getSetting<TempoUnit>('tempoUnit')
      const savedOtherTagSuggestions = await getSetting<boolean>(
        'showOtherTagSuggestions',
      )
      if (!active) return
      if (typeof savedSidebar === 'boolean') setDesktopSidebarOpen(savedSidebar)
      if (typeof savedTabletSidebar === 'boolean')
        setTabletSidebarOpen(savedTabletSidebar)
      if (savedPlayerDetailsSide === 'left') setPlayerDetailsSide('left')
      if (typeof savedAlbumFilter === 'boolean')
        setSavedAlbumsOnly(savedAlbumFilter)
      setTagPriority(savedTagPriority === true)
      setTempoUnit(savedTempoUnit === 'mpm' ? 'mpm' : 'bpm')
      setShowOtherTagSuggestions(savedOtherTagSuggestions !== false)
      if (previous === 'remote' || (!previous && launch.connection)) {
        client.setTarget('remote')
        setMode('remote')
      }
      const saved = await pairs()
      const base = await getSetting<string>('pc')
      const preferredBase = launch.connection
        ? connectionBase(launch.connection)
        : (base ?? connectionBase(storedConnection?.url ?? ''))
      const pair = saved.find((pair) => pair.base === preferredBase)
      if (active && pair && !launch.connection && !storedConnection) {
        setConnection(pair.base)
        setName(pair.name)
        nameRef.current = pair.name
        rememberConnection(pair.base, pair.name)
      }
      if (active && pair) {
        if (base !== pair.base) await setSetting('pc', pair.base)
        if (active) void remote.connect(pair)
      }
      if (active) {
        if (selection)
          void client
            .restoreLocalSelection(selection)
            .catch((error) => {
              if (active)
                reportError(
                  `選んでいた曲を読み込めませんでした。 ${message(error)}`,
                )
            })
            .finally(() => {
              restoringSelection = false
            })
        setInitialized(true)
      }
    })().catch((error) => {
      if (active) {
        setInitializationError(message(error))
        reportError(message(error))
        setInitialized(true)
      }
    })
    return () => {
      active = false
      window.removeEventListener('pagehide', saveSelection)
      client.dispose()
      local.dispose()
      playback.dispose()
      playback.audio.remove()
      remote.dispose()
      transfer.current?.abort()
    }
  }, [
    playback,
    local,
    remote,
    client,
    launch,
    reportError,
    storedConnection,
    rememberConnection,
  ])
  useEffect(() => {
    if (!('serviceWorker' in navigator) || !window.isSecureContext) {
      setOfflineError('オフライン起動にはHTTPSでの配信が必要です。')
      notify(
        'オフライン起動にはHTTPSでの配信が必要です。localhostは開発確認専用です。',
        'warning',
      )
      return
    }
    let active = true
    let stopWatching: (() => void) | undefined
    setOfflineReady(!!navigator.serviceWorker.controller)
    const controller = () => {
      setOfflineReady(!!navigator.serviceWorker.controller)
    }
    navigator.serviceWorker.addEventListener('controllerchange', controller)
    void navigator.serviceWorker
      .register(`${import.meta.env.BASE_URL}sw.js`, {
        scope: import.meta.env.BASE_URL,
        updateViaCache: 'none',
      })
      .then(async (registration) => {
        if (!active) return
        setUpdateRegistration(registration)
        stopWatching = watchAppUpdates(registration, setUpdateAvailable)
        await navigator.serviceWorker.ready
        if (active) setOfflineReady(!!navigator.serviceWorker.controller)
      })
      .catch(() => {
        if (active && !navigator.serviceWorker.controller) {
          setOfflineError(
            'アプリ本体をオフライン用に保存できませんでした。接続中にページを再読み込みしてください。',
          )
          reportError(
            'アプリ本体をオフライン用に保存できませんでした。接続中にページを再読み込みしてください。',
          )
        }
      })
    return () => {
      active = false
      stopWatching?.()
      navigator.serviceWorker.removeEventListener(
        'controllerchange',
        controller,
      )
    }
  }, [notify, reportError])
  useEffect(() => {
    if (!('mediaSession' in navigator) || mode !== 'local') return
    const handlers = {
      play: () => {
        if (playback.track && !playback.playing)
          void local
            .command({ type: 'toggle' })
            .catch((error) => reportError(message(error)))
      },
      pause: () => {
        if (playback.playing || playback.waiting !== null)
          void local
            .command({ type: 'toggle' })
            .catch((error) => reportError(message(error)))
      },
      stop: () => playback.stop(),
      nexttrack: () => {
        void local
          .command({ type: 'step', direction: 1 })
          .catch((error) => reportError(message(error)))
      },
      previoustrack: () => {
        void local
          .command({ type: 'step', direction: -1 })
          .catch((error) => reportError(message(error)))
      },
      seekbackward: () => {
        void local
          .command({ type: 'seekBy', direction: -1 })
          .catch((error) => reportError(message(error)))
      },
      seekforward: () => {
        void local
          .command({ type: 'seekBy', direction: 1 })
          .catch((error) => reportError(message(error)))
      },
    }
    for (const [type, callback] of Object.entries(handlers)) {
      try {
        navigator.mediaSession.setActionHandler(
          type as MediaSessionAction,
          callback,
        )
      } catch {
        /* Optional. */
      }
    }
    return () => {
      for (const type of Object.keys(handlers)) {
        try {
          navigator.mediaSession.setActionHandler(
            type as MediaSessionAction,
            null,
          )
        } catch {
          /* Optional. */
        }
      }
    }
  }, [mode, playback, local, reportError])
  async function finishSwitch(next: Target, stop: boolean) {
    await action(async () => {
      if (next === 'remote' && !remote.snapshot().connected) return
      if (mode === 'local' && stop) playback.stop()
      if (mode === 'remote') {
        if (state.connected && state.session?.controlId) {
          // State events may lag the PC by a fraction of a second. An explicit
          // stop choice also cancels waiting/paused playback on the owning PC.
          if (stop)
            await remote.command({ type: 'stop' }, state.session.controlId)
          await remote.release(state.session.controlId)
        } else if (stop && state.player?.playing)
          throw new Error(
            'PCを停止できません。接続と操作権を確認するか、継続を選んでください。',
          )
        if (!state.connected && state.session?.controlId)
          notify(
            'PCと通信できないため操作権を解除できませんでした。必要ならPCから解除してください。',
            'warning',
          )
      }
      if (!stop)
        notify(
          `${mode === 'remote' ? 'PC' : '端末'}側の再生は継続する場合があります。切り替え先では自動再生しません。`,
          'warning',
        )
      client.setTarget(next)
      setMode(next)
      setSwitchTo(null)
      await setSetting('mode', next)
    })
  }
  function switchMode(next: Target) {
    if (next === mode || busy || !initialized) return
    if (next === 'remote' && !remote.snapshot().connected) return
    if (playing || (mode === 'remote' && state.session?.controlId))
      setSwitchTo(next)
    else void finishSwitch(next, true)
  }
  function sendDeviceAlbum() {
    if (!albumToSend) return
    if (transfer.current || gate.current) return
    const request = albumToSend
    const { id, hostId, title, trackCount } = request
    const restore = selectedRecovery(request)
    const selected = request.recovery ? restore : client.deviceAlbum(id)
    setAlbumToSend(null)
    if (!remote.snapshot().connected || remote.pair?.hostId !== hostId) {
      reportError('受け取り先のPCに接続してから、もう一度お試しください。')
      return
    }
    if (
      !selected ||
      selected.album.title !== title ||
      selected.album.tracks.length !== trackCount
    ) {
      reportError(
        'アルバムの状態が変わりました。開き直してからお試しください。',
      )
      return
    }
    const tracks =
      restore?.tracks ??
      selected.album.tracks.map((track) => client.deviceTrack(track.id))
    if (!tracks.every((track) => track !== undefined)) {
      reportError('端末で取り込んだ曲が見つかりません。')
      return
    }
    const controller = new AbortController()
    transfer.current = controller
    setSendingAlbum(true)
    setDownload('送るアルバムを準備しています…')
    void (async () => {
      const { buildPortableAlbum } = await import('./album-transfer')
      const zip = await buildPortableAlbum(
        selected.key,
        selected.album,
        tracks,
        controller.signal,
        restore?.recovery,
      )
      if (remote.pair?.hostId !== hostId)
        throw new Error('接続先のPCが変わりました。')
      if (restore && !selectedRecovery(request))
        throw new Error('PCとの接続または復旧対象が変わりました。')
      const result = await remote.sendAlbum(
        zip,
        selected.album.title,
        tracks.length,
        controller.signal,
        setDownload,
        restore?.recovery,
      )
      const { imported, skipped } = result
      if (
        !Number.isSafeInteger(imported) ||
        imported < 0 ||
        !Number.isSafeInteger(skipped) ||
        skipped < 0 ||
        imported + skipped !== tracks.length
      )
        throw new Error('PCですべての曲の取り込みを確認できませんでした。')
      if (restore) {
        notify(
          imported
            ? `${imported}曲をPCに復旧しました。`
            : '対象の曲はすでにPCに登録されています。',
          'success',
        )
        return
      }
      try {
        await handOffAlbumToPC(selected.key, hostId)
      } catch {
        reportError(
          'PCにアルバムが届きました。管理の引き継ぎを保存できなかったため、もう一度送ってください。',
        )
        return
      }
      notify(`「${title}」の管理をPCに引き継ぎました。`, 'success')
      await local.reconnect()
      client.refreshAlbumPlayback()
    })()
      .catch((error) => {
        if (controller.signal.aborted) notify('PCへの転送を中止しました。')
        else reportError(message(error))
      })
      .finally(() => {
        transfer.current = null
        setDownload(null)
        setSendingAlbum(false)
      })
  }
  function downloadTrack(id: number) {
    if (transfer.current || gate.current || client.savedTrackIds.has(id)) return
    let actual: number
    try {
      actual = client.remoteTrackId(id)
    } catch (error) {
      reportError(message(error))
      return
    }
    const controller = new AbortController()
    transfer.current = controller
    setDownload('音源のダウンロードを準備しています…')

    const timer = setTimeout(() => controller.abort(), 10 * 60 * 1000)
    void remote
      .download(actual, controller.signal, setDownload)
      .then(async (saved) => {
        if (saved) notify(`「${saved.title}」を端末に保存しました。`, 'success')
        await refresh()
      })
      .catch((error) => {
        if (!controller.signal.aborted) reportError(message(error))
        else notify('ダウンロードを中止しました。完了前の音源は保存しません。')
      })
      .finally(() => {
        clearTimeout(timer)
        transfer.current = null
        setDownload(null)
      })
  }
  function removeDeviceAlbum(key: string, title: string, count: number) {
    if (transfer.current) return
    setDeleteConfirmation({
      description: `「${title}」を端末から完全に削除しますか？アルバム情報と、削除済みの曲を含む${count}曲が削除されます。対象の曲やアルバムはプレイリスト・グループからも外れます。`,
      affectsCurrent: () => {
        const current = playback.track
        return !!current && !current.metadata && savedAlbumKey(current) === key
      },
      remove: async () => {
        await client.removeDeviceAlbum(key)
        await refresh()
        notify(`「${title}」を端末から削除しました。`, 'success')
      },
    })
  }
  function removeSavedTracks(
    saved: SavedTrack[],
    album?: { title: string; count: number },
  ) {
    if (!saved.length || transfer.current) return
    const subject = album
      ? `「${album.title}」の保存済み${album.count}曲`
      : `「${saved[0].title}」`
    const original = saved.every(
      (track) => track.metadata || local.albumManagedByPC(savedAlbumKey(track)),
    )
      ? 'PCの音源は残ります。'
      : '保存管理から削除すると復元できません。'
    const keys = saved.map((track) => track.key)
    setDeleteConfirmation({
      description: `${subject}を端末内から${album ? '一括' : ''}削除しますか？${original}`,
      affectsCurrent: () => keys.some((key) => key === playback.track?.key),
      remove: async () => {
        const deleted = await deleteTracks(keys)
        playback.discardDeletedSelection(deleted.keys)
        await refresh()
        notify(
          album
            ? `${subject}を端末内から削除しました。`
            : '保存した楽曲を削除しました。',
          'success',
        )
      },
    })
  }
  function removeSavedAlbum(id: number) {
    const album = client
      .snapshot()
      .library?.albums.find((album) => album.id === id)
    if (!album) return
    removeSavedTracks(client.savedAlbumTracks(id), {
      title: album.title,
      count: client.albumSaveStatus(id)?.saved ?? 0,
    })
  }
  function downloadAlbum(id: number) {
    if (transfer.current || gate.current || !state.connected) return
    const album = client
      .snapshot()
      .library?.albums.find((album) => album.id === id)
    if (!album) return
    const savedIds = client.savedTrackIds
    const savedCount = album.tracks.filter((track) =>
      savedIds.has(track.id),
    ).length
    const selected = album.tracks.filter(
      (track) =>
        !savedIds.has(track.id) && client.downloadableTrackIds.has(track.id),
    )
    if (!selected.length) return
    const unavailable = album.tracks.length - savedCount - selected.length
    if (
      !confirm(
        `「${album.title}」の未保存の${selected.length}曲を端末へダウンロードしますか？保存済み${savedCount}曲はスキップします。${unavailable ? `PCで取得できない${unavailable}曲は対象外です。` : ''}途中で中止した場合も、保存が完了した曲は残ります。`,
      )
    )
      return
    const source = remote.pair
    const targets = selected.map((track) => ({
      ...track,
      remoteId: client.remoteTrackId(track.id),
    }))
    const controller = new AbortController()
    transfer.current = controller
    setDownload(`「${album.title}」0/${targets.length}曲 · 準備中`)
    void (async () => {
      let completed = 0
      try {
        for (const track of targets) {
          controller.signal.throwIfAborted()
          if (remote.pair !== source)
            throw new Error(
              '接続先が変わったため、ダウンロードを停止しました。',
            )
          const timer = setTimeout(() => controller.abort(), 10 * 60 * 1000)
          try {
            const saved = await remote.download(
              track.remoteId,
              controller.signal,
              (progress) =>
                setDownload(
                  `「${album.title}」${completed}/${targets.length}曲 · ${track.title} · ${progress}`,
                ),
              { confirm: false },
            )
            if (saved) completed++
          } finally {
            clearTimeout(timer)
          }
          await refresh()
        }
        notify(
          `「${album.title}」の${completed}曲を端末に保存しました。${savedCount ? `保存済み${savedCount}曲はスキップしました。` : ''}${unavailable ? `取得できない${unavailable}曲は対象外です。` : ''}`,
          'success',
        )
      } catch (error) {
        const retained = `${completed}/${targets.length}曲を保存済みです。完了した曲は残ります。`
        if (controller.signal.aborted)
          notify(
            `「${album.title}」のダウンロードを中止しました。${retained}`,
            'warning',
          )
        else
          reportError(
            `「${album.title}」のダウンロードを停止しました。${retained}${message(error)}`,
          )
      } finally {
        transfer.current = null
        setDownload(null)
      }
    })()
  }
  async function leaveOldPC() {
    if (transfer.current)
      throw new Error(
        'ダウンロードを完了または中止してから接続先を変更してください。',
      )
    if (!state.session?.controlId) return
    if (
      state.player?.playing &&
      !confirm(
        '接続先を変更すると、現在のPCの再生は継続します。操作権を解除して接続先を変更しますか？',
      )
    )
      throw new Error('接続先の変更をキャンセルしました。')
    if (!state.connected)
      throw new Error(
        '現在のPCへ再接続し、操作権を解除してから接続先を変更してください。',
      )
    await remote.release()
  }
  const closeMenu = () => setMenuOpen(false)
  const openPage = (next: ManagementPage, trigger: HTMLButtonElement) => {
    pageReturnFocus.current = menuOpen
      ? (desktop ? managementButton : menuButton).current
      : trigger
    closeMenu()
    setPage(next)
  }
  const closePage = () => {
    setScannerOpen(false)
    setPage(null)
  }
  const connecting = state.phase === 'loading'
  const connectionStatus = connecting
    ? 'PC接続処理中'
    : state.connected
      ? 'PC接続中'
      : 'PC未接続'
  const showControl = mode === 'remote' && state.connected
  const hasControl = !!state.session?.controlId
  const controlStatus = showControl
    ? hasControl
      ? 'この端末で操作中'
      : state.session?.controller
        ? `${state.session.controller.name}が操作中`
        : 'PCの操作権が必要です'
    : null
  const networkStatus = controlStatus
    ? `${connectionStatus}。 ${controlStatus}`
    : connectionStatus
  const reconnectPair = remote.pair
  const canReconnect =
    initialized &&
    registered.some(
      (pair) =>
        pair.base === reconnectPair?.base && pair.token === reconnectPair.token,
    )
  const reconnectButton = (
    <button
      disabled={busy || !canReconnect || !!download}
      onClick={() => void action(() => remote.reconnect(), true)}
    >
      <RefreshCw size={17} />
      PCへ再接続
    </button>
  )
  const switchPCUnavailable = switchTo === 'remote' && !state.connected
  const updateDisabled =
    !updateRegistration || !offlineReady || busy || !!download
  const header = ({ title, openOwnership }: RemoteHeaderContext) => (
    <>
      <header className="remote-header portable-header">
        <button
          className="remote-icon"
          ref={menuButton}
          aria-label={
            desktop
              ? sidebarOpen
                ? 'サイドバーを折りたたむ'
                : 'サイドバーを広げる'
              : 'メニューを開く'
          }
          aria-expanded={desktop ? sidebarOpen : menuOpen}
          aria-controls={desktop ? 'portable-sidebar' : 'portable-menu'}
          onClick={() => {
            if (desktop) {
              const next = !sidebarOpen
              if (fullWidth) setDesktopSidebarOpen(next)
              else setTabletSidebarOpen(next)
              void setSetting(
                fullWidth ? 'sidebarOpen' : 'tabletSidebarOpen',
                next,
              ).catch((error) => reportError(message(error)))
            } else setMenuOpen(true)
          }}
        >
          {desktop ? (
            sidebarOpen ? (
              <PanelLeftClose size={22} />
            ) : (
              <PanelLeftOpen size={22} />
            )
          ) : (
            <Menu size={23} />
          )}
        </button>
        {desktop ? (
          <div className="portable-breadcrumb">
            <span>ライブラリ</span>
            <span>/</span>
            <strong>{title}</strong>
          </div>
        ) : (
          <h1>
            <AppIcon size={27} />
            <span className="portable-brand-name">Dance Music</span>
          </h1>
        )}
        {desktop && (
          <div className="portable-header-actions">
            <button ref={managementButton} onClick={() => setMenuOpen(true)}>
              <Settings2 size={17} />
              接続・管理
            </button>
          </div>
        )}
        <button
          type="button"
          className={`remote-icon remote-network ${state.connected && (!showControl || hasControl) ? 'online' : ''}`}
          aria-label={showControl ? 'PCの操作権を開く' : 'PC接続・登録を開く'}
          aria-describedby="portable-network-status"
          aria-haspopup="dialog"
          title={networkStatus}
          onClick={(event) => {
            if (showControl) openOwnership(event.currentTarget)
            else openPage('connection', event.currentTarget)
          }}
        >
          {connecting ? (
            <LoaderCircle
              className="portable-spin"
              size={21}
              aria-hidden="true"
            />
          ) : showControl ? (
            hasControl ? (
              <LockKeyholeOpen size={21} aria-hidden="true" />
            ) : (
              <LockKeyhole size={21} aria-hidden="true" />
            )
          ) : state.connected ? (
            <Wifi size={21} aria-hidden="true" />
          ) : (
            <WifiOff size={21} aria-hidden="true" />
          )}
        </button>
        <span
          id="portable-network-status"
          className="remote-sr-only"
          role="status"
        >
          {networkStatus}
        </span>
      </header>
      {updateAvailable && (
        <div className="portable-update-notice">
          <div className="portable-update-notice-copy" role="status">
            <strong>
              {updatingApp
                ? 'アプリを更新しています'
                : 'アプリの更新があります'}
            </strong>
            {!updatingApp && (
              <span>
                {desktop
                  ? '右のアイコンを押して更新してください。'
                  : '更新アイコンをタップして更新してください。'}
              </span>
            )}
          </div>
          <button
            type="button"
            className="remote-icon remote-primary"
            aria-label={updatingApp ? 'アプリを更新中' : 'アプリを更新'}
            title="アプリを更新"
            disabled={updateDisabled}
            onClick={updateApp}
          >
            {updatingApp ? (
              <LoaderCircle
                className="portable-spin"
                size={20}
                aria-hidden="true"
              />
            ) : (
              <CloudDownload size={20} aria-hidden="true" />
            )}
          </button>
        </div>
      )}
    </>
  )
  const toolbar = (
    <div className="portable-toolbar">
      <nav aria-label="再生先">
        <button
          aria-pressed={mode === 'remote'}
          disabled={busy || !initialized || !state.connected}
          onClick={() => switchMode('remote')}
        >
          PCで再生
        </button>
        <button
          aria-pressed={mode === 'local'}
          disabled={busy || !initialized}
          onClick={() => switchMode('local')}
        >
          端末で再生
        </button>
      </nav>
      {initializationError && (
        <p className="remote-error" role="alert">
          {initializationError}
        </p>
      )}
      {download && (
        <aside className="portable-download" role="status">
          <span>{download}</span>
          <button onClick={() => transfer.current?.abort()}>
            {sendingAlbum ? '転送を中止' : 'ダウンロードを中止'}
          </button>
        </aside>
      )}
    </div>
  )
  return (
    <>
      <RemoteApp
        client={client}
        toolbar={toolbar}
        notifications={!menuOpen && !page && <ToastViewport store={toasts} />}
        playbackNotice={
          mode === 'local' &&
          outputRecovery && (
            <div className="portable-output-recovery">
              <span role="status">
                {outputRecovery === 'repairing'
                  ? '音声出力を復旧しています…'
                  : '音声出力が止まりました。'}
              </span>
              {outputRecovery === 'manual' && (
                <button onClick={playback.recoverOutput}>音声出力を復旧</button>
              )}
            </div>
          )
        }
        header={header}
        desktopLayout={desktop}
        compactPlayer={!desktop}
        sidebarLayout={sidebarOpen ? 'full' : 'compact'}
        playerDetailsSide={playerDetailsSide}
        onPlayerDetailsSideChange={(side) => {
          void setSetting('playerDetailsSide', side)
            .then(() => setPlayerDetailsSide(side))
            .catch((error) => reportError(message(error)))
        }}
        tagPriority={tagPriority}
        tempoUnit={tempoUnit}
        savedAlbumsOnly={savedAlbumsOnly}
        onSavedAlbumsOnlyChange={(value) => {
          setSavedAlbumsOnly(value)
          void setSetting('savedAlbumsOnly', value).catch((error) =>
            reportError(message(error)),
          )
        }}
        renderSidebar={
          desktop
            ? (navigation) => (
                <aside
                  className="portable-sidebar"
                  id="portable-sidebar"
                  aria-label="ライブラリのサイドバー"
                >
                  <div className="portable-sidebar-brand">
                    <AppIcon size={42} />
                    <div>
                      <strong>Dance Music</strong>
                      <small>LIBRARY</small>
                    </div>
                  </div>
                  <p className="portable-sidebar-label">マイライブラリ</p>
                  {navigation}
                  <p className="portable-sidebar-status">
                    <span />
                    {mode === 'local' ? '端末内ライブラリ' : connectionStatus}
                  </p>
                  <div className="portable-sidebar-bottom">
                    <button
                      aria-label="音源を追加"
                      title="音源を追加"
                      onClick={(event) =>
                        openPage('import', event.currentTarget)
                      }
                    >
                      <Download size={19} />
                      <span>音源を追加</span>
                    </button>
                    <button
                      aria-label="接続・管理"
                      title="接続・管理"
                      onClick={() => setMenuOpen(true)}
                    >
                      <Settings2 size={19} />
                      <span>接続・管理</span>
                    </button>
                    <small>Dance Music Portable · v{version}</small>
                  </div>
                </aside>
              )
            : undefined
        }
        libraryIntro={
          <section className="portable-library-intro">
            <div>
              <h2>
                わたしのCD棚<span>.</span>
              </h2>
            </div>
            <div className="portable-library-actions">
              <button
                className="remote-primary"
                onClick={(event) => openPage('import', event.currentTarget)}
              >
                <Download size={18} />
                音源を取り込む
              </button>
              <button
                disabled={busy || !initialized}
                onClick={() =>
                  void action(async () => {
                    await refresh()
                    if (state.connected) await remote.reconnect()
                  })
                }
              >
                <RotateCw size={18} />
                再読み込み
              </button>
            </div>
          </section>
        }
        emptyAlbumAction={
          !desktop &&
          !initializationError && (
            <button
              type="button"
              className="remote-primary"
              disabled={busy || !!download}
              onClick={(event) => openPage('import', event.currentTarget)}
            >
              <Download size={18} />
              音源を取り込む
            </button>
          )
        }
        onNotice={toasts.push}
        renderManagement={(controls) => {
          const connectionInfo = (
            <>
              <div className="portable-toolbar-meta" role="status">
                {connectionStatus}
              </div>
              {state.error && !state.connected && (
                <p className="remote-error">{state.error}</p>
              )}
              {controls.ownership}
              {mode === 'local' && state.session && (
                <p className="portable-device-info">
                  この端末：{state.session.device.name}
                  <br />
                  {state.session.controller
                    ? `${state.session.controller.name}がPCを操作中`
                    : 'PCの操作権は未取得'}
                  <br />
                  PCの操作は「PCで再生」に切り替えて行います。
                </p>
              )}
            </>
          )
          if (page === 'connection') {
            return (
              <PortablePage
                key="connection"
                title="PC接続・登録"
                onClose={closePage}
                returnFocusRef={pageReturnFocus}
              >
                <section
                  className="portable-panel portable-connection-status"
                  aria-label="接続状態"
                >
                  <h2>接続状態</h2>
                  {connectionInfo}
                  {reconnectButton}
                </section>
                <section className="portable-panel" aria-label="端末登録">
                  <h2>端末登録</h2>
                  <p>
                    PCの「端末接続」で「スマホでの再生・音源保存を許可」をオンにし、QRコードを読み取ってください。
                  </p>
                  <button
                    type="button"
                    className="portable-scan-button"
                    ref={scannerButton}
                    disabled={busy || !initialized || !!download || photoBusy}
                    onClick={() => setScannerOpen(true)}
                  >
                    <ScanQrCode size={20} />
                    QRコードを読み取る
                  </button>
                  <PortableQRPhoto
                    onRead={readConnection}
                    onBusyChange={setPhotoBusy}
                    disabled={busy || !!download}
                  />
                  <p className="portable-home-registration">
                    ホーム画面版で使う場合は、先にホーム画面へ追加し、そのアイコンから開いて登録してください。
                  </p>
                  <form
                    onSubmit={(event) => {
                      event.preventDefault()
                      setConnectionError(null)
                      void action(async () => {
                        try {
                          await leaveOldPC()
                          await remote.register(connection, name)
                          if (remote.snapshot().connected)
                            notify('PCに接続しました。', 'success')
                          if (remote.pair && remote.snapshot().connected) {
                            setConnection(remote.pair.base)
                            rememberConnection(remote.pair.base, name)
                          }
                          await refresh()
                          if (remote.pair)
                            await setSetting('pc', remote.pair.base)
                        } catch (error) {
                          setConnectionError(message(error))
                          throw error
                        }
                      }, true)
                    }}
                  >
                    <label>
                      初回登録用URL・接続用URL
                      <input
                        ref={connectionInput}
                        value={connection}
                        onChange={(event) =>
                          updateConnection(event.target.value)
                        }
                        disabled={busy || !initialized}
                        maxLength={4096}
                        autoComplete="off"
                        spellCheck={false}
                        required
                      />
                    </label>
                    <label>
                      端末名
                      <input
                        ref={nameInput}
                        value={name}
                        onChange={(event) => {
                          setName(event.target.value)
                          nameRef.current = event.target.value
                          rememberConnection(connection, event.target.value)
                        }}
                        disabled={busy || !initialized}
                        maxLength={40}
                        required
                      />
                    </label>
                    {registrationConnection && (
                      <label>
                        保存した初回登録用URL
                        <input
                          value={registrationConnection}
                          readOnly
                          spellCheck={false}
                          autoComplete="off"
                        />
                      </label>
                    )}
                    <p className="portable-connection-hint">
                      初回登録用URLが使用済みの場合は、PCで新しいQRコードを表示してください。
                    </p>
                    <button
                      disabled={busy || !initialized || !!download || photoBusy}
                    >
                      {busy ? '接続・登録中…' : 'PCへ接続・登録'}
                    </button>
                    {connectionError && (
                      <p className="remote-error" role="alert">
                        {connectionError}
                      </p>
                    )}
                  </form>
                  <button
                    disabled={busy || !initialized || !!download || photoBusy}
                    onClick={() => {
                      if (
                        !confirm(
                          '保存した入力URLを消去しますか？ 登録済みPCと保存した音源は残ります。',
                        )
                      )
                        return
                      try {
                        clearConnectionURL(name)
                        setRegistrationConnection('')
                        setConnection('')
                        setConnectionError(null)
                      } catch {
                        reportError('保存したURLを消去できませんでした。')
                      }
                    }}
                  >
                    保存した入力URLを消去
                  </button>
                </section>
                {registered.length > 0 && (
                  <section className="portable-panel" aria-label="登録済みPC">
                    <h2>登録済みPC</h2>
                    {registered.map((pair) => (
                      <div className="portable-pair" key={pair.base}>
                        <button
                          disabled={busy || !!download}
                          onClick={() =>
                            void action(async () => {
                              if (remote.pair?.base !== pair.base)
                                await leaveOldPC()
                              await remote.connect(pair)
                              setConnection(pair.base)
                              setName(pair.name)
                              nameRef.current = pair.name
                              rememberConnection(pair.base, pair.name)
                              if (remote.snapshot().connected)
                                notify('PCに接続しました。', 'success')
                              await setSetting('pc', pair.base)
                            }, true)
                          }
                        >
                          PCへ再接続（{pair.name}）
                        </button>
                        <small>{pair.base}</small>
                        <button
                          disabled={busy || !!download}
                          aria-label={`${pair.name}の接続情報を消去`}
                          onClick={() =>
                            void action(async () => {
                              if (
                                !confirm(
                                  'この端末の接続情報を消去しますか？ PC側の登録解除はPCの端末管理から行ってください。',
                                )
                              )
                                return
                              if (remote.pair?.base === pair.base) {
                                if (state.connected) await remote.release()
                                remote.disconnect()
                              }
                              await forgetPair(pair.base)
                              if (
                                connectionBase(
                                  readConnectionPreferences()?.url ?? '',
                                ) === pair.base
                              ) {
                                clearConnectionURL(name)
                                setRegistrationConnection('')
                              }
                              if (connectionBase(connection) === pair.base) {
                                setConnection('')
                              }
                              if ((await getSetting('pc')) === pair.base)
                                await setSetting('pc', null)
                              await refresh()
                            })
                          }
                        >
                          接続情報を消去
                        </button>
                      </div>
                    ))}
                  </section>
                )}
                <ToastViewport store={toasts} />
              </PortablePage>
            )
          }
          if (page === 'display') {
            return (
              <PortablePage
                title="表示設定"
                onClose={closePage}
                returnFocusRef={pageReturnFocus}
              >
                <div className="portable-display-settings">
                  <section className="portable-track-display">
                    <h2 id="portable-track-display-title">曲一覧の表示</h2>
                    <div
                      className="remote-album-filter"
                      role="group"
                      aria-labelledby="portable-track-display-title"
                      aria-describedby="portable-track-display-description"
                    >
                      {([false, true] as const).map((value) => (
                        <button
                          key={String(value)}
                          type="button"
                          aria-pressed={tagPriority === value}
                          disabled={busy || !initialized}
                          onClick={() =>
                            void action(async () => {
                              if (value === tagPriority) return
                              await setSetting('tagPriority', value)
                              setTagPriority(value)
                            })
                          }
                        >
                          {value ? 'タグを優先' : '曲名を優先'}
                        </button>
                      ))}
                    </div>
                    <p id="portable-track-display-description">
                      タグ優先では、ダンス種目の下に曲名を表示し、再生時間を強調します。設定はこの端末に保存します。
                    </p>
                  </section>
                  <TempoUnitSetting
                    value={tempoUnit}
                    disabled={busy || !initialized}
                    onChange={(unit) =>
                      void action(async () => {
                        await setSetting('tempoUnit', unit)
                        setTempoUnit(unit)
                      })
                    }
                  />
                  <label className="remote-setting-heading portable-tag-suggestion-toggle">
                    <span>
                      <strong id="portable-tag-suggestion-label">
                        その他のタグボタンを表示
                      </strong>
                      <small id="portable-tag-suggestion-description">
                        曲・アルバムの編集画面で、タグ候補と追加済みのタグを外すボタンを表示します。
                      </small>
                    </span>
                    <input
                      type="checkbox"
                      role="switch"
                      aria-labelledby="portable-tag-suggestion-label"
                      aria-describedby="portable-tag-suggestion-description"
                      checked={showOtherTagSuggestions}
                      disabled={busy || !initialized}
                      onChange={(event) => {
                        const enabled = event.target.checked
                        void action(async () => {
                          await setSetting('showOtherTagSuggestions', enabled)
                          setShowOtherTagSuggestions(enabled)
                        })
                      }}
                    />
                  </label>
                </div>
                <ToastViewport store={toasts} />
              </PortablePage>
            )
          }
          if (page === 'storage') {
            return (
              <PortableStoragePage
                albums={localState.library?.albums}
                local={local}
                storage={storage}
                disabled={busy || !!download || !initialized}
                onPersist={() =>
                  void action(async () => {
                    const allowed = await navigator.storage?.persist?.()
                    notify(
                      allowed
                        ? '永続保存が許可されました。'
                        : '永続保存は許可されませんでした。',
                      allowed ? 'success' : 'warning',
                    )
                    await refresh()
                  })
                }
                onRemove={removeSavedTracks}
                onRemoveDeviceAlbum={removeDeviceAlbum}
                onClose={closePage}
                returnFocusRef={pageReturnFocus}
              >
                <ToastViewport store={toasts} />
              </PortableStoragePage>
            )
          }
          if (page === 'diagnostics') {
            return (
              <PortablePage
                key="diagnostics"
                title="再生の診断"
                onClose={closePage}
                returnFocusRef={pageReturnFocus}
              >
                <PortableDiagnostics
                  journal={diagnostics}
                  playback={playback}
                  notify={notify}
                  recovering={
                    mode === 'local' && outputRecovery === 'repairing'
                  }
                  onRecover={
                    mode === 'local' &&
                    (outputRecovery || localState.player?.playing)
                      ? playback.recoverOutput
                      : undefined
                  }
                />
                <ToastViewport store={toasts} />
              </PortablePage>
            )
          }
          if (page === 'import') {
            const inbox = localState.library?.albums.find(
              (album) => local.albumKey(album.id) === local.inboxAlbumKey,
            )
            return (
              <PortablePage
                key="import"
                title="音源を取り込む"
                onClose={() => {
                  if (!busy) closePage()
                }}
                returnFocusRef={pageReturnFocus}
              >
                <section className="portable-panel" aria-label="取り込む音源">
                  <p>MP3・M4A・WAV · 1曲128 MiBまで</p>
                  <PortableAudioImport
                    inboxTitle={inbox?.title}
                    disabled={busy || !initialized || !!download}
                    run={saveLibrary}
                    onComplete={(notice) => notify(notice, 'success')}
                  />
                </section>
                <ToastViewport store={toasts} />
              </PortablePage>
            )
          }
          return (
            menuOpen && (
              <PortableDrawer
                onClose={closeMenu}
                returnFocusRef={desktop ? managementButton : menuButton}
              >
                <section
                  className="portable-menu-section portable-menu-connection"
                  aria-label="接続と端末情報"
                >
                  <h3>接続・端末情報</h3>
                  {connectionInfo}
                  <div className="portable-menu-connection-actions">
                    <button
                      onClick={(event) =>
                        openPage('connection', event.currentTarget)
                      }
                    >
                      <Wifi size={17} />
                      PC接続・登録
                    </button>
                    {reconnectButton}
                  </div>
                </section>
                <section
                  className="portable-menu-section"
                  aria-labelledby="portable-menu-playback"
                >
                  <h3 id="portable-menu-playback">再生・表示</h3>
                  <div className="portable-menu-list">
                    <button
                      disabled={controls.settingsDisabled}
                      onClick={() => {
                        closeMenu()
                        controls.openSettings()
                      }}
                    >
                      <SlidersHorizontal size={18} />
                      再生設定
                      <ChevronRight className="portable-menu-arrow" size={17} />
                    </button>
                    <button
                      onClick={(event) =>
                        openPage('display', event.currentTarget)
                      }
                    >
                      <Settings2 size={18} />
                      表示設定
                      <ChevronRight className="portable-menu-arrow" size={17} />
                    </button>
                  </div>
                </section>
                <section
                  className="portable-menu-section"
                  aria-labelledby="portable-menu-library"
                >
                  <h3 id="portable-menu-library">音源管理</h3>
                  <div className="portable-menu-list">
                    <button
                      onClick={(event) =>
                        openPage('import', event.currentTarget)
                      }
                    >
                      <Download size={18} />
                      音源を取り込む
                      <ChevronRight className="portable-menu-arrow" size={17} />
                    </button>
                    <button
                      onClick={(event) =>
                        openPage('storage', event.currentTarget)
                      }
                    >
                      <HardDrive size={18} />
                      保存管理
                      <ChevronRight className="portable-menu-arrow" size={17} />
                    </button>
                  </div>
                </section>
                <section
                  className="portable-menu-section"
                  aria-labelledby="portable-menu-app"
                >
                  <h3 id="portable-menu-app">アプリ管理</h3>
                  <div className="portable-menu-list">
                    <button
                      onClick={(event) =>
                        openPage('diagnostics', event.currentTarget)
                      }
                    >
                      <Activity size={18} />
                      再生の診断
                      <ChevronRight className="portable-menu-arrow" size={17} />
                    </button>
                    <button onClick={() => window.location.reload()}>
                      <RotateCw size={18} />
                      ページを再読み込み
                    </button>
                  </div>
                </section>
                <footer className="portable-menu-footer">
                  <p role="status">
                    {offlineReady
                      ? 'オフライン利用可能（アプリ本体）'
                      : offlineError
                        ? 'オフライン利用の準備ができていません'
                        : 'アプリ本体をオフライン保存中'}
                  </p>
                  {offlineError && (
                    <p className="remote-error">{offlineError}</p>
                  )}
                  <small>Dance Music Portable · v{version}</small>
                </footer>
                <ToastViewport store={toasts} />
              </PortableDrawer>
            )
          )
        }}
        onDownload={downloadTrack}
        onDownloadAlbum={downloadAlbum}
        albumActions={albumActions}
        trackActions={trackActions}
        onRemoveSavedAlbum={removeSavedAlbum}
        downloadDisabled={busy || !state.connected || !!download}
        onRemoveSaved={(id) => removeSavedTracks(client.savedTracks(id))}
        removeSavedDisabled={busy || !!download}
        savedTrackIds={client.savedTrackIds}
        downloadableTrackIds={client.downloadableTrackIds}
        canPlayTrack={(id) => client.canPlay(id)}
        sharedLibrary
        libraryViewReady={initialized && !connecting}
      />
      {libraryEditor && (
        <PortableLibraryEditors
          editor={libraryEditor}
          client={client}
          busy={busy}
          showOtherTagSuggestions={showOtherTagSuggestions}
          run={saveLibrary}
          fetchCdCatalog={
            state.connected
              ? (reference) => remote.fetchCdCatalog(reference)
              : isDesktopPreview
                ? fetchPreviewCdCatalog
                : undefined
          }
          fetchCdCatalogCover={
            state.connected
              ? (reference, source) =>
                  remote.fetchCdCatalogCover(reference, source)
              : isDesktopPreview
                ? fetchPreviewCdCatalog
                : undefined
          }
          onClose={() => setLibraryEditor(null)}
          onComplete={(notice) => {
            setLibraryEditor(null)
            notify(notice, 'success')
          }}
        />
      )}
      {albumToSend && (
        <PortableLibraryDialog
          title={
            albumToSend.recovery
              ? '保存済みの曲をPCへ復旧'
              : 'アルバムをPCへ送る'
          }
          busy={false}
          onClose={() => setAlbumToSend(null)}
        >
          <p>
            <strong>{albumToSend.title}</strong> · {albumToSend.trackCount}曲
          </p>
          <p className="editor-description">
            {albumToSend.recovery
              ? 'PCで受け取りを確認すると、端末に保存済みの曲を元のIDで復旧します。'
              : 'PCで受け取りが完了すると、曲の追加・並べ替えやアルバム情報の編集はPCで行います。端末では同じアルバムとして表示され、保存済みの曲はオフラインでも再生できます。'}
          </p>
          <div className="editor-actions">
            <button type="button" onClick={() => setAlbumToSend(null)}>
              キャンセル
            </button>
            <button
              type="button"
              className="button primary"
              disabled={
                !!albumToSend.recovery && !selectedRecovery(albumToSend)
              }
              onClick={sendDeviceAlbum}
            >
              {albumToSend.recovery ? '復旧を依頼する' : 'PCへ送る'}
            </button>
          </div>
        </PortableLibraryDialog>
      )}
      {deleteConfirmation && (
        <PortableLibraryDialog
          title="端末から削除しますか？"
          busy={false}
          onClose={() => setDeleteConfirmation(null)}
        >
          <p className="editor-description">
            {deleteConfirmation.description}
            {deleteConfirmation.affectsCurrent() &&
              'この端末での再生・開始待ちは停止します。'}
          </p>
          <div className="editor-actions">
            <button type="button" onClick={() => setDeleteConfirmation(null)}>
              キャンセル
            </button>
            <button
              type="button"
              className="button primary"
              onClick={() => {
                setDeleteConfirmation(null)
                void action(deleteConfirmation.remove)
              }}
            >
              削除する
            </button>
          </div>
        </PortableLibraryDialog>
      )}
      {scannerOpen && page === 'connection' && (
        <PortableQRScanner
          onRead={readConnection}
          onClose={closeScanner}
          onPaste={pasteConnection}
          returnFocusRef={scannerButton}
          connectionInputRef={connectionInput}
          nameInputRef={nameInput}
        />
      )}
      {switchTo && (
        <div
          className="portable-modal"
          role="dialog"
          aria-modal="true"
          aria-label="再生先の切り替え"
        >
          <section>
            <h2>再生先を切り替えますか？</h2>
            <p>
              現在の再生を停止するか、継続するか選択してください。切り替え先では自動再生しません。
            </p>
            {switchPCUnavailable && (
              <p role="status">
                PCとの接続が切れました。再接続後に切り替えられます。
              </p>
            )}
            {mode === 'remote' &&
              (!state.connected || !state.session?.controlId) && (
                <p>
                  現在はPCを停止・操作権を解除できません。継続を選ぶ場合は、PC側の状態を確認してください。
                </p>
              )}
            <div>
              <button
                disabled={
                  busy ||
                  switchPCUnavailable ||
                  (mode === 'remote' &&
                    (!state.connected || !state.session?.controlId))
                }
                onClick={() => void finishSwitch(switchTo, true)}
              >
                停止して切り替え
              </button>
              <button
                disabled={busy || switchPCUnavailable}
                onClick={() => void finishSwitch(switchTo, false)}
              >
                再生を続けて切り替え
              </button>
              <button disabled={busy} onClick={() => setSwitchTo(null)}>
                キャンセル
              </button>
            </div>
          </section>
        </div>
      )}
    </>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
