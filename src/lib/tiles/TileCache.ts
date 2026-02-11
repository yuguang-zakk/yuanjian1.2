/**
 * TileCache - LRU cache for rendered tiles with memory budget
 *
 * Maintains a fixed memory budget and evicts least-recently-used tiles.
 * Caches tiles at multiple zoom levels for instant zoom transitions.
 */

import type { TileBitmap, TileKey, TileKeyString } from './types'
import { tileKeyToString } from './types'
import { CanvasPool } from './CanvasPool'
import { TILE_CACHE_BUDGET } from '@/utils/constants'

// Adaptive memory budget from constants (device-aware).
const DEFAULT_BUDGET_BYTES = TILE_CACHE_BUDGET

class TileCacheImpl {
  private cache = new Map<TileKeyString, TileBitmap>()
  private totalBytes = 0
  private readonly budgetBytes: number
  private lastInteractionPruneAt = 0

  constructor(budgetBytes: number = DEFAULT_BUDGET_BYTES) {
    this.budgetBytes = budgetBytes
  }

  /**
   * Get a tile from the cache
   * Updates access order for LRU tracking
   */
  get(key: TileKey): TileBitmap | undefined {
    const keyStr = tileKeyToString(key)
    const tile = this.cache.get(keyStr)
    if (tile) {
      tile.lastAccessed = Date.now()
      // Move to end of Map iteration order (most recently used).
      // Map delete+set keeps LRU maintenance O(1).
      this.cache.delete(keyStr)
      this.cache.set(keyStr, tile)
    }
    return tile
  }

  /**
   * Check if a tile exists in the cache
   */
  has(key: TileKey): boolean {
    return this.cache.has(tileKeyToString(key))
  }

  /**
   * Store a tile in the cache
   * May evict old tiles to stay within memory budget
   */
  set(tile: TileBitmap): void {
    const keyStr = tileKeyToString(tile.key)

    // If updating existing tile, remove old size first
    const existing = this.cache.get(keyStr)
    if (existing) {
      this.totalBytes -= existing.byteSize
      if (existing.canvas !== tile.canvas) {
        CanvasPool.release(existing.canvas)
      }
      this.cache.delete(keyStr)
    }

    // Evict tiles if over budget
    while (this.totalBytes + tile.byteSize > this.budgetBytes && this.cache.size > 0) {
      this.evictLRU()
    }

    tile.lastAccessed = Date.now()
    this.cache.set(keyStr, tile)
    this.totalBytes += tile.byteSize
  }

  /**
   * Remove a specific tile from the cache
   */
  delete(key: TileKey): boolean {
    const keyStr = tileKeyToString(key)
    const tile = this.cache.get(keyStr)
    if (tile) {
      this.totalBytes -= tile.byteSize
      CanvasPool.release(tile.canvas)
      this.cache.delete(keyStr)
      return true
    }
    return false
  }

  /**
   * Remove all tiles for a specific page
   */
  deletePageTiles(pageIndex: number): void {
    const keysToDelete: TileKeyString[] = []
    for (const [keyStr, tile] of this.cache.entries()) {
      if (tile.key.pageIndex === pageIndex) {
        keysToDelete.push(keyStr)
      }
    }
    for (const keyStr of keysToDelete) {
      const tile = this.cache.get(keyStr)
      if (tile) {
        this.totalBytes -= tile.byteSize
        CanvasPool.release(tile.canvas)
        this.cache.delete(keyStr)
      }
    }
  }

  /**
   * Remove all tiles at a specific scale
   */
  deleteScaleTiles(scale: number, tolerance: number = 0.001): void {
    const keysToDelete: TileKeyString[] = []
    for (const [keyStr, tile] of this.cache.entries()) {
      if (Math.abs(tile.key.scale - scale) < tolerance) {
        keysToDelete.push(keyStr)
      }
    }
    for (const keyStr of keysToDelete) {
      const tile = this.cache.get(keyStr)
      if (tile) {
        this.totalBytes -= tile.byteSize
        CanvasPool.release(tile.canvas)
        this.cache.delete(keyStr)
      }
    }
  }

