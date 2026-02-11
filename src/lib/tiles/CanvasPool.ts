/**
 * CanvasPool - Reusable off-screen canvas pool
 *
 * Avoids allocation overhead by reusing canvas elements.
 * Uses OffscreenCanvas when available for better performance.
 */

import {
  DEVICE_PIXEL_RATIO,
  MAX_CONCURRENT_RENDERS,
  TILE_CACHE_BUDGET,
  TILE_SIZE
} from '@/utils/constants'

// Estimate pool size from cache budget so the pool can cover typical cached-tile
// counts plus in-flight renders. 64 was too small for continuous zoom on large PDFs.
const ESTIMATED_AVG_TILE_FILL_RATIO = 0.65
const ESTIMATED_TILE_BYTES = Math.max(
  1,
  Math.round(
    TILE_SIZE *
      TILE_SIZE *
      DEVICE_PIXEL_RATIO *
      DEVICE_PIXEL_RATIO *
      4 *
      ESTIMATED_AVG_TILE_FILL_RATIO
  )
)
const ESTIMATED_CACHE_TILE_COUNT = Math.ceil(TILE_CACHE_BUDGET / ESTIMATED_TILE_BYTES)
const DEFAULT_POOL_SIZE = Math.min(
  320,
  Math.max(128, ESTIMATED_CACHE_TILE_COUNT + MAX_CONCURRENT_RENDERS * 10)
)
const POOL_OVERFLOW_HEADROOM = Math.max(24, MAX_CONCURRENT_RENDERS * 8)

interface PooledCanvas {
  canvas: OffscreenCanvas | HTMLCanvasElement
  inUse: boolean
  width: number
  height: number
}

class CanvasPoolImpl {
  private pool: PooledCanvas[] = []
  private readonly maxSize: number
  private readonly hardMaxSize: number
  private readonly supportsOffscreen: boolean
  private lastExhaustWarnAt = 0

  constructor(maxSize: number = DEFAULT_POOL_SIZE) {
    this.maxSize = maxSize
    this.hardMaxSize = maxSize + POOL_OVERFLOW_HEADROOM
    this.supportsOffscreen = typeof OffscreenCanvas !== 'undefined'
  }

  /**
   * Acquire a canvas from the pool or create a new one
   * @param width Required width in physical pixels
   * @param height Required height in physical pixels
   */
  acquire(width: number, height: number): OffscreenCanvas | HTMLCanvasElement {
    // Look for a reusable canvas with matching or larger dimensions
    for (const pooled of this.pool) {
      if (!pooled.inUse && pooled.width >= width && pooled.height >= height) {
        pooled.inUse = true
        // Clear the canvas for reuse
        const ctx = pooled.canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null
        if (ctx) {
          ctx.clearRect(0, 0, pooled.width, pooled.height)
        }
        return pooled.canvas
      }
    }

    // Create a new canvas if pool not full
    if (this.pool.length < this.maxSize) {
      const canvas = this.createCanvas(width, height)
      this.pool.push({
        canvas,
        inUse: true,
        width,
        height
      })
      return canvas
    }

    // Pool is full, reuse smallest unused canvas by resizing it
    const unused = this.pool.find(p => !p.inUse)
    if (unused) {
      unused.inUse = true
      // Resize if needed
      if (unused.width < width || unused.height < height) {
        unused.canvas.width = width
        unused.canvas.height = height
        unused.width = width
        unused.height = height
      }
      const ctx = unused.canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null
      if (ctx) {
        ctx.clearRect(0, 0, unused.width, unused.height)
      }
      return unused.canvas
    }

    // If every pooled canvas is currently retained by cached tiles, allow a
    // bounded overflow so render can proceed without hot-path allocations.
    if (this.pool.length < this.hardMaxSize) {
      const canvas = this.createCanvas(width, height)
      this.pool.push({
        canvas,
        inUse: true,
        width,
        height
      })
      return canvas
    }

    // Hard cap reached, create a temporary one (will be garbage collected)
    const now = Date.now()
    if (now - this.lastExhaustWarnAt > 2000) {
      this.lastExhaustWarnAt = now
      console.warn(
        `[CanvasPool] All canvases in use (${this.pool.length}/${this.hardMaxSize}), creating temporary canvas`
      )
    }
    return this.createCanvas(width, height)
  }

  /**
   * Release a canvas back to the pool
   */
  release(canvas: OffscreenCanvas | HTMLCanvasElement): void {
    const pooled = this.pool.find(p => p.canvas === canvas)
    if (pooled) {
      pooled.inUse = false
      this.trimOverflow()
    }
    // If canvas was temporary (not in pool), it will be garbage collected
  }

  /**
   * Create a canvas with the specified dimensions
   */
  private createCanvas(width: number, height: number): OffscreenCanvas | HTMLCanvasElement {
    if (this.supportsOffscreen) {
      return new OffscreenCanvas(width, height)
    }
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    return canvas
  }

  /**
   * Get pool statistics for debugging
   */
  getStats(): { total: number; inUse: number; available: number; max: number; hardMax: number } {
    const inUse = this.pool.filter(p => p.inUse).length
    return {
      total: this.pool.length,
      inUse,
      available: this.pool.length - inUse,
      max: this.maxSize,
      hardMax: this.hardMaxSize
    }
  }

  /**
   * Clear all canvases from the pool
   */
  clear(): void {
    this.pool = []
  }

  private trimOverflow(): void {
    if (this.pool.length <= this.maxSize) return
    let removeCount = this.pool.length - this.maxSize
    for (let i = this.pool.length - 1; i >= 0 && removeCount > 0; i -= 1) {
      if (this.pool[i].inUse) continue
      this.pool.splice(i, 1)
      removeCount -= 1
    }
  }
}

// Singleton instance
export const CanvasPool = new CanvasPoolImpl(DEFAULT_POOL_SIZE)
