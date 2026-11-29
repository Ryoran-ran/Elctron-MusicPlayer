export interface CoverAdjustment {
  x: number
  y: number
  zoom: number
}

export const DEFAULT_COVER_ADJUSTMENT: CoverAdjustment = {
  x: 50,
  y: 50,
  zoom: 1,
}

export function moveCover(
  adjustment: CoverAdjustment,
  dx: number,
  dy: number,
  frameWidth: number,
  frameHeight: number,
  imageWidth: number,
  imageHeight: number,
): CoverAdjustment {
  if (
    frameWidth <= 0 ||
    frameHeight <= 0 ||
    imageWidth <= 0 ||
    imageHeight <= 0
  )
    return adjustment
  // Match object-fit: contain, including the empty space around non-square images.
  const scale = Math.min(frameWidth / imageWidth, frameHeight / imageHeight)
  const overflowX = imageWidth * scale * adjustment.zoom - frameWidth
  const overflowY = imageHeight * scale * adjustment.zoom - frameHeight
  return {
    ...adjustment,
    x:
      Math.abs(overflowX) > 0.001
        ? Math.max(0, Math.min(100, adjustment.x - (dx / overflowX) * 100))
        : adjustment.x,
    y:
      Math.abs(overflowY) > 0.001
        ? Math.max(0, Math.min(100, adjustment.y - (dy / overflowY) * 100))
        : adjustment.y,
  }
}
