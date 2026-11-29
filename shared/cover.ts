export interface CoverAdjustment {
  x: number
  y: number
  zoom: number
  rotation: number
}

export const DEFAULT_COVER_ADJUSTMENT: CoverAdjustment = {
  x: 50,
  y: 50,
  zoom: 1,
  rotation: 0,
}

// Dimensions of the rotated, scaled image after object-fit: contain.
export function coverBounds(
  adjustment: CoverAdjustment,
  frameWidth: number,
  frameHeight: number,
  imageWidth: number,
  imageHeight: number,
): { width: number; height: number } {
  const scale =
    Math.min(frameWidth / imageWidth, frameHeight / imageHeight) *
    adjustment.zoom
  const radians = (adjustment.rotation * Math.PI) / 180
  const cos =
    Math.abs(Math.cos(radians)) < 1e-12 ? 0 : Math.abs(Math.cos(radians))
  const sin =
    Math.abs(Math.sin(radians)) < 1e-12 ? 0 : Math.abs(Math.sin(radians))
  return {
    width: (imageWidth * cos + imageHeight * sin) * scale,
    height: (imageWidth * sin + imageHeight * cos) * scale,
  }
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
  const bounds = coverBounds(
    adjustment,
    frameWidth,
    frameHeight,
    imageWidth,
    imageHeight,
  )
  const overflowX = bounds.width - frameWidth
  const overflowY = bounds.height - frameHeight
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
