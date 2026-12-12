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
