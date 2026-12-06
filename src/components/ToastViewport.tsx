import { useSyncExternalStore } from 'react'
import { CheckCircle2, Info, TriangleAlert, CircleAlert, X } from 'lucide-react'
import { ToastStore } from './toast-store'
import './toast.css'

export function ToastViewport({ store }: { store: ToastStore }) {
  const messages = useSyncExternalStore(store.subscribe, store.snapshot)
  return (
    <section className="toast-viewport" aria-label="通知">
      {messages.map((item) => {
        const Icon =
          item.kind === 'success'
            ? CheckCircle2
            : item.kind === 'warning'
              ? TriangleAlert
              : item.kind === 'error'
                ? CircleAlert
                : Info
        return (
          <div
            key={item.id}
            className={`toast toast-${item.kind}${item.closing ? ' toast-closing' : ''}`}
            data-toast-kind={item.kind}
          >
            <Icon size={20} aria-hidden="true" />
            <p role={item.kind === 'error' ? 'alert' : 'status'}>
              {item.message}
            </p>
            <button
              aria-label={`通知を閉じる：${item.message}`}
              onClick={() => store.dismiss(item.id)}
            >
              <X size={17} />
            </button>
          </div>
        )
      })}
    </section>
  )
}
