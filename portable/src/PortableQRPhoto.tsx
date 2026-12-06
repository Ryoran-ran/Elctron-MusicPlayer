import { useEffect, useRef, useState } from 'react'
import { ImagePlus } from 'lucide-react'
import { readQRPhoto } from './qr-photo'

export function PortableQRPhoto({
  onRead,
  onChoose,
  disabled = false,
  onBusyChange,
}: {
  onRead: (connection: string) => void
  onChoose?: () => void
  disabled?: boolean
  onBusyChange?: (busy: boolean) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const pending = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(
    () => () => {
      pending.current?.abort()
      pending.current = null
      onBusyChange?.(false)
    },
    [onBusyChange],
  )
  async function read(file: File) {
    pending.current?.abort()
    const controller = new AbortController()
    pending.current = controller
    setError(null)
    setBusy(true)
    onBusyChange?.(true)
    try {
      const connection = await readQRPhoto(file, controller.signal)
      if (!controller.signal.aborted) onRead(connection)
    } catch (failure) {
      if (!controller.signal.aborted)
        setError(
          failure instanceof Error
            ? failure.message
            : '画像を読み取れませんでした。別の画像を選択してください。',
        )
    } finally {
      if (pending.current === controller) {
        pending.current = null
        setBusy(false)
        onBusyChange?.(false)
      }
    }
  }
  return (
    <div className="portable-photo-qr">
      <button
        type="button"
        disabled={disabled || busy}
        onClick={() => {
          onChoose?.()
          input.current?.click()
        }}
      >
        <ImagePlus size={19} />
        写真から読み取る
      </button>
      <input
        ref={input}
        type="file"
        accept="image/*"
        aria-label="QRコードの画像"
        hidden
        disabled={disabled || busy}
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) void read(file)
        }}
      />
      {busy && (
        <div className="portable-photo-progress">
          <span role="status">写真を読み取り中…</span>
          <button
            type="button"
            onClick={() => {
              pending.current?.abort()
              pending.current = null
              setBusy(false)
              onBusyChange?.(false)
            }}
          >
            読み取りを中止
          </button>
        </div>
      )}
      {error && (
        <p className="remote-error" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
