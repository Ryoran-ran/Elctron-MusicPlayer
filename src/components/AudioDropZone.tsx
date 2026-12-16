import { useRef, useState, type ReactNode } from 'react'
import { Download } from 'lucide-react'

export function AudioDropZone({
  children,
  label,
  disabled,
  onFiles,
}: {
  children: ReactNode
  label: string
  disabled: boolean
  onFiles: (files: File[]) => void
}) {
  const depth = useRef(0)
  const [active, setActive] = useState(false)
  return (
    <section
      className={`audio-drop-zone${active && !disabled ? ' audio-drop-active' : ''}`}
      aria-label={label}
      onDragEnter={(event) => {
        if (!event.dataTransfer.types.includes('Files') || disabled) return
        event.preventDefault()
        depth.current++
        setActive(true)
      }}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes('Files')) return
        event.preventDefault()
        event.dataTransfer.dropEffect = disabled ? 'none' : 'copy'
      }}
      onDragLeave={() => {
        depth.current = Math.max(0, depth.current - 1)
        if (!depth.current) setActive(false)
      }}
      onDrop={(event) => {
        if (!event.dataTransfer.types.includes('Files')) return
        event.preventDefault()
        event.stopPropagation()
        depth.current = 0
        setActive(false)
        if (!disabled && event.dataTransfer.files.length)
          onFiles(Array.from(event.dataTransfer.files))
      }}
    >
      {active && !disabled && (
        <div className="audio-drop-overlay">
          <div className="audio-drop-message">
            <Download size={30} />
            <strong>{label}</strong>
            <span>MP3 / WAV / M4A・フォルダ・ZIP</span>
          </div>
        </div>
      )}
      {children}
    </section>
  )
}
