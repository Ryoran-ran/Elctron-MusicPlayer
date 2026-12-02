import { useEffect, useRef, useState } from 'react'
import { LoaderCircle, Tablet, Unplug, X } from 'lucide-react'
import type { RemoteStatus } from '../../shared/remote'
import { errorMessage } from '../utils/errors'

export function RemoteConnection({
  status,
  initialTab = 'connect',
  onClose,
}: {
  status: RemoteStatus
  initialTab?: 'connect' | 'devices'
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [selected, setSelected] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [forgetting, setForgetting] = useState<string | null>(null)
  const [tab, setTab] = useState(initialTab)
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(
    null,
  )
  function selectTab(next: 'connect' | 'devices') {
    setTab(next)
    setEditing(null)
    setForgetting(null)
    setError(null)
  }
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])
  async function perform(action: () => Promise<unknown>) {
    setBusy(true)
    setError(null)
    try {
      await action()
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
      <div
        className="remote-management-tabs"
        role="tablist"
        aria-label="接続と端末管理"
        onKeyDown={(event) => {
          if (
            busy ||
            !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)
          )
            return
          event.preventDefault()
          const next =
            event.key === 'Home'
              ? 'connect'
              : event.key === 'End'
                ? 'devices'
                : tab === 'connect'
                  ? 'devices'
                  : 'connect'
          selectTab(next)
          document
            .getElementById(
              next === 'connect' ? 'remote-connect-tab' : 'remote-devices-tab',
            )
            ?.focus()
        }}
      >
        <button
          role="tab"
          id="remote-connect-tab"
          aria-controls="remote-connect-panel"
          aria-selected={tab === 'connect'}
          tabIndex={tab === 'connect' ? 0 : -1}
          disabled={busy}
          onClick={() => selectTab('connect')}
        >
          接続
        </button>
        <button
          role="tab"
          id="remote-devices-tab"
          aria-controls="remote-devices-panel"
          aria-selected={tab === 'devices'}
          tabIndex={tab === 'devices' ? 0 : -1}
          disabled={busy}
          onClick={() => selectTab('devices')}
        >
          登録端末（{status.devices.length}台）
        </button>
      </div>
      {status.controlled && (
        <div className="remote-owner-summary">
          <strong>
            {status.controllerName}
            {status.connected ? 'が操作中' : 'の再接続待ち'}
          </strong>
          <button
            className="button secondary"
            disabled={busy}
            onClick={() =>
              void perform(() => window.libraryApi.disconnectRemote())
            }
          >
            <Unplug size={17} />
            操作を解除してPCで操作
          </button>
        </div>
      )}
      <div
        id="remote-connect-panel"
        role="tabpanel"
        aria-labelledby="remote-connect-tab"
        hidden={tab !== 'connect'}
      >
        {status.enabled && !!status.addresses.length && (
          <div className="remote-saved-address">
            <p>
              登録済みの端末は、このアドレスを開いて「操作する」を押してください。
            </p>
            {status.addresses.map((item) => (
              <code key={item.url}>{item.url}</code>
            ))}
          </div>
        )}
        {connection ? (
          <>
            <p className="editor-description">
              同じWi-FiでQRコードを読み取り、端末の名前を登録してください。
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
          </>
        ) : (
          <div className="remote-connected">
            <p>初めて使う端末をQRコードから登録できます。</p>
            <button
              className="button primary"
              disabled={busy}
              onClick={() =>
                void perform(async () => {
                  await window.libraryApi.startRemote()
                  setSelected(0)
                })
              }
            >
              {busy ? (
                <LoaderCircle className="spin" size={17} />
              ) : (
                <Tablet size={17} />
              )}
              {status.enabled
                ? '端末を登録するQRコードを表示'
                : 'QRコードを表示'}
            </button>
          </div>
        )}
      </div>
      <div
        id="remote-devices-panel"
        role="tabpanel"
        aria-labelledby="remote-devices-tab"
        hidden={tab !== 'devices'}
      >
        <section className="remote-devices" aria-label="登録済みの端末">
          <h3>登録済みの端末（{status.devices.length}台）</h3>
          <p>
            名前変更は接続を保ったまま反映します。操作を解除しても登録は残ります。
          </p>
          {!status.devices.length && (
            <p>
              登録済みの端末はありません。「接続」からQRコードを表示して登録できます。
            </p>
          )}
          <div className="remote-devices-list">
            {status.devices.map((device) => (
              <div className="remote-device" key={device.id}>
                <div className="remote-device-identity">
                  <strong>{device.name}</strong>
                  <span>
                    {device.controlling
                      ? device.connected
                        ? '操作中'
                        : '再接続待ち'
                      : device.connected
                        ? '接続中'
                        : '未接続'}
                  </span>
                </div>
                {editing?.id === device.id ? (
                  <form
                    className="remote-device-rename"
                    aria-label={`${device.name}の名前変更`}
                    onSubmit={(event) => {
                      event.preventDefault()
                      if (!busy && editing.name.trim())
                        void perform(async () => {
                          await window.libraryApi.renameRemoteDevice(
                            device.id,
                            editing.name,
                          )
                          setEditing(null)
                        })
                    }}
                  >
                    <label>
                      端末名
                      <input
                        aria-label="新しい端末名"
                        value={editing.name}
                        maxLength={40}
                        required
                        disabled={busy}
                        autoFocus
                        onChange={(event) =>
                          setEditing({ ...editing, name: event.target.value })
                        }
                      />
                    </label>
                    <div>
                      <button
                        className="button secondary"
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setEditing(null)
                          setError(null)
                        }}
                      >
                        キャンセル
                      </button>
                      <button
                        className="button primary"
                        type="submit"
                        disabled={busy || !editing.name.trim()}
                      >
                        保存する
                      </button>
                    </div>
                  </form>
                ) : forgetting === device.id ? (
                  <>
                    <span>登録を解除しますか？</span>
                    <button
                      className="button secondary"
                      disabled={busy}
                      onClick={() => setForgetting(null)}
                    >
                      キャンセル
                    </button>
                    <button
                      className="button danger"
                      disabled={busy}
                      onClick={() =>
                        void perform(async () => {
                          await window.libraryApi.forgetRemoteDevice(device.id)
                          setForgetting(null)
                        })
                      }
                    >
                      登録を解除する
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      className="button secondary"
                      disabled={busy}
                      aria-label={`${device.name}の名前を変更`}
                      onClick={() => {
                        setEditing({ id: device.id, name: device.name })
                        setForgetting(null)
                        setError(null)
                      }}
                    >
                      名前を変更
                    </button>
                    <button
                      className="button secondary"
                      disabled={busy}
                      aria-label={`${device.name}の登録を解除`}
                      onClick={() => {
                        setForgetting(device.id)
                        setEditing(null)
                        setError(null)
                      }}
                    >
                      登録を解除
                    </button>
                  </>
                )}
              </div>
            ))}
          </div>
        </section>
      </div>
      <div className="editor-actions">
        {status.enabled && (
          <button
            className="button secondary"
            disabled={busy}
            onClick={() => void perform(() => window.libraryApi.stopRemote())}
          >
            端末接続をオフ
          </button>
        )}
        <button className="button primary" disabled={busy} onClick={onClose}>
          閉じる
        </button>
      </div>
    </dialog>
  )
}
