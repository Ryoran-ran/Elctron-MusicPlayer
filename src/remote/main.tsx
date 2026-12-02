import { createRoot } from 'react-dom/client'
import { useEffect, useRef, useState } from 'react'
import {
  Disc3,
  Play,
  Pause,
  Square,
  SkipBack,
  SkipForward,
  Minus,
  Plus,
  ArrowLeft,
  Wifi,
  WifiOff,
} from 'lucide-react'
import type {
  RemoteLibrary,
  RemotePlayback,
  RemoteCommand,
  RemoteSession,
} from '../../shared/remote'
import type { PlaybackMode } from '../../shared/playback'
import './remote.css'

class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}
async function api<T>(
  url: string,
  data?: unknown,
  controlId?: string | null,
): Promise<T> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 12000)
  try {
    const response = await fetch(url, {
      method: data === undefined ? 'GET' : 'POST',
      headers: {
        ...(data === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(controlId ? { 'X-Remote-Control': controlId } : {}),
      },
      body: data === undefined ? undefined : JSON.stringify(data),
      cache: 'no-store',
      signal: controller.signal,
    })
    const result = await response.json()
    if (!response.ok)
      throw new ApiError(
        response.status,
        result.error || '操作を完了できませんでした。',
      )
    return result as T
  } finally {
    clearTimeout(timer)
  }
}
function time(seconds: number | null) {
  if (seconds === null) return '—'
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`
}

function RemoteApp() {
  const [phase, setPhase] = useState<
    'loading' | 'register' | 'connected' | 'offline' | 'revoked' | 'failed'
  >('loading')
  const [library, setLibrary] = useState<RemoteLibrary | null>(null)
  const [player, setPlayer] = useState<RemotePlayback | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [session, setSession] = useState<RemoteSession | null>(null)
  const [takeover, setTakeover] = useState<RemoteSession['controller']>(null)
  const [deviceName, setDeviceName] = useState('')
  const pendingRef = useRef(false)
  const [retry, setRetry] = useState(0)
  const [tab, setTab] = useState<'albums' | 'playlists' | 'queue'>('albums')
  const [albumId, setAlbumId] = useState<number | null>(null)
  const [playlistId, setPlaylistId] = useState<number | null>(null)
  const [query, setQuery] = useState('')
  const [groupId, setGroupId] = useState(0)
  const invite = useRef(new URLSearchParams(location.hash.slice(1)).get('pair'))

  useEffect(() => {
    const readInvitation = () => {
      const token = new URLSearchParams(location.hash.slice(1)).get('pair')
      if (token) {
        invite.current = token
        setRetry((value) => value + 1)
      }
    }
    window.addEventListener('hashchange', readInvitation)
    return () => window.removeEventListener('hashchange', readInvitation)
  }, [])

  useEffect(() => {
    let active = true
    let stream: EventSource | null = null
    const offline = () => {
      if (active) {
        stream?.close()
        setPhase('offline')
      }
    }
    const online = () => {
      if (active) setRetry((value) => value + 1)
    }
    window.addEventListener('offline', offline)
    window.addEventListener('online', online)
    setPhase('loading')
    setTakeover(null)
    setError(null)
    function revoked(message: string) {
      if (!active) return
      stream?.close()
      setPhase('revoked')
      setError(message)
    }
    async function connect() {
      try {
        let identity: RemoteSession
        try {
          identity = await api<RemoteSession>('/api/session')
        } catch (failure) {
          if (
            failure instanceof ApiError &&
            failure.status === 401 &&
            invite.current
          ) {
            if (active) setPhase('register')
            return
          }
          throw failure
        }
        const [data, state] = await Promise.all([
          api<RemoteLibrary>('/api/library'),
          api<RemotePlayback>('/api/state'),
        ])
        if (!active) return
        setSession(identity)
        invite.current = null
        history.replaceState(null, '', location.pathname)
        setLibrary(data)
        setPlayer(state)
        stream = new EventSource('/api/events')
        stream.addEventListener('session', (event) => {
          if (active) setSession(JSON.parse((event as MessageEvent).data))
        })
        stream.addEventListener('state', (event) => {
          if (active) {
            setPlayer(JSON.parse((event as MessageEvent).data))
            setPhase('connected')
          }
        })
        stream.addEventListener('library', () => {
          void api<RemoteLibrary>('/api/library')
            .then((data) => {
              if (active) setLibrary(data)
            })
            .catch(() => {})
        })
        stream.addEventListener('revoked', () =>
          revoked(
            '端末の登録が解除されました。PCのQRコードから登録し直してください。',
          ),
        )
        stream.onopen = () => {
          if (active) {
            setPhase('connected')
            void api<RemoteLibrary>('/api/library')
              .then((data) => {
                if (active) setLibrary(data)
              })
              .catch(() => {})
          }
        }
        stream.onerror = () => {
          if (!active) return
          setPhase('offline')
          void api('/api/session').catch((error: unknown) => {
            if (error instanceof ApiError && error.status === 401)
              revoked(error.message)
          })
        }
      } catch (failure) {
        if (!active) return
        if (failure instanceof ApiError && failure.status === 401)
          revoked(failure.message)
        else {
          setPhase('failed')
          setError(
            failure instanceof Error ? failure.message : 'PCへ接続できません。',
          )
        }
      }
    }
    void connect()
    return () => {
      active = false
      stream?.close()
      window.removeEventListener('offline', offline)
      window.removeEventListener('online', online)
    }
  }, [retry])

  async function register() {
    if (pendingRef.current || !invite.current) return
    pendingRef.current = true
    setPending(true)
    setError(null)
    try {
      await api('/api/connect', { token: invite.current, name: deviceName })
      invite.current = null
      history.replaceState(null, '', location.pathname)
      setRetry((value) => value + 1)
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : '端末を登録できません。',
      )
    } finally {
      pendingRef.current = false
      setPending(false)
    }
  }
  async function ownership(action: 'claim' | 'release', takeOverFrom?: string) {
    if (pendingRef.current || phase !== 'connected') return
    pendingRef.current = true
    setPending(true)
    setError(null)
    try {
      setSession(
        await api<RemoteSession>(
          `/api/${action}`,
          takeOverFrom ? { takeOverFrom } : {},
          session?.controlId,
        ),
      )
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401)
        setPhase('revoked')
      setError(
        failure instanceof Error ? failure.message : '操作権を変更できません。',
      )
      void api<RemoteSession>('/api/session')
        .then(setSession)
        .catch(() => {})
    } finally {
      setTakeover(null)
      pendingRef.current = false
      setPending(false)
    }
  }
  async function command(command: RemoteCommand) {
    if (
      pendingRef.current ||
      phase !== 'connected' ||
      !player?.ready ||
      !session?.enabled ||
      !session.controlId
    )
      return
    pendingRef.current = true
    setPending(true)
    setError(null)
    try {
      await api('/api/command', command, session.controlId)
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401)
        setPhase('revoked')
      if (failure instanceof ApiError && failure.status === 409)
        void api<RemoteSession>('/api/session')
          .then(setSession)
          .catch(() => {})
      setError(
        failure instanceof Error ? failure.message : '操作を送信できません。',
      )
    } finally {
      pendingRef.current = false
      setPending(false)
    }
  }
  // The command guard prevents duplicate sends without dimming every control
  // for each round trip. Connection, PC readiness and ownership determine access.
  const disabled =
    phase !== 'connected' ||
    !player?.ready ||
    !session?.enabled ||
    !session.controlId
  const allTracks =
    library?.albums.flatMap((album) =>
      album.tracks.map((track) => ({ album, track })),
    ) ?? []
  const current = allTracks.find(({ track }) => track.id === player?.trackId)
  const reservation = allTracks.find(
    ({ track }) => track.id === player?.reservation?.trackId,
  )
  const album = library?.albums.find((item) => item.id === albumId)
  const playlist = library?.playlists.find((item) => item.id === playlistId)
  const normalized = query.normalize('NFKC').toLowerCase().trim()
  const matches = (value: string) =>
    value.normalize('NFKC').toLowerCase().includes(normalized)
  function trackRow(
    item: (typeof allTracks)[number],
    entryId?: string,
    fromPlaylist = false,
  ) {
    const play: RemoteCommand =
      fromPlaylist && playlist && entryId
        ? { type: 'playPlaylist', playlistId: playlist.id, entryId }
        : entryId
          ? { type: 'playQueue', entryId }
          : { type: 'playTrack', trackId: item.track.id }
    return (
      <div
        className={`remote-track ${player?.trackId === item.track.id ? 'active' : ''}`}
        aria-disabled={pending || undefined}
        key={entryId ?? item.track.id}
      >
        <button
          className="remote-track-title"
          disabled={disabled || item.track.missing}
          onClick={() =>
            void command(
              entryId ? play : { type: 'selectTrack', trackId: item.track.id },
            )
          }
        >
          <strong>{item.track.title}</strong>
          <small>
            {item.album.title}
            {item.track.missing ? ' · 音源が見つかりません' : ''}
          </small>
        </button>
        <span className="remote-duration">{time(item.track.duration)}</span>
        <button
          className="remote-icon"
          aria-label={`${item.track.title}を再生`}
          disabled={disabled || item.track.missing}
          onClick={() => void command(play)}
        >
          <Play size={21} />
        </button>
        <select
          className="remote-reserve"
          aria-label={`${item.track.title}の再生予約`}
          value=""
          disabled={disabled || !player?.trackId || item.track.missing}
          onChange={(event) => {
            if (event.target.value)
              void command({
                type: 'reserve',
                trackId: item.track.id,
                kind: event.target.value as 'next' | 'final',
              })
          }}
        >
          <option value="">予約</option>
          <option value="next">次に再生</option>
          <option value="final">最後の曲</option>
        </select>
      </div>
    )
  }
  return (
    <div className="remote-shell" aria-busy={pending}>
      <header className="remote-header">
        <h1>
          <Disc3 size={25} />
          Dance Music <span>リモコン</span>
        </h1>
        <span
          className={`remote-network ${phase === 'connected' ? 'online' : ''}`}
        >
          {phase === 'connected' ? <Wifi size={17} /> : <WifiOff size={17} />}
          {phase === 'connected'
            ? '接続中'
            : phase === 'offline'
              ? '再接続中'
              : phase === 'revoked'
                ? '接続解除'
                : '接続待ち'}
        </span>
      </header>
      {error && (
        <p className="remote-error" role="alert">
          {error}
        </p>
      )}
      {phase === 'register' ? (
        <form
          className="remote-registration"
          onSubmit={(event) => {
            event.preventDefault()
            void register()
          }}
        >
          <h2>この端末を登録</h2>
          <label>
            端末の名前
            <input
              value={deviceName}
              onChange={(event) => setDeviceName(event.target.value)}
              maxLength={40}
              required
              autoComplete="off"
              placeholder="先生のスマホ"
            />
          </label>
          <p>次回からこのブラウザーで接続できます。</p>
          <button
            className="remote-primary"
            disabled={pending || !deviceName.trim()}
            type="submit"
          >
            登録する
          </button>
        </form>
      ) : phase === 'revoked' ? (
        <section className="remote-message">
          <h2>端末の登録が必要です</h2>
          <p>PCで新しいQRコードを表示し、読み取ってください。</p>
        </section>
      ) : phase === 'loading' || phase === 'failed' ? (
        <section className="remote-message">
          <h2>
            {phase === 'loading'
              ? 'PCに接続しています'
              : '接続できませんでした'}
          </h2>
          <p>PCとタブレットを同じWi-Fiにつないでください。</p>
          {phase === 'failed' && (
            <button
              className="remote-primary"
              onClick={() => setRetry((value) => value + 1)}
            >
              接続する
            </button>
          )}
        </section>
      ) : (
        <>
          {phase === 'offline' && (
            <p className="remote-offline" role="status">
              PCとの通信を再接続しています。再接続するまで操作はできません。
            </p>
          )}
          {session && (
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
                  onClick={() => void ownership('release')}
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
                  onClick={() => {
                    if (session.controller) setTakeover(session.controller)
                    else void ownership('claim')
                  }}
                >
                  {session.controller ? '操作を引き継ぐ' : '操作する'}
                </button>
              )}
            </section>
          )}
          <section className="remote-now" aria-label="再生中の曲">
            <span>
              {player?.waiting !== null
                ? `開始まであと ${player?.waiting ?? 0} 秒`
                : player?.fading
                  ? 'フェードアウト中'
                  : player?.playing
                    ? '再生中'
                    : '停止・一時停止中'}
            </span>
            <h2>{current?.track.title ?? '曲を選択してください'}</h2>
            <p>{current?.album.title ?? '音楽はPCから再生します'}</p>
            {reservation && (
              <div
                className="remote-reservation"
                aria-disabled={pending || undefined}
              >
                <span>
                  {player?.reservation?.kind === 'final'
                    ? '最後の曲'
                    : '次に再生'}
                  ：{reservation.track.title}
                </span>
                <button
                  disabled={disabled}
                  onClick={() => void command({ type: 'cancelReservation' })}
                >
                  予約を解除
                </button>
              </div>
            )}
          </section>
          <nav className="remote-tabs" aria-label="音楽一覧">
            {(['albums', 'playlists', 'queue'] as const).map((item) => (
              <button
                key={item}
                aria-pressed={tab === item}
                onClick={() => {
                  setTab(item)
                  setAlbumId(null)
                  setPlaylistId(null)
                  setQuery('')
                }}
              >
                {item === 'albums'
                  ? 'アルバム'
                  : item === 'playlists'
                    ? 'プレイリスト'
                    : 'キュー'}
              </button>
            ))}
          </nav>
          <div className="remote-search">
            <input
              type="search"
              aria-label="曲・アルバムを検索"
              placeholder="曲名・アルバム名で検索"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            {tab === 'albums' && !album && !!library?.groups.length && (
              <select
                aria-label="グループで絞り込み"
                value={groupId}
                onChange={(event) => setGroupId(Number(event.target.value))}
              >
                <option value={0}>すべてのグループ</option>
                {library.groups.map((group) => (
                  <option key={group.id} value={group.id}>
                    {group.name}
                  </option>
                ))}
              </select>
            )}
          </div>
          {tab === 'albums' &&
            (album ? (
              <>
                <button
                  className="remote-back"
                  onClick={() => setAlbumId(null)}
                >
                  <ArrowLeft size={18} />
                  アルバム一覧
                </button>
                <h2 className="remote-section-title">{album.title}</h2>
                {album.tracks
                  .filter(
                    (track) => matches(track.title) || matches(album.title),
                  )
                  .map((track) => trackRow({ album, track }))}
              </>
            ) : (
              <div className="remote-albums">
                {library?.albums
                  .filter(
                    (album) =>
                      (!groupId ||
                        library.groups
                          .find((group) => group.id === groupId)
                          ?.albumIds.includes(album.id)) &&
                      (matches(album.title) ||
                        album.tracks.some((track) => matches(track.title))),
                  )
                  .map((album) => (
                    <button key={album.id} onClick={() => setAlbumId(album.id)}>
                      <Disc3 size={34} />
                      <strong>{album.title}</strong>
                      <small>{album.tracks.length}曲</small>
                    </button>
                  ))}
              </div>
            ))}
          {tab === 'playlists' &&
            (playlist ? (
              <>
                <button
                  className="remote-back"
                  onClick={() => setPlaylistId(null)}
                >
                  <ArrowLeft size={18} />
                  プレイリスト一覧
                </button>
                <h2 className="remote-section-title">{playlist.name}</h2>
                {playlist.entries.map((entry) => {
                  const item = allTracks.find(
                    ({ track }) => track.id === entry.trackId,
                  )
                  return item &&
                    (matches(item.track.title) || matches(item.album.title))
                    ? trackRow(item, entry.id, true)
                    : null
                })}
              </>
            ) : (
              <div className="remote-albums">
                {library?.playlists
                  .filter((item) => matches(item.name))
                  .map((item) => (
                    <button
                      key={item.id}
                      onClick={() => setPlaylistId(item.id)}
                    >
                      <Disc3 size={34} />
                      <strong>{item.name}</strong>
                      <small>{item.entries.length}曲</small>
                    </button>
                  ))}
              </div>
            ))}
          {tab === 'queue' && (
            <>
              {!library?.queue.length && (
                <p className="remote-message">キューに曲がありません。</p>
              )}
              {library?.queue.map((entry) => {
                const item = allTracks.find(
                  ({ track }) => track.id === entry.trackId,
                )
                return item &&
                  (matches(item.track.title) || matches(item.album.title))
                  ? trackRow(item, entry.id)
                  : null
              })}
            </>
          )}
          <footer
            className="remote-player"
            aria-label="再生操作"
            aria-disabled={pending || undefined}
          >
            <div className="remote-transport">
              <button
                className="remote-icon"
                aria-label="前の曲"
                disabled={disabled || !player?.canPrevious}
                onClick={() => void command({ type: 'step', direction: -1 })}
              >
                <SkipBack size={24} />
              </button>
              <button
                className="remote-primary remote-play"
                aria-label={
                  player?.waiting !== null
                    ? '開始待ちを中止'
                    : player?.playing
                      ? '一時停止'
                      : '再生'
                }
                disabled={disabled || !player?.trackId}
                onClick={() => void command({ type: 'toggle' })}
              >
                {player?.playing ? <Pause size={27} /> : <Play size={27} />}
              </button>
              <button
                className="remote-icon"
                aria-label="停止"
                disabled={disabled || !player?.trackId}
                onClick={() => void command({ type: 'stop' })}
              >
                <Square size={24} />
              </button>
              <button
                className="remote-icon"
                aria-label="次の曲"
                disabled={disabled || !player?.canNext}
                onClick={() => void command({ type: 'step', direction: 1 })}
              >
                <SkipForward size={24} />
              </button>
              <select
                aria-label="再生モード"
                value={player?.mode ?? 'single'}
                disabled={disabled}
                onChange={(event) =>
                  void command({
                    type: 'mode',
                    value: event.target.value as PlaybackMode,
                  })
                }
              >
                <option value="single">1曲で停止</option>
                <option value="continuous">連続再生</option>
                <option value="repeat-track">1曲ループ</option>
                <option value="repeat-album">アルバム・キューループ</option>
              </select>
              {player?.waiting !== null && (
                <button
                  disabled={disabled}
                  onClick={() => void command({ type: 'startNow' })}
                >
                  今すぐ再生
                </button>
              )}
            </div>
            <div className="remote-seek">
              <span>{time(player?.position ?? 0)}</span>
              <CommitRange
                label="再生位置"
                value={player?.position ?? 0}
                max={player?.duration || 1}
                step={0.1}
                disabled={
                  disabled || !player?.trackId || player.waiting !== null
                }
                onCommit={(seconds) => command({ type: 'seek', seconds })}
              />
              <span>{time(player?.duration ?? 0)}</span>
            </div>
            <div className="remote-adjustments">
              <div className="remote-speed">
                <span>再生速度</span>
                <button
                  className="remote-icon"
                  aria-label="速度を5%下げる"
                  disabled={disabled || (player?.speed ?? 100) <= 50}
                  onClick={() =>
                    void command({
                      type: 'adjustSpeed',
                      direction: -1,
                    })
                  }
                >
                  <Minus size={21} />
                </button>
                <strong>{player?.speed ?? 100}%</strong>
                <button
                  className="remote-icon"
                  aria-label="速度を5%上げる"
                  disabled={disabled || (player?.speed ?? 100) >= 150}
                  onClick={() =>
                    void command({
                      type: 'adjustSpeed',
                      direction: 1,
                    })
                  }
                >
                  <Plus size={21} />
                </button>
              </div>
              <label className="remote-volume">
                音量
                <CommitRange
                  label="音量"
                  value={player?.muted ? 0 : (player?.volume ?? 0)}
                  max={1}
                  step={0.01}
                  disabled={disabled}
                  onCommit={(value) => command({ type: 'volume', value })}
                />
                <span>
                  {Math.round(
                    (player?.muted ? 0 : (player?.volume ?? 0)) * 100,
                  )}
                  %
                </span>
                {player?.muted && (
                  <button
                    disabled={disabled}
                    onClick={() =>
                      void command({ type: 'muted', value: false })
                    }
                  >
                    ミュート解除
                  </button>
                )}
              </label>
            </div>
          </footer>
        </>
      )}
      {takeover && phase === 'connected' && (
        <TakeoverConfirmation
          owner={takeover.name}
          busy={pending}
          onCancel={() => setTakeover(null)}
          onConfirm={() => void ownership('claim', takeover.id)}
        />
      )}
    </div>
  )
}

function TakeoverConfirmation({
  owner,
  busy,
  onCancel,
  onConfirm,
}: {
  owner: string
  busy: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])
  return (
    <dialog
      ref={dialog}
      className="remote-takeover"
      aria-labelledby="takeover-title"
      onCancel={(event) => {
        event.preventDefault()
        if (!busy) onCancel()
      }}
    >
      <h2 id="takeover-title">操作を引き継ぎますか？</h2>
      <p>現在は「{owner}」が操作中です。この端末に切り替えます。</p>
      <p>音楽はそのまま流れ、元の端末は操作待ちに戻ります。</p>
      <div>
        <button disabled={busy} autoFocus onClick={onCancel}>
          キャンセル
        </button>
        <button className="remote-primary" disabled={busy} onClick={onConfirm}>
          引き継ぐ
        </button>
      </div>
    </dialog>
  )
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
  onCommit: (value: number) => Promise<void>
}) {
  const [draft, setDraft] = useState<number | null>(null)
  async function commit(value: number) {
    try {
      await onCommit(value)
    } finally {
      setDraft(null)
    }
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
      onPointerUp={(event) => void commit(Number(event.currentTarget.value))}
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
          void commit(Number(event.currentTarget.value))
      }}
    />
  )
}
createRoot(document.getElementById('root')!).render(<RemoteApp />)
