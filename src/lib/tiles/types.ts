/**
 * Tile-based rendering types
 */

/** Unique identifier for a tile in the cache */
export interface TileKey {
  pageIndex: number
  scale: number
  tileX: number
  tileY: number
}

/** Serialized key for Map usage */
export type TileKeyString = string

/** Convert TileKey to string for Map keys */
export function tileKeyToString(key: TileKey): TileKeyString {
  return `${key.pageIndex}-${key.scale.toFixed(4)}-${key.tileX}-${key.tileY}`
}

/** Parse string back to TileKey */
export function stringToTileKey(str: TileKeyString): TileKey {
  const [pageIndex, scale, tileX, tileY] = str.split('-')
  return {
    pageIndex: parseInt(pageIndex, 10),
    scale: parseFloat(scale),
    tileX: parseInt(tileX, 10),
    tileY: parseInt(tileY, 10)
  }
}

/** Rendered tile bitmap data */
export interface TileBitmap {
  key: TileKey
  canvas: OffscreenCanvas | HTMLCanvasElement
  /** Logical width of this tile (may be smaller at page edges) */
  width: number
  /** Logical height of this tile (may be smaller at page edges) */
  height: number
  /** Timestamp when this tile was last accessed */
  lastAccessed: number
  /** Memory size estimate in bytes */
  byteSize: number
}

/** Priority levels for tile rendering */
export enum TilePriority {
  /** Visible in viewport - render immediately */
  VISIBLE = 0,
  /** Adjacent to visible tiles - render soon */
  ADJACENT = 1,
  /** Preload for predicted zoom direction */
  PRELOAD = 2,
  /** Background prefetch */
  BACKGROUND = 3
}

/** Tile render job in the queue */
export interface TileJob {
  key: TileKey
  priority: TilePriority
  pageProxy: unknown // PDFPageProxy
  /** Callback when tile is ready */
  resolve: (bitmap: TileBitmap) => void
  reject: (error: Error) => void
  /** Abort signal for cancellation */
  abortController: AbortController
}

/** Visible range information for prioritization */
export interface VisibleRange {
  startPage: number
  endPage: number
  viewportTop: number
  viewportBottom: number
  viewportLeft: number
  viewportRight: number
}

/** Tile grid configuration for a page */
export interface TileGridConfig {
  /** Number of tile columns */
  cols: number
  /** Number of tile rows */
  rows: number
  /** Total page width in logical pixels at this scale */
  pageWidth: number
  /** Total page height in logical pixels at this scale */
  pageHeight: number
}

/** Calculate tile grid configuration for a page */
export function calculateTileGrid(
  pageWidth: number,
  pageHeight: number,
  tileSize: number
): TileGridConfig {
  const cols = Math.ceil(pageWidth / tileSize)
  const rows = Math.ceil(pageHeight / tileSize)
  return { cols, rows, pageWidth, pageHeight }
}

/** Get the dimensions of a specific tile (accounting for edge tiles) */
export function getTileDimensions(
  tileX: number,
  tileY: number,
  tileSize: number,
  pageWidth: number,
  pageHeight: number
): { width: number; height: number; x: number; y: number } {
  const x = tileX * tileSize
  const y = tileY * tileSize
  const width = Math.min(tileSize, pageWidth - x)
  const height = Math.min(tileSize, pageHeight - y)
  return { width, height, x, y }
}
