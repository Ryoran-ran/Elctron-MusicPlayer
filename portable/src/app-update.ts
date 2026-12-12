export function watchAppUpdates(
  registration: ServiceWorkerRegistration,
  onAvailable: (available: boolean) => void,
) {
  const workers = navigator.serviceWorker
  const listeners = new AbortController()
  const { signal } = listeners
  let checking = false
  const report = () => {
    if (!signal.aborted)
      onAvailable(!!(workers.controller && registration.waiting))
  }
  const watchInstallation = () => {
    registration.installing?.addEventListener('statechange', report, { signal })
    report()
  }
  async function check() {
    report()
    if (
      signal.aborted ||
      checking ||
      !workers.controller ||
      registration.waiting ||
      registration.installing ||
      document.visibilityState !== 'visible' ||
      !navigator.onLine
    )
      return
    checking = true
    try {
      await registration.update()
    } catch {
      // A background check can fail while the device reconnects.
    } finally {
      checking = false
      if (!signal.aborted) watchInstallation()
    }
  }
  registration.addEventListener('updatefound', watchInstallation, { signal })
  workers.addEventListener('controllerchange', report, { signal })
  document.addEventListener('visibilitychange', check, { signal })
  window.addEventListener('pageshow', check, { signal })
  window.addEventListener('online', check, { signal })
  const timer = setInterval(check, 5 * 60_000)
  watchInstallation()
  void check()
  return () => {
    clearInterval(timer)
    listeners.abort()
  }
}

function waitForUpdateEvent(
  target: EventTarget,
  event: string,
  finished: () => boolean,
  start?: () => void,
) {
  const listeners = new AbortController()
  let timeout: ReturnType<typeof setTimeout>
  return new Promise<void>((resolve, reject) => {
    const check = () => {
      if (finished()) resolve()
    }
    timeout = setTimeout(
      () => reject(new Error('更新がタイムアウトしました。')),
      30_000,
    )
    target.addEventListener(event, check, { signal: listeners.signal })
    start?.()
    check()
  }).finally(() => {
    clearTimeout(timeout)
    listeners.abort()
  })
}

export async function findAppUpdate(registration: ServiceWorkerRegistration) {
  if (!registration.waiting && !registration.installing)
    await registration.update()
  const installing = registration.installing
  if (!registration.waiting && installing) {
    await waitForUpdateEvent(installing, 'statechange', () =>
      ['installed', 'activating', 'activated', 'redundant'].includes(
        installing.state,
      ),
    )
    if (installing.state === 'redundant')
      throw new Error('更新データを準備できませんでした。')
  }
  return registration.waiting
}

export async function activateAppUpdate(worker: ServiceWorker) {
  const serviceWorkers = navigator.serviceWorker
  await waitForUpdateEvent(
    serviceWorkers,
    'controllerchange',
    () => serviceWorkers.controller === worker,
    () => worker.postMessage('APPLY_UPDATE'),
  )
}