  /**
   * Get all tiles for a page at a specific scale
   */
  getPageTiles(pageIndex: number, scale: number, tolerance: number = 0.001): TileBitmap[] {
    const tiles: TileBitmap[] = []
    for (const tile of this.cache.values()) {
      if (tile.key.pageIndex === pageIndex && Math.abs(tile.key.scale - scale) < tolerance) {
        tile.lastAccessed = Date.now()
        tiles.push(tile)
      }
    }
    return tiles
  }

  /**
   * Get tiles for a page at the closest available scale
   * Useful as a fallback to avoid blank frames while new tiles render.
   */
  getClosestPageTiles(pageIndex: number, targetScale: number): TileBitmap[] {
    const byScale = new Map<number, TileBitmap[]>()
    for (const tile of this.cache.values()) {
      if (tile.key.pageIndex !== pageIndex) continue
      const scale = tile.key.scale
      const list = byScale.get(scale)
      if (list) {
        list.push(tile)
      } else {
        byScale.set(scale, [tile])
      }
    }

    if (byScale.size === 0) return []

    let bestScale: number | null = null
    let bestScore = Infinity
    let bestCount = 0

    for (const [scale, tiles] of byScale.entries()) {
      const distance = Math.abs(scale - targetScale)
      const count = tiles.length
      // Prefer closest scale, break ties by higher tile count
      if (distance < bestScore || (distance === bestScore && count > bestCount)) {
        bestScore = distance
        bestScale = scale
        bestCount = count
      }
    }

    return bestScale === null ? [] : (byScale.get(bestScale) ?? [])
  }

  /**
   * Check if all tiles for a page are cached at a specific scale
   */
  hasCompletePage(pageIndex: number, scale: number, expectedTiles: number, tolerance: number = 0.001): boolean {
    let count = 0
    for (const tile of this.cache.values()) {
      if (tile.key.pageIndex === pageIndex && Math.abs(tile.key.scale - scale) < tolerance) {
        count++
      }
    }
    return count >= expectedTiles
  }

  /**
   * Clear all tiles from the cache
   */
  clear(): void {
    for (const tile of this.cache.values()) {
      CanvasPool.release(tile.canvas)
    }
    this.cache.clear()
    this.totalBytes = 0
  }

  /**
   * Get cache statistics
   */
  getStats(): {
    tileCount: number
    totalBytes: number
    budgetBytes: number
    usagePercent: number
    scaleDistribution: Map<number, number>
  } {
    const scaleDistribution = new Map<number, number>()
    for (const tile of this.cache.values()) {
      const scale = Math.round(tile.key.scale * 100) / 100
      scaleDistribution.set(scale, (scaleDistribution.get(scale) || 0) + 1)
    }
    return {
      tileCount: this.cache.size,
      totalBytes: this.totalBytes,
      budgetBytes: this.budgetBytes,
      usagePercent: (this.totalBytes / this.budgetBytes) * 100,
      scaleDistribution
    }
  }

  /**
   * During active zoom, free distant-scale tiles aggressively so current-scale
   * rendering can acquire pooled canvases without stalling.
   */
  pruneForInteraction(
    currentScale: number,
    keepDistance: number = 0.14,
    minIntervalMs: number = 120
  ): number {
    const now = Date.now()
    if (now - this.lastInteractionPruneAt < minIntervalMs) return 0
    this.lastInteractionPruneAt = now

    let removed = 0
    const keysToDelete: TileKeyString[] = []
    for (const [keyStr, tile] of this.cache.entries()) {
      if (Math.abs(tile.key.scale - currentScale) > keepDistance) {
        keysToDelete.push(keyStr)
      }
    }
    for (const keyStr of keysToDelete) {
      const tile = this.cache.get(keyStr)
      if (!tile) continue
      this.totalBytes -= tile.byteSize
      CanvasPool.release(tile.canvas)
      this.cache.delete(keyStr)
      removed += 1
    }
    return removed
  }

  /**
   * Evict the least recently used tile (O(1) using access order)
   */
  private evictLRU(): void {
    const oldest = this.cache.keys().next().value as TileKeyString | undefined
    if (!oldest) return
    const tile = this.cache.get(oldest)
    if (!tile) return
    this.totalBytes -= tile.byteSize
    CanvasPool.release(tile.canvas)
    this.cache.delete(oldest)
  }
}

// Singleton instance
export const TileCache = new TileCacheImpl(DEFAULT_BUDGET_BYTES)
