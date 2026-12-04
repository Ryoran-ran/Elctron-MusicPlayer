import {
  PC_ACTOR,
  type HistoryActor,
  type HistoryInput,
} from '../../../shared/history'
let actor: HistoryActor = PC_ACTOR
export const historyActor = () => ({ ...actor })
export function withHistoryActor<T>(
  source: HistoryActor,
  operation: () => T,
): T {
  const previous = actor
  actor = source
  try {
    return operation()
  } finally {
    actor = previous
  }
}
export function recordHistory(
  input: Omit<HistoryInput, 'actor'> & { actor?: HistoryActor },
) {
  // Logging never blocks playback or propagates storage failures into the player.
  void window.libraryApi
    ?.recordHistory?.({ ...input, actor: input.actor ?? historyActor() })
    .catch(() => {})
}
