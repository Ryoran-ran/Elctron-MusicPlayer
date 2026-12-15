import {
  useEffect,
  useRef,
  type MouseEventHandler,
  type ReactNode,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import {
  Activity,
  ChevronRight,
  Download,
  HardDrive,
  RotateCw,
  Settings2,
  SlidersHorizontal,
  Wifi,
  X,
  type LucideIcon,
} from 'lucide-react'
import { version } from '../package.json'

export type ManagementPage =
  'connection' | 'import' | 'storage' | 'diagnostics' | 'display'

export function PortableDrawer({
  onClose,
  returnFocusRef,
  connectionInfo,
  reconnectButton,
  onOpenPage,
  onOpenSettings,
  settingsDisabled,
  offlineReady,
  offlineError,
  children,
}: {
  onClose: () => void
  returnFocusRef: RefObject<HTMLButtonElement | null>
  connectionInfo: ReactNode
  reconnectButton: ReactNode
  onOpenPage: (page: ManagementPage, trigger: HTMLButtonElement) => void
  onOpenSettings: () => void
  settingsDisabled: boolean
  offlineReady: boolean
  offlineError: string | null
  children: ReactNode
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = dialog.current!
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    element.showModal()
    heading.current?.focus({ preventScroll: true })
    return () => {
      element.close()
      document.body.style.overflow = overflow
      returnFocusRef.current?.focus({ preventScroll: true })
    }
  }, [returnFocusRef])
  const open =
    (page: ManagementPage): MouseEventHandler<HTMLButtonElement> =>
    (event) =>
      onOpenPage(page, event.currentTarget)
  const item = (
    label: string,
    Icon: LucideIcon,
    onClick: MouseEventHandler<HTMLButtonElement>,
    { disabled, arrow = true }: { disabled?: boolean; arrow?: boolean } = {},
  ) => (
    <button key={label} disabled={disabled} onClick={onClick}>
      <Icon size={18} />
      {label}
      {arrow && <ChevronRight className="portable-menu-arrow" size={17} />}
    </button>
  )
  const sections = [
    {
      id: 'playback',
      label: '再生・表示',
      items: [
        item('再生設定', SlidersHorizontal, onOpenSettings, {
          disabled: settingsDisabled,
        }),
        item('表示設定', Settings2, open('display')),
      ],
    },
    {
      id: 'library',
      label: '音源管理',
      items: [
        item('音源を取り込む', Download, open('import')),
        item('保存管理', HardDrive, open('storage')),
      ],
    },
    {
      id: 'app',
      label: 'アプリ管理',
      items: [
        item('再生の診断', Activity, open('diagnostics')),
        item('ページを再読み込み', RotateCw, () => window.location.reload(), {
          arrow: false,
        }),
      ],
    },
  ]
  return createPortal(
    <dialog
      ref={dialog}
      id="portable-menu"
      className="portable-drawer"
      aria-labelledby="portable-menu-title"
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return
        const rect = event.currentTarget.getBoundingClientRect()
        if (
          event.clientX < rect.left ||
          event.clientX > rect.right ||
          event.clientY < rect.top ||
          event.clientY > rect.bottom
        )
          onClose()
      }}
    >
      <div ref={heading} className="portable-drawer-heading" tabIndex={-1}>
        <h2 id="portable-menu-title">メニュー</h2>
        <button
          className="remote-icon"
          aria-label="メニューを閉じる"
          onClick={onClose}
        >
          <X size={21} />
        </button>
      </div>
      <section
        className="portable-menu-section portable-menu-connection"
        aria-label="接続と端末情報"
      >
        <h3>接続・端末情報</h3>
        {connectionInfo}
        <div className="portable-menu-connection-actions">
          <button onClick={open('connection')}>
            <Wifi size={17} />
            PC接続・登録
          </button>
          {reconnectButton}
        </div>
      </section>
      {sections.map(({ id, label, items }) => (
        <section
          key={id}
          className="portable-menu-section"
          aria-labelledby={`portable-menu-${id}`}
        >
          <h3 id={`portable-menu-${id}`}>{label}</h3>
          <div className="portable-menu-list">{items}</div>
        </section>
      ))}
      <footer className="portable-menu-footer">
        <p role="status">
          {offlineReady
            ? 'オフライン利用可能（アプリ本体）'
            : offlineError
              ? 'オフライン利用の準備ができていません'
              : 'アプリ本体をオフライン保存中'}
        </p>
        {offlineError && <p className="remote-error">{offlineError}</p>}
        <small>Dance Music Portable · v{version}</small>
      </footer>
      {children}
    </dialog>,
    document.body,
  )
}
