import { createRoot } from 'react-dom/client'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { version } from '../package.json'
import { RemoteApp } from '../../src/remote/RemoteApp'
import { RemoteProvider } from './providers/remote'
import { LocalPlayback } from './providers/local'
import { LocalClient } from './providers/local-client'
import { PortableClient } from './providers/portable-client'
import { readPortableLaunch } from '../../shared/portable'
import {
  deleteTrack,
  forgetPair,
  getSetting,
  importFile,
  listTracks,
  pairs,
  setSetting,
  type SavedPair,
  type SavedTrack,
} from './storage/library'
import './portable.css'

type Target = 'local' | 'remote'
const message = (error: unknown) =>
  error instanceof DOMException && error.name === 'QuotaExceededError'
    ? '保存容量が不足しています。既存の音源は変更していません。'
    : error instanceof Error
      ? error.message
      : '操作を完了できませんでした。'
function App() {
  const [launch] = useState(() => {
    try {
      return { connection: readPortableLaunch(location.hash), error: null }
    } catch (error) {
      return { connection: null, error: message(error) }
    }
  })
  const [remote] = useState(() => new RemoteProvider())
  const [playback] = useState(() => new LocalPlayback())
  const [local] = useState(() => new LocalClient(playback))
  const [client] = useState(() => new PortableClient(remote, local))
  useSyncExternalStore(client.subscribe, client.snapshot)
  const state = useSyncExternalStore(remote.subscribe, remote.snapshot)
  const localState = useSyncExternalStore(local.subscribe, local.snapshot)
  const [mode, setMode] = useState<Target>('local')
  const [switchTo, setSwitchTo] = useState<Target | null>(null)
  const [tracks, setTracks] = useState<SavedTrack[]>([])
  const [registered, setRegistered] = useState<SavedPair[]>([])
  const [connection, setConnection] = useState(launch.connection ?? '')
  const [name, setName] = useState('持ち出し端末')
  const [error, setError] = useState<string | null>(launch.error)
  const [notice, setNotice] = useState<string | null>(
    launch.connection
      ? 'PCの接続先を読み取りました。端末名を確認して「PCへ接続・登録」を押してください。'
      : null,
  )
  const [busy, setBusy] = useState(false)
  const [initialized, setInitialized] = useState(false)
  const [managing, setManaging] = useState(false)
  const [download, setDownload] = useState<string | null>(null)
  const transfer = useRef<AbortController | null>(null)
  const [offlineReady, setOfflineReady] = useState(false)
  const [waitingUpdate, setWaitingUpdate] = useState<ServiceWorker | null>(null)
  const applyingUpdate = useRef(false)
  const [storage, setStorage] = useState<{
    usage?: number
    quota?: number
    persistent?: boolean
  }>({})
  const gate = useRef(false)
  const playing =
    mode === 'local' ? localState.player?.playing : state.player?.playing
  async function refresh() {
    const [saved, registered] = await Promise.all([listTracks(), pairs()])
    setTracks(saved)
    setRegistered(registered)
    await local.reconnect()
    const estimate = await navigator.storage?.estimate?.()
    const persistent = await navigator.storage?.persisted?.()
    setStorage({ ...estimate, persistent })
  }
  async function action(fn: () => Promise<unknown>) {
    if (gate.current) return
    gate.current = true
    setBusy(true)
    setError(null)
    try {
      await fn()
    } catch (error) {
      setError(message(error))
    } finally {
      gate.current = false
      setBusy(false)
    }
  }
  useEffect(() => {
    // Clear the invitation from browser history; registration remains explicit.
    if (location.hash)
      history.replaceState(null, '', location.pathname + location.search)
    const receive = () => {
      try {
        const connection = readPortableLaunch(location.hash)
        if (connection) {
          setConnection(connection)
          setError(null)
          setNotice(
            'PCの接続先を読み取りました。端末名を確認して「PCへ接続・登録」を押してください。',
          )
        }
      } catch (error) {
        setError(message(error))
      } finally {
        history.replaceState(null, '', location.pathname + location.search)
      }
    }
    window.addEventListener('hashchange', receive)
    return () => window.removeEventListener('hashchange', receive)
  }, [])
  useEffect(() => {
    playback.audio.hidden = true
    document.body.append(playback.audio)
    let active = true
    void (async () => {
      await refresh()
      const previous = await getSetting<Target>('mode')
      const savedSpeed = await getSetting<number>('speed')
      if (!active) return
      if (
        typeof savedSpeed === 'number' &&
        savedSpeed >= 50 &&
        savedSpeed <= 150
      ) {
        playback.audio.defaultPlaybackRate = savedSpeed / 100
        playback.audio.playbackRate = savedSpeed / 100
      }
      if (previous === 'remote' || (!previous && launch.connection)) {
        client.setTarget('remote')
        setMode('remote')
      }
      const saved = await pairs()
      const base = await getSetting<string>('pc')
      const pair = saved.find((pair) => pair.base === base)
      if (active && pair && !launch.connection) void remote.connect(pair)
      if (active) setInitialized(true)
    })().catch((error) => {
      if (active) {
        setError(message(error))
        setInitialized(true)
      }
    })
    return () => {
      active = false
      client.dispose()
      local.dispose()
      playback.dispose()
      playback.audio.remove()
      remote.dispose()
      transfer.current?.abort()
    }
  }, [playback, local, remote, client, launch])
  useEffect(() => {
    if (!('serviceWorker' in navigator) || !window.isSecureContext) {
      setNotice(
        'オフライン起動にはHTTPSでの配信が必要です。localhostは開発確認専用です。',
      )
      return
    }
    let active = true
    setOfflineReady(!!navigator.serviceWorker.controller)
    const controller = () => {
      if (applyingUpdate.current) location.reload()
      else {
        setOfflineReady(!!navigator.serviceWorker.controller)
        setWaitingUpdate(null)
      }
    }
    navigator.serviceWorker.addEventListener('controllerchange', controller)
    void navigator.serviceWorker
      .register(`${import.meta.env.BASE_URL}sw.js`, {
        scope: import.meta.env.BASE_URL,
      })
      .then(async (registration) => {
        const check = () => {
          if (
            active &&
            navigator.serviceWorker.controller &&
            registration.waiting
          )
            setWaitingUpdate(registration.waiting)
        }
        check()
        registration.addEventListener('updatefound', () =>
          registration.installing?.addEventListener('statechange', check),
        )
        await navigator.serviceWorker.ready
        if (active) setOfflineReady(!!navigator.serviceWorker.controller)
      })
      .catch(() => {
        if (active && !navigator.serviceWorker.controller)
          setError(
            'アプリ本体をオフライン用に保存できませんでした。接続中にページを再読み込みしてください。',
          )
      })
    return () => {
      active = false
      navigator.serviceWorker.removeEventListener(
        'controllerchange',
        controller,
      )
    }
  }, [])
  useEffect(() => {
    if (!('mediaSession' in navigator) || mode !== 'local') return
    const handlers = {
      play: () => {
        if (playback.track)
          void playback.audio.play().catch((error) => setError(message(error)))
      },
      pause: () => playback.audio.pause(),
      stop: () => playback.stop(),
      seekbackward: () => {
        void local
          .command({ type: 'seekBy', direction: -1 })
          .catch((error) => setError(message(error)))
      },
      seekforward: () => {
        void local
          .command({ type: 'seekBy', direction: 1 })
          .catch((error) => setError(message(error)))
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
  }, [mode, playback, local])
  async function finishSwitch(next: Target, stop: boolean) {
    await action(async () => {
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
          setNotice(
            'PCと通信できないため操作権を解除できませんでした。必要ならPCから解除してください。',
          )
      }
      if (!stop)
        setNotice(
          `${mode === 'remote' ? 'PC' : '端末'}側の再生は継続する場合があります。切り替え先では自動再生しません。`,
        )
      client.setTarget(next)
      setMode(next)
      setSwitchTo(null)
      setManaging(false)
      await setSetting('mode', next)
      if (next === 'remote' && remote.pair && !state.connected)
        await remote.connect(remote.pair)
    })
  }
  function switchMode(next: Target) {
    if (next === mode || busy || !initialized) return
    if (playing || (mode === 'remote' && state.session?.controlId))
      setSwitchTo(next)
    else void finishSwitch(next, true)
  }
  function downloadTrack(id: number) {
    if (transfer.current) return
    let actual: number
    try {
      actual = client.remoteTrackId(id)
    } catch (error) {
      setError(message(error))
      return
    }
    const controller = new AbortController()
    transfer.current = controller
    setError(null)
    const timer = setTimeout(() => controller.abort(), 10 * 60 * 1000)
    void remote
      .download(actual, controller.signal, setDownload)
      .then(async (saved) => {
        if (saved) setNotice(`「${saved.title}」を端末に保存しました。`)
        await refresh()
      })
      .catch((error) => {
        if (!controller.signal.aborted) setError(message(error))
        else
          setNotice('ダウンロードを中止しました。完了前の音源は保存しません。')
      })
      .finally(() => {
        clearTimeout(timer)
        transfer.current = null
        setDownload(null)
      })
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
  const toolbar = (
    <div className="portable-toolbar">
      <nav aria-label="再生先">
        <button
          aria-pressed={mode === 'remote'}
          disabled={busy || !initialized}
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
      <div className="portable-toolbar-meta">
        <span role="status">
          {offlineReady
            ? 'オフライン利用可能（アプリ本体）'
            : 'アプリ本体をオフライン保存中'}{' '}
          · 再生先：{mode === 'local' ? 'この端末' : 'PC'} ·{' '}
          {state.connected ? 'PC接続中' : 'PC未接続'}
        </span>
        <small>v{version}</small>
        <button
          aria-expanded={managing}
          onClick={() => setManaging((value) => !value)}
        >
          保存管理
        </button>
      </div>
      {notice && <p className="portable-notice">{notice}</p>}
      {error && (
        <p className="remote-error" role="alert">
          {error}
        </p>
      )}
      {waitingUpdate && (
        <button
          disabled={busy}
          onClick={() => {
            if (
              !playback.audio.paused ||
              (mode === 'remote' && state.player?.playing)
            ) {
              setError('再生を停止してからアプリを更新してください。')
              return
            }
            applyingUpdate.current = true
            waitingUpdate.postMessage('APPLY_UPDATE')
          }}
        >
          アプリの更新を適用
        </button>
      )}
      <details
        className="portable-panel"
        open={!!connection || (!state.session && !registered.length)}
      >
        <summary>PC接続・登録</summary>
        <p>
          PCの「端末接続」で「スマホでの再生・音源保存を許可」をオンにし、「PC・スマホで再生」のQRコードを読み取ってください。接続用URLの貼り付けでも登録できます。
        </p>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            void action(async () => {
              await leaveOldPC()
              await remote.register(connection, name)
              setConnection('')
              await refresh()
              if (remote.pair) await setSetting('pc', remote.pair.base)
            })
          }}
        >
          <label>
            初回登録用URL・接続用URL
            <input
              value={connection}
              onChange={(event) => setConnection(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              required
            />
          </label>
          <label>
            端末名
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={40}
              required
            />
          </label>
          <button disabled={busy || !!download}>PCへ接続・登録</button>
        </form>
        {registered.map((pair) => (
          <div className="portable-pair" key={pair.base}>
            <button
              disabled={busy || !!download}
              onClick={() =>
                void action(async () => {
                  if (remote.pair?.base !== pair.base) await leaveOldPC()
                  await remote.connect(pair)
                  await setSetting('pc', pair.base)
                })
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
                  await refresh()
                })
              }
            >
              接続情報を消去
            </button>
          </div>
        ))}
      </details>
      {managing && (
        <section className="portable-panel" aria-label="保存管理">
          <h2>保存管理</h2>
          <label>
            音源を取り込む（1曲・128MiB以下）
            <input
              type="file"
              accept=".mp3,.m4a,.wav"
              disabled={busy || !initialized}
              onChange={(event) => {
                const file = event.target.files?.[0]
                event.target.value = ''
                if (file)
                  void action(async () => {
                    await importFile(file)
                    await refresh()
                    setNotice('音源を端末に保存しました。')
                  })
              }}
            />
          </label>
          <p>
            {tracks.length}曲を保存済み · 音源
            {(
              [
                ...new Map(
                  tracks.map((track) => [track.hash, track.bytes]),
                ).values(),
              ].reduce((sum, bytes) => sum + bytes, 0) /
              1024 /
              1024
            ).toFixed(1)}
            MiB
          </p>
          <p>
            推定使用量：
            {storage.usage === undefined
              ? '取得不可'
              : `${(storage.usage / 1024 / 1024).toFixed(1)}MiB`}{' '}
            ／推定上限：
            {storage.quota === undefined
              ? '取得不可'
              : `${(storage.quota / 1024 / 1024).toFixed(0)}MiB`}
          </p>
          <p>
            永続保存：
            {storage.persistent ? '許可済み' : '未許可・ブラウザーの管理対象'}
          </p>
          <button
            onClick={() =>
              void action(async () => {
                const allowed = await navigator.storage?.persist?.()
                setNotice(
                  allowed
                    ? '永続保存が許可されました。'
                    : '永続保存は許可されませんでした。原本はPCに残してください。',
                )
                await refresh()
              })
            }
          >
            永続保存をリクエスト
          </button>
          <ul>
            {tracks.map((track) => (
              <li key={track.key}>
                <span>
                  {track.title}
                  <small>{track.album}</small>
                </span>
                <button
                  aria-label={`${track.title}を端末から削除`}
                  disabled={busy}
                  onClick={() =>
                    void action(async () => {
                      if (
                        !confirm(
                          `「${track.title}」を端末から削除しますか？PCの音源は残ります。`,
                        )
                      )
                        return
                      if (playback.track?.key === track.key) {
                        playback.dispose()
                        playback.track = null
                      }
                      await deleteTrack(track.key)
                      await refresh()
                    })
                  }
                >
                  端末から削除
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {mode === 'local' && (
        <p className="portable-help">
          保存した音源をこの端末で再生します。PC接続中は未保存の曲もダウンロードできます。
        </p>
      )}
      {download && (
        <aside className="portable-download" role="status">
          <span>{download}</span>
          <button onClick={() => transfer.current?.abort()}>
            ダウンロードを中止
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
        onDownload={downloadTrack}
        downloadDisabled={!state.connected || !!download}
        savedTrackIds={client.savedTrackIds}
        downloadableTrackIds={client.downloadableTrackIds}
        canPlayTrack={(id) => client.canPlay(id)}
        sharedLibrary
      />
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
                  (mode === 'remote' &&
                    (!state.connected || !state.session?.controlId))
                }
                onClick={() => void finishSwitch(switchTo, true)}
              >
                停止して切り替え
              </button>
              <button
                disabled={busy}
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
