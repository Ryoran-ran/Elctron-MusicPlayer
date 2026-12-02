import { useEffect, useRef, useState } from 'react'
import { LoaderCircle, Tablet, Unplug, X } from 'lucide-react'
import type { RemoteStatus } from '../../shared/remote'
import { errorMessage } from '../utils/errors'

export function RemoteConnection({
  status,
  onClose,
}: {
  status: RemoteStatus
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [selected, setSelected] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])
  async function start() {
    setBusy(true)
    setError(null)
    try {
      await window.libraryApi.startRemote()
      setSelected(0)
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setBusy(false)
    }
  }
  async function disconnect() {
    setBusy(true)
    setError(null)
    try {
      await window.libraryApi.disconnectRemote()
      onClose()
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setBusy(false)
    }
  }
  const connection = status.connections[selected] ?? status.connections[0]
  return (
    <dialog
      ref={dialog}
      className="album-editor remote-connection"
      aria-labelledby="remote-title"
      onCancel={(event) => {
        event.preventDefault()
        if (!busy) onClose()
      }}
    >
      <div className="editor-heading">
        <h2 id="remote-title">
          <Tablet size={22} />
          タブレット接続
        </h2>
        <button
          className="icon-button"
          aria-label="接続画面を閉じる"
          disabled={busy}
          onClick={onClose}
        >
          <X size={20} />
        </button>
      </div>
      {error && (
        <div className="notice" role="alert">
          {error}
        </div>
      )}
      {status.controlled ? (
        <div className="remote-connected">
          <Tablet size={42} />
          <h3>
            {status.connected
              ? 'タブレットから操作中'
              : 'タブレットの再接続待ち'}
          </h3>
          <p>音楽はPCから再生しています。接続を解除するとPCで操作できます。</p>
          <button
            className="button primary"
            disabled={busy}
            onClick={() => void disconnect()}
          >
            <Unplug size={17} />
            接続を解除してPCで操作
          </button>
        </div>
      ) : connection ? (
        <>
          <p className="editor-description">
            タブレットを同じWi-Fiに接続し、カメラでQRコードを読み取ってください。
          </p>
          {status.connections.length > 1 && (
            <label className="remote-address-label">
              接続先
              <select
                aria-label="接続先"
                value={selected}
                onChange={(event) => setSelected(Number(event.target.value))}
              >
                {status.connections.map((item, index) => (
                  <option value={index} key={item.url}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <img
            className="remote-qr"
            src={connection.qrCode}
            alt="タブレット接続用QRコード"
          />
          <p className="remote-url" data-remote-url={connection.url}>
            {connection.url.split('#')[0]}
          </p>
          <div className="editor-actions">
            <button
              className="button secondary"
              disabled={busy}
              onClick={() => void disconnect()}
            >
              接続待ちを中止
            </button>
            <button className="button primary" onClick={onClose}>
              閉じる
            </button>
          </div>
        </>
      ) : (
        <div className="remote-connected">
          <p>
            QRコードから接続し、選曲・再生・速度変更をタブレットで操作できます。
          </p>
          <button
            className="button primary"
            disabled={busy}
            onClick={() => void start()}
          >
            {busy ? (
              <LoaderCircle className="spin" size={17} />
            ) : (
              <Tablet size={17} />
            )}
            QRコードを表示
          </button>
        </div>
      )}
    </dialog>
  )
}
