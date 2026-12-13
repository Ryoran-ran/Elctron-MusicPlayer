export type ToastKind = 'success' | 'info' | 'warning' | 'error'
export interface ToastMessage {
  id: number
  kind: ToastKind
  message: string
  closing: boolean
}
export const TOAST_DURATION: Record<ToastKind, number> = {
  success: 3000,
  info: 3000,
  warning: 5000,
  error: 8000,
}
export const TOAST_EXIT_DURATION = 180

// The store owns every timer, independent of where the viewport is displayed.
export class ToastStore {
  private messages: ToastMessage[] = []
  private nextId = 0
  private timers = new Map<number, ReturnType<typeof setTimeout>>()
  private recent = new Map<string, number>()
  private listeners = new Set<() => void>()
  private disposed = false

  constructor(private readonly maxVisible = 3) {}

  activate = () => {
    this.disposed = false
    return () => this.deactivate()
  }

  snapshot = () => this.messages
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  private publish(messages: ToastMessage[]) {
    this.messages = messages
    for (const listener of this.listeners) listener()
  }
  push = (kind: ToastKind, message: string) => {
    if (this.disposed) return
    const key = message
    const now = Date.now()
    for (const [entry, time] of this.recent)
      if (now - time >= 2000) this.recent.delete(entry)
    if (
      this.recent.has(key) ||
      this.messages.some((item) => !item.closing && item.message === message)
    )
      return
    this.recent.set(key, now)
    if (this.recent.size > 64)
      this.recent.delete(this.recent.keys().next().value!)
    const id = ++this.nextId
    const messages = [...this.messages, { id, kind, message, closing: false }]
    while (messages.length > this.maxVisible) this.clear(messages.shift()!.id)
    this.publish(messages)
    this.timers.set(
      id,
      setTimeout(() => this.dismiss(id), TOAST_DURATION[kind]),
    )
  }
  private clear(id: number) {
    clearTimeout(this.timers.get(id))
    this.timers.delete(id)
  }
  dismiss = (id: number) => {
    if (!this.messages.some((item) => item.id === id && !item.closing)) return
    this.clear(id)
    this.publish(
      this.messages.map((item) =>
        item.id === id ? { ...item, closing: true } : item,
      ),
    )
    this.timers.set(
      id,
      setTimeout(() => {
        this.clear(id)
        this.publish(this.messages.filter((item) => item.id !== id))
      }, TOAST_EXIT_DURATION),
    )
  }
  private deactivate() {
    this.disposed = true
    for (const id of this.timers.keys()) this.clear(id)
    this.recent.clear()
    if (this.messages.length) this.publish([])
  }

  dispose = () => {
    this.listeners.clear()
    this.deactivate()
  }
}
