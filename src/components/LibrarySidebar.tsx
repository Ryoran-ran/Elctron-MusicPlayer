import {
  ArrowUpRight,
  Download,
  Folder,
  Info,
  Library,
  ListMusic,
  Settings,
} from 'lucide-react'
import { version } from '../../package.json'
import type { LibrarySnapshot } from '../../shared/types'
import { AppIcon } from './AppIcon'

export function LibrarySidebar({
  library,
  active,
  collapsed,
  ready,
  busy,
  onShelf,
  onPlaylists,
  onGroups,
  onImport,
  onSettings,
  onUpdates,
}: {
  library: LibrarySnapshot | null
  active: 'albums' | 'playlists' | 'groups'
  collapsed: boolean
  ready: boolean
  busy: boolean
  onShelf: () => void
  onPlaylists: () => void
  onGroups: () => void
  onImport: () => void
  onSettings: () => void
  onUpdates: () => void
}) {
  const unavailable = busy || !ready || !library
  const sections = [
    { id: 'albums', label: 'CD棚', Icon: Library, onOpen: onShelf },
    {
      id: 'playlists',
      label: 'プレイリスト',
      Icon: ListMusic,
      onOpen: onPlaylists,
    },
    { id: 'groups', label: 'グループ', Icon: Folder, onOpen: onGroups },
  ] as const

  return (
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
      {sections.map(({ id, label, Icon, onOpen }) => (
        <button
          key={id}
          className={active === id ? 'nav-item active' : 'nav-item'}
          aria-label={collapsed ? label : undefined}
          title={collapsed ? label : undefined}
          aria-current={active === id ? 'page' : undefined}
          disabled={id !== 'albums' && unavailable}
          onClick={onOpen}
        >
          <Icon size={19} />
          <span>{label}</span>
          <span className="nav-count">{library?.[id]?.length ?? 0}</span>
        </button>
      ))}
      <div className="sidebar-library">
        <span className="status-dot" />
        <span>ローカルライブラリ</span>
      </div>
      <div className="sidebar-bottom">
        <button
          className="nav-item"
          aria-label="音源を追加"
          title={collapsed ? '音源を追加' : undefined}
          disabled={busy || !ready}
          onClick={onImport}
        >
          <Download size={19} />
          <span>音源を追加</span>
          <ArrowUpRight size={15} />
        </button>
        <button
          className="nav-item"
          aria-label="設定"
          title={collapsed ? '設定' : undefined}
          disabled={!ready}
          onClick={onSettings}
        >
          <Settings size={19} />
          <span>設定</span>
        </button>
        <button
          className="version"
          aria-label="アプリのバージョン・更新"
          title={collapsed ? 'アプリのバージョン・更新' : undefined}
          disabled={!ready}
          onClick={onUpdates}
        >
          {collapsed ? (
            <Info size={19} aria-hidden="true" />
          ) : (
            `Dance Music Library · v${version}`
          )}
        </button>
      </div>
    </aside>
  )
}
