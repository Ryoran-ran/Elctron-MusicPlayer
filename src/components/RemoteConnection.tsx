import { useEffect, useRef, useState } from 'react'
import {
  Copy,
  Download,
  LoaderCircle,
  Share2,
  Tablet,
  Unplug,
  X,
} from 'lucide-react'
import type { RemoteCertificateInfo, RemoteStatus } from '../../shared/remote'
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
  const [certificate, setCertificate] = useState<RemoteCertificateInfo>({
    available: false,
  })
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null)
  const [certificateSaved, setCertificateSaved] = useState(false)
  const [portablePending, setPortablePending] = useState<boolean | null>(null)
  const [connectionKind, setConnectionKind] = useState<'remote' | 'portable'>(
    status.portableEnabled ? 'portable' : 'remote',
  )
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
    setCopiedUrl(null)
  }
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])
  useEffect(() => {
    let active = true
    // A development renderer can reload before its preload has restarted.
    if (typeof window.libraryApi.getRemoteCertificateInfo === 'function') {
      void window.libraryApi
        .getRemoteCertificateInfo()
        .then((info) => {
          if (active) setCertificate(info)
        })
        .catch(() => {})
    }
    return () => {
      active = false
    }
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
  const portable = connectionKind === 'portable' && !!status.portableEnabled
  const shownConnection = portable
    ? (status.portableConnections?.[selected] ??
      status.portableConnections?.[0])
    : connection
  const shownAddresses = portable
    ? (status.portableAddresses ?? [])
    : status.addresses
  function copyUrl(url: string) {
    setCopiedUrl(null)
    void perform(async () => {
      await window.libraryApi.copyRemoteUrl(url)
      setCopiedUrl(url)
    })
  }
  return (
    <dialog
      ref={dialog}
      className={`album-editor remote-connection${portable ? ' portable-connection' : ''}`}
      aria-labelledby="remote-title"
      onCancel={(event) => {
        event.preventDefault()
        if (!busy) onClose()
      }}
    >
      <div className="editor-heading">
        <h2 id="remote-title">
          <Tablet size={22} />
          端末接続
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
        {status.enabled && (
          <label className="portable-opt-in">
            <input
              type="checkbox"
              checked={portablePending ?? status.portableEnabled ?? false}
              disabled={busy}
              onChange={(event) => {
                const enabled = event.currentTarget.checked
                setPortablePending(enabled)
                void perform(async () => {
                  try {
                    await window.libraryApi.setPortableRemoteEnabled(enabled)
                    setConnectionKind(enabled ? 'portable' : 'remote')
                  } finally {
                    setPortablePending(null)
                  }
                })
              }}
            />
            <span>
              <strong>スマホでの再生・音源保存を許可</strong>
              <small>端末への音源保存・信頼できるLAN専用</small>
            </span>
          </label>
        )}
        {status.portableEnabled && (
          <div
            className="remote-connection-kind"
            role="group"
            aria-label="開く画面"
          >
            <button
              className="button secondary"
              aria-pressed={!portable}
              disabled={busy}
              onClick={() => {
                setConnectionKind('remote')
                setCopiedUrl(null)
              }}
            >
              従来のリモコン
            </button>
            <button
              className="button secondary"
              aria-pressed={portable}
              disabled={busy}
              onClick={() => {
                setConnectionKind('portable')
                setCopiedUrl(null)
              }}
            >
              PC・スマホで再生
            </button>
          </div>
        )}
        {status.enabled &&
          !!status.addresses.length &&
          (!portable || !shownConnection) && (
            <div className="remote-saved-address">
              <p>
                {portable
                  ? 'スマホで統合画面を開くと、上部の「PCで再生」「端末で再生」で再生先を切り替えられます。'
                  : '登録済みの端末は、このアドレスを開いて「操作する」を押してください。'}
              </p>
              {shownAddresses.map((item) => (
                <div className="remote-saved-address-row" key={item.url}>
                  <code>{item.url.split('#')[0]}</code>
                  <button
                    className="button secondary"
                    disabled={busy}
                    aria-label={`${item.label}の接続用URLをコピー`}
                    onClick={() => copyUrl(item.url)}
                  >
                    <Copy size={15} />
                    URLをコピー
                  </button>
                </div>
              ))}
            </div>
          )}
        {shownConnection ? (
          <>
            <p className="editor-description">
              {portable
                ? 'スマホでQRコードを読み取り、端末名を入力してPCに接続してください。音源保存はPC接続中のみ利用できます。統合画面のHTTPS公開が必要です。'
                : '同じWi-Fiにつなぎ、QRコードまたは初回登録用URLから端末を登録してください。'}
            </p>
            {status.connections.length > 1 && (
              <label className="remote-address-label">
                接続先
                <select
                  aria-label="接続先"
                  value={selected}
                  onChange={(event) => {
                    setSelected(Number(event.target.value))
                    setCopiedUrl(null)
                  }}
                >
                  {status.connections.map((item, index) => (
                    <option value={index} key={item.url}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <div className="remote-pairing">
              <img
                className="remote-qr"
                src={shownConnection.qrCode}
                alt={
                  portable ? 'PC・スマホ再生用QRコード' : '端末接続用QRコード'
                }
              />
              <div className="remote-copy-registration">
                <p
                  className="remote-url"
                  data-remote-url={connection?.url}
                  data-portable-url={portable ? shownConnection.url : undefined}
                >
                  {shownConnection.url.split('#')[0]}
                </p>
                <button
                  className="button secondary"
                  disabled={busy}
                  onClick={() => copyUrl(shownConnection.url)}
                >
                  <Copy size={16} />
                  初回登録用URLをコピー
                </button>
                <p>
                  {portable
                    ? 'ホーム画面版で使う場合は、先に統合画面をホーム画面に追加し、その中の「QRコードを読み取る」から登録してください。'
                    : '別のPCでは、このURLをブラウザーで開いて登録できます。'}
                </p>
              </div>
            </div>
          </>
        ) : (
          <div className="remote-connected">
            <p>初めて使う端末をQRコード・URLから登録できます。</p>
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
        {certificate.available && (
          <details className="remote-certificate">
            <summary>端末接続用の証明書</summary>
            <p>
              保存した.cerをUSBやメールなどでiPhone・iPad・Androidへ渡せます。インストール・信頼設定は端末側で行ってください。
            </p>
            <div className="remote-certificate-actions">
              <button
                className="button secondary"
                disabled={busy}
                onClick={() =>
                  void perform(async () => {
                    setCertificateSaved(false)
                    setCertificateSaved(
                      await window.libraryApi.saveRemoteCertificate(),
                    )
                  })
                }
              >
                <Download size={16} />
                証明書を保存…
              </button>
              {certificate.canNativeShare && (
                <button
                  className="button secondary"
                  disabled={busy}
                  onClick={() =>
                    void perform(() =>
                      window.libraryApi.shareRemoteCertificate(),
                    )
                  }
                >
                  <Share2 size={16} />
                  Macの共有メニュー…
                </button>
              )}
            </div>
            {certificateSaved && (
              <p role="status">
                証明書を保存しました。接続する端末へ転送してください。
              </p>
            )}
            <p className="remote-certificate-identity">
              {certificate.name}
              <br />
              SHA-256: <code>{certificate.fingerprint}</code>
            </p>
          </details>
        )}
        <p className="remote-copy-status" role="status">
          {copiedUrl &&
          [
            ...status.connections,
            ...status.addresses,
            ...(status.portableConnections ?? []),
            ...(status.portableAddresses ?? []),
          ].some((item) => item.url === copiedUrl)
            ? 'URLをコピーしました。'
            : ''}
        </p>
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
              登録済みの端末はありません。「接続」からQRコード・URLを表示して登録できます。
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
