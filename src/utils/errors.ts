export function errorMessage(error: unknown): string {
  const message =
    error instanceof Error ? error.message : '操作に失敗しました。'
  return message.replace(/^Error invoking remote method '[^']+': Error: /, '')
}
