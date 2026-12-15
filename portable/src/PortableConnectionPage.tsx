import {
  useCallback,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import { ScanQrCode } from 'lucide-react'
import { PortablePage } from './PortablePage'
import { PortableQRPhoto } from './PortableQRPhoto'
import { PortableQRScanner } from './PortableQRScanner'
import type { SavedPair } from './storage/library'

export function PortableConnectionPage({
  onClose,
  returnFocusRef,
  status,
  reconnectButton,
  initialized,
  busy,
  transferring,
  connection,
  name,
  registrationURL,
  connectionError,
  registered,
  onReadConnection,
  onChangeConnection,
  onChangeName,
  onRegister,
  onClearURL,
  onReconnect,
  onForget,
  children,
}: {
  onClose: () => void
  returnFocusRef: RefObject<HTMLElement | null>
  status: ReactNode
  reconnectButton: ReactNode
  initialized: boolean
  busy: boolean
  transferring: boolean
  connection: string
  name: string
  registrationURL: string
  connectionError: string | null
  registered: readonly SavedPair[]
  onReadConnection: (value: string) => void
  onChangeConnection: (value: string) => void
  onChangeName: (value: string) => void
  onRegister: () => void
  onClearURL: () => void
  onReconnect: (pair: SavedPair) => void
  onForget: (pair: SavedPair) => void
  children: ReactNode
}) {
  const [scannerOpen, setScannerOpen] = useState(false)
  const [photoBusy, setPhotoBusy] = useState(false)
  const scannerButton = useRef<HTMLButtonElement>(null)
  const connectionInput = useRef<HTMLInputElement>(null)
  const nameInput = useRef<HTMLInputElement>(null)
  const fieldsDisabled = busy || !initialized
  const registrationDisabled = fieldsDisabled || transferring || photoBusy
  const closeScanner = () => setScannerOpen(false)
  const readConnection = useCallback(
    (value: string) => {
      onReadConnection(value)
      setScannerOpen(false)
      requestAnimationFrame(() => nameInput.current?.focus())
    },
    [onReadConnection],
  )

  return (
    <>
      <PortablePage
        title="PC接続・登録"
        onClose={onClose}
        returnFocusRef={returnFocusRef}
      >
        <section
          className="portable-panel portable-connection-status"
          aria-label="接続状態"
        >
          <h2>接続状態</h2>
          {status}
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
            disabled={registrationDisabled}
            onClick={() => setScannerOpen(true)}
          >
            <ScanQrCode size={20} />
            QRコードを読み取る
          </button>
          <PortableQRPhoto
            onRead={readConnection}
            onBusyChange={setPhotoBusy}
            disabled={busy || transferring}
          />
          <p className="portable-home-registration">
            ホーム画面版で使う場合は、先にホーム画面へ追加し、そのアイコンから開いて登録してください。
          </p>
          <form
            onSubmit={(event) => {
              event.preventDefault()
              onRegister()
            }}
          >
            <label>
              初回登録用URL・接続用URL
              <input
                ref={connectionInput}
                value={connection}
                onChange={(event) => onChangeConnection(event.target.value)}
                disabled={fieldsDisabled}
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
                onChange={(event) => onChangeName(event.target.value)}
                disabled={fieldsDisabled}
                maxLength={40}
                required
              />
            </label>
            {registrationURL && (
              <label>
                保存した初回登録用URL
                <input
                  value={registrationURL}
                  readOnly
                  spellCheck={false}
                  autoComplete="off"
                />
              </label>
            )}
            <p className="portable-connection-hint">
              初回登録用URLが使用済みの場合は、PCで新しいQRコードを表示してください。
            </p>
            <button disabled={registrationDisabled}>
              {busy ? '接続・登録中…' : 'PCへ接続・登録'}
            </button>
            {connectionError && (
              <p className="remote-error" role="alert">
                {connectionError}
              </p>
            )}
          </form>
          <button disabled={registrationDisabled} onClick={onClearURL}>
            保存した入力URLを消去
          </button>
        </section>
        {registered.length > 0 && (
          <section className="portable-panel" aria-label="登録済みPC">
            <h2>登録済みPC</h2>
            {registered.map((pair) => (
              <div className="portable-pair" key={pair.base}>
                <button
                  disabled={busy || transferring}
                  onClick={() => onReconnect(pair)}
                >
                  PCへ再接続（{pair.name}）
                </button>
                <small>{pair.base}</small>
                <button
                  disabled={busy || transferring}
                  aria-label={`${pair.name}の接続情報を消去`}
                  onClick={() => onForget(pair)}
                >
                  接続情報を消去
                </button>
              </div>
            ))}
          </section>
        )}
        {children}
      </PortablePage>
      {scannerOpen && (
        <PortableQRScanner
          onRead={readConnection}
          onClose={closeScanner}
          onPaste={closeScanner}
          returnFocusRef={scannerButton}
          connectionInputRef={connectionInput}
          nameInputRef={nameInput}
        />
      )}
    </>
  )
}
