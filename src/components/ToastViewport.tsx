import {
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  type RefObject,
} from 'react'
import { CheckCircle2, Info, TriangleAlert, CircleAlert, X } from 'lucide-react'
import { ToastStore } from './toast-store'
import './toast.css'

export function ToastViewport({
  store,
  bottomBarRef,
}: {
  store: ToastStore
  bottomBarRef?: RefObject<HTMLElement | null>
}) {
  const messages = useSyncExternalStore(store.subscribe, store.snapshot)
  const viewportRef = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const viewport = viewportRef.current
    const bottomBar = bottomBarRef?.current
    if (!viewport || !bottomBar) return
    const update = () =>
      viewport.style.setProperty(
        '--toast-footer-height',
        `${bottomBar.getBoundingClientRect().height}px`,
      )
    update()
    const observer = new ResizeObserver(update)
    observer.observe(bottomBar, { box: 'border-box' })
    return () => {
      observer.disconnect()
      viewport.style.removeProperty('--toast-footer-height')
    }
  }, [bottomBarRef])
  return (
    <section ref={viewportRef} className="toast-viewport" aria-label="通知">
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
