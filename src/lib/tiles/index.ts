/**
 * Tile-based PDF rendering system
 *
 * Provides flash-free zoom by rendering PDF pages as grids of 512x512 tiles,
 * cached at multiple zoom levels with LRU eviction.
 */

// Types
export type {
  TileKey,
  TileKeyString,
  TileBitmap,
  TileJob,
  VisibleRange,
  TileGridConfig
} from './types'

export {
  TilePriority,
  tileKeyToString,
  stringToTileKey,
  calculateTileGrid,
  getTileDimensions
} from './types'

// Canvas pool
export { CanvasPool } from './CanvasPool'

// Tile cache
export { TileCache } from './TileCache'

// Tile renderer
export {
  renderTile,
  renderPageTiles,
  getTileCount,
  getPageTileKeys
} from './TileRenderer'

// Tile coordinator
export { TileCoordinator } from './TileCoordinator'
