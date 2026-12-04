import { useEffect, useRef } from 'react'

export function RemoteQueueConfirmation({
  title,
  description,
  busy,
  onCancel,
  onConfirm,
}: {
  title: string
  description: string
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
      aria-labelledby="queue-confirm-title"
      onCancel={(event) => {
        event.preventDefault()
        if (!busy) onCancel()
      }}
    >
      <h2 id="queue-confirm-title">{title}</h2>
      <p>{description}</p>
      <p>音源ファイルやプレイリストの曲は削除されません。</p>
      <div>
        <button disabled={busy} autoFocus onClick={onCancel}>
          キャンセル
        </button>
        <button className="remote-primary" disabled={busy} onClick={onConfirm}>
          {busy ? '保存中…' : '実行する'}
        </button>
      </div>
    </dialog>
  )
}
