// Page dimensions (standard letter at 96 DPI)
export const DEFAULT_PAGE_HEIGHT = 1100
export const DEFAULT_PAGE_WIDTH = 850

// Zoom configuration
export const MIN_SCALE = 0.25
// Cap max practical zoom to 3.0 to match preset list behavior
export const MAX_SCALE = 3.0
export const DEFAULT_SCALE = 1.0
// How long to wait after the last wheel-zoom event before committing scale + scroll.
// Keep this high enough to preserve a single continuous pinch interaction and
// avoid micro-commits between sparse trackpad wheel samples.
export const ZOOM_DEBOUNCE_MS = 90
// Tile scale ratio during active zoom interaction.
// < 1.0 = render lower-LOD tiles during gesture for faster fill, then
// commit re-renders at full quality after the gesture ends.
// (CSS transform handles the visual zoom; tiles don't re-render mid-gesture.)
export const INTERACTION_TILE_SCALE_RATIO = 1.0
export const INTERACTION_TILE_SCALE_STEP = 0.05
// Viewport-priority tile scheduling margin around the visible rect, in tile units.
export const INTERACTION_TILE_VIEW_MARGIN_TILES = 1.5
// Legacy step (no longer used by button/gesture zoom which snap to presets)
export const ZOOM_STEP = 0.25

// Discrete zoom presets (snap-to-nearest behavior)
export const ZOOM_PRESETS: number[] = [
  0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9,
  1.0,
  1.1, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0
]

// Returns the smallest preset strictly greater than current; clamps to max if none.
export function getNextZoomLevel(currentScale: number): number {
  const current = Math.round(currentScale * 100) / 100
  const next = ZOOM_PRESETS.find((level) => level > current)
  return next ?? ZOOM_PRESETS[ZOOM_PRESETS.length - 1]
}

// Returns the largest preset strictly less than current; clamps to min if none.
export function getPrevZoomLevel(currentScale: number): number {
  const current = Math.round(currentScale * 100) / 100
  const candidates = ZOOM_PRESETS.filter((level) => level < current)
  if (candidates.length === 0) return ZOOM_PRESETS[0]
  return candidates[candidates.length - 1]
}

// Virtualization
export const OVERSCAN_COUNT = 2
// Visual gap between pages at native scale (1.0). This gap scales with zoom.
export const PAGE_GAP_NATIVE = 20
// Legacy fixed gap (kept for CSS padding on wrappers etc.)
export const PAGE_GAP = 10

// Drawing
export const DEFAULT_PEN_COLOR = '#000000'
export const DEFAULT_PEN_WIDTH = 2
export const HIGHLIGHTER_COLOR = '#FFFF00'
export const HIGHLIGHTER_WIDTH = 20
export const HIGHLIGHTER_OPACITY = 0.4
export const HIGHLIGHTER_LINE_WIDTH = 3
export const ERASER_RADIUS = 20

// Comment annotation defaults
export const COMMENT_DEFAULT_COLOR = '#2563EB'
export const COMMENT_DEFAULT_OPACITY = 0.9
export const COMMENT_DEFAULT_THICKNESS = 3
export const COMMENT_DEFAULT_STYLE: 'underline' = 'underline'

// Text annotation defaults
export const TEXT_BOX_MIN_WIDTH = 80
export const TEXT_BOX_MIN_HEIGHT = 36
export const TEXT_BOX_DEFAULT_WIDTH = 220
export const TEXT_BOX_DEFAULT_HEIGHT = 96

// Palette swatches shown in the highlight / comment color pickers
export const HIGHLIGHT_COLORS: string[] = [
  '#FFFF00', // yellow
  '#00FF00', // green
  '#00BFFF', // sky blue
  '#FF69B4', // pink
  '#FFA500', // orange
  '#FF6347', // tomato
  '#DDA0DD', // plum
  '#ADFF2F'  // green yellow
]

export const COMMENT_COLORS: string[] = [
  '#2563EB', // blue
  '#DC2626', // red
  '#16A34A', // green
  '#9333EA', // purple
  '#EA580C', // orange
  '#0891B2', // cyan
  '#65A30D', // lime
  '#DB2777'  // pink
]

// Performance
export const DEVICE_PIXEL_RATIO = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1

// Tile-based rendering configuration
/** Logical tile size in pixels (512x512 is GPU-friendly) */
export const TILE_SIZE = 512

/** Memory budget for tile cache in bytes (adaptive based on device memory) */
export const TILE_CACHE_BUDGET = (() => {
  if (typeof navigator !== 'undefined' && 'deviceMemory' in navigator) {
    const memory = (navigator as unknown as { deviceMemory: number }).deviceMemory
    if (memory <= 2) return 120 * 1024 * 1024  // 120MB for low-memory devices
    if (memory <= 4) return 200 * 1024 * 1024  // 200MB for medium devices
  }
  return 280 * 1024 * 1024  // 280MB default
})()

/** Maximum concurrent tile render operations (adaptive based on CPU cores) */
export const MAX_CONCURRENT_RENDERS = (() => {
  if (typeof navigator !== 'undefined' && 'hardwareConcurrency' in navigator) {
    const cores = navigator.hardwareConcurrency
    return Math.min(Math.max(2, Math.floor(cores / 2)), 6)
  }
  return 4  // Default
})()
