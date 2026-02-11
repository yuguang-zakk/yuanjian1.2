import type { Point } from '@/types'

/**
 * Transform screen coordinates to PDF coordinates
 * Used when capturing user input (drawing)
 */
export function screenToPDF(
  screenX: number,
  screenY: number,
  scale: number,
  cssScale: number,
  pageOffset: Point = { x: 0, y: 0 }
): Point {
  const totalScale = scale * cssScale
  return {
    x: (screenX - pageOffset.x) / totalScale,
    y: (screenY - pageOffset.y) / totalScale
  }
}

/**
 * Transform PDF coordinates to screen coordinates
 * Used when rendering annotations
 */
export function pdfToScreen(
  pdfX: number,
  pdfY: number,
  scale: number,
  cssScale: number,
  pageOffset: Point = { x: 0, y: 0 }
): Point {
  const totalScale = scale * cssScale
  return {
    x: pdfX * totalScale + pageOffset.x,
    y: pdfY * totalScale + pageOffset.y
  }
}

/**
 * Get the bounding box of a set of points
 */
export function getBoundingBox(points: Point[]): {
  minX: number
  minY: number
  maxX: number
  maxY: number
  width: number
  height: number
} {
  if (points.length === 0) {
    return { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 }
  }

  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity

  for (const point of points) {
    minX = Math.min(minX, point.x)
    minY = Math.min(minY, point.y)
    maxX = Math.max(maxX, point.x)
    maxY = Math.max(maxY, point.y)
  }

  return {
    minX,
    minY,
    maxX,
    maxY,
    width: maxX - minX,
    height: maxY - minY
  }
}

/**
 * Check if a point is within a certain distance of a stroke
 */
export function isPointNearStroke(
  point: Point,
  strokePoints: Point[],
  threshold: number
): boolean {
  for (let i = 0; i < strokePoints.length - 1; i++) {
    const p1 = strokePoints[i]
    const p2 = strokePoints[i + 1]
    const distance = pointToLineDistance(point, p1, p2)
    if (distance <= threshold) {
      return true
    }
  }
  return false
}

/**
 * Calculate distance from a point to a line segment
 */
function pointToLineDistance(point: Point, lineStart: Point, lineEnd: Point): number {
  const A = point.x - lineStart.x
  const B = point.y - lineStart.y
  const C = lineEnd.x - lineStart.x
  const D = lineEnd.y - lineStart.y

  const dot = A * C + B * D
  const lenSq = C * C + D * D
  let param = -1

  if (lenSq !== 0) {
    param = dot / lenSq
  }

  let xx: number
  let yy: number

  if (param < 0) {
    xx = lineStart.x
    yy = lineStart.y
  } else if (param > 1) {
    xx = lineEnd.x
    yy = lineEnd.y
  } else {
    xx = lineStart.x + param * C
    yy = lineStart.y + param * D
  }

  const dx = point.x - xx
  const dy = point.y - yy

  return Math.sqrt(dx * dx + dy * dy)
}

/**
 * Generate a unique ID
 */
export function generateId(): string {
  return `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`
}

// Highlight rectangles in PDF coordinate space
export type HighlightRect = {
  x: number
  y: number
  width: number
  height: number
  color?: string
  opacity?: number
  thickness?: number
  style?: 'highlight' | 'underline' | 'strikethrough'
  groupId?: string
}

/**
 * Convert DOM text selection rectangles to PDF-space rectangles for a single page.
 *
 * - selection: the current window Selection
 * - pageRect: bounding rect of the page element (same coordinate space as getClientRects())
 * - pdfScale: scale used by react-pdf to render the page
 * - cssScale: current CSS transform scale applied by ZoomContainer (defaults to 1)
 *
 * Returns one rect per line in the selection, already normalized to PDF coordinates.
 */
export function getHighlightRectsFromSelection(
  selection: Selection | null,
  pageRect: DOMRect,
  pdfScale: number,
  cssScale: number = 1
): HighlightRect[] {
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return []

  const range = selection.getRangeAt(0)
  const clientRects = Array.from(range.getClientRects())
  if (clientRects.length === 0) return []

  const totalScale = pdfScale * cssScale

  const rects: HighlightRect[] = []
  for (const r of clientRects) {
    // Skip rects that do not intersect this page
    const intersects = !(
      r.right <= pageRect.left ||
      r.left >= pageRect.right ||
      r.bottom <= pageRect.top ||
      r.top >= pageRect.bottom
    )
    if (!intersects) continue

    const width = r.width / totalScale
    const height = r.height / totalScale
    if (width <= 0 || height <= 0) continue

    rects.push({
      x: (r.left - pageRect.left) / totalScale,
      y: (r.top - pageRect.top) / totalScale,
      width,
      height
    })
  }

  return rects
}
