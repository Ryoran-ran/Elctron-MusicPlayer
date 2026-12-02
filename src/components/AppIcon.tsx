import iconUrl from '../../resources/app-icon.svg?no-inline'

export function AppIcon({ size }: { size: number }) {
  return (
    <img src={iconUrl} width={size} height={size} alt="" draggable={false} />
  )
}
