/**
 * TileCoordinator - Priority queue for tile render jobs
 *
 * Orchestrates tile rendering with priority-based scheduling,
 * preloading in zoom direction, and cancellation of stale jobs.
 */

import type { PDFPageProxy } from 'pdfjs-dist'
import type { TileKey, TileBitmap, TileJob, VisibleRange } from './types'
import { TilePriority, tileKeyToString } from './types'
import { TileCache } from './TileCache'
import { renderTile, getPageTileKeys } from './TileRenderer'
import { MAX_CONCURRENT_RENDERS, ZOOM_PRESETS } from '@/utils/constants'

type PageProxyGetter = (pageIndex: number) => Promise<PDFPageProxy>

class TileCoordinatorImpl {
  private queue: TileJob[] = []
  private activeJobs = new Map<string, TileJob>()
  private pageProxyGetter: PageProxyGetter | null = null
  private isProcessing = false
  private interactionActive = false

  /** Last known zoom direction for preload prioritization */
  private zoomDirection: 'in' | 'out' | null = null
  private lastScale = 1
  private lastPreloadPlan: {
    currentScale: number
    nearestPreset: number
    adjacentScales: number[]
    timestamp: number
  } | null = null

  /**
   * Set the function to get PDFPageProxy objects
   */
  setPageProxyGetter(getter: PageProxyGetter): void {
    this.pageProxyGetter = getter
  }

  /**
   * Hint scheduler that a zoom/gesture interaction is active.
   * During interaction we keep fewer concurrent renders to reduce
   * main-thread contention and avoid visual instability.
   */
  setInteractionActive(active: boolean): void {
    if (this.interactionActive === active) return
    this.interactionActive = active
    this.processQueue()
  }

  /**
   * Update zoom direction based on scale change
   */
  updateZoomDirection(newScale: number): void {
    if (newScale > this.lastScale) {
      this.zoomDirection = 'in'
    } else if (newScale < this.lastScale) {
      this.zoomDirection = 'out'
    }
    this.lastScale = newScale
  }

  /**
   * Request a tile - returns cached tile or queues render
   */
  async requestTile(key: TileKey, priority: TilePriority = TilePriority.VISIBLE): Promise<TileBitmap> {
    // Check cache first
    const cached = TileCache.get(key)
    if (cached) {
      return cached
    }

    // Check if already being rendered
    const keyStr = tileKeyToString(key)
    const existingJob = this.activeJobs.get(keyStr) || this.queue.find(j => tileKeyToString(j.key) === keyStr)
    if (existingJob) {
      // Upgrade priority if needed
      if (priority < existingJob.priority) {
        existingJob.priority = priority
        this.sortQueue()
      }
      return new Promise((resolve, reject) => {
        const originalResolve = existingJob.resolve
        const originalReject = existingJob.reject
        existingJob.resolve = (bitmap) => {
          originalResolve(bitmap)
          resolve(bitmap)
        }
        existingJob.reject = (error) => {
          originalReject(error)
          reject(error)
        }
      })
    }

    // Queue new render job
    return new Promise((resolve, reject) => {
      const abortController = new AbortController()
      const job: TileJob = {
        key,
        priority,
        pageProxy: null as unknown, // Will be fetched when processing
        resolve,
        reject,
        abortController
      }
      this.queue.push(job)
      this.sortQueue()
      this.processQueue()
    })
  }

  /**
   * Request all tiles for visible pages
   */
  async requestVisibleTiles(
    visibleRange: VisibleRange,
    scale: number,
    pageWidths: number[],
    pageHeights: number[]
  ): Promise<void> {
    const promises: Promise<TileBitmap>[] = []

    for (let pageIndex = visibleRange.startPage; pageIndex <= visibleRange.endPage; pageIndex++) {
      const pageWidth = pageWidths[pageIndex] ?? 0
      const pageHeight = pageHeights[pageIndex] ?? 0
      if (pageWidth === 0 || pageHeight === 0) continue

      const keys = getPageTileKeys(pageIndex, pageWidth, pageHeight, scale)

      for (const key of keys) {
        // All tiles on visible pages get VISIBLE priority
        // Future: could add precise viewport intersection check
        promises.push(this.requestTile(key, TilePriority.VISIBLE))
      }
    }

    // Don't await - let them render in background
    Promise.all(promises).catch(() => {
      // Silently handle cancellations
    })
  }

  /**
   * Preload tiles at adjacent zoom levels
   */
  preloadAdjacentScales(
    currentScale: number,
    visiblePageIndices: number[],
    pageWidths: number[],
    pageHeights: number[]
  ): void {
    if (ZOOM_PRESETS.length === 0) return

    // Choose the nearest preset index, not exact-match.
    // Exact matching can return -1 during continuous zoom and accidentally
    // preload the extreme low preset, wasting render budget.
    let presetIndex = 0
    let bestDistance = Infinity
    for (let i = 0; i < ZOOM_PRESETS.length; i += 1) {
      const distance = Math.abs(ZOOM_PRESETS[i] - currentScale)
      if (distance < bestDistance) {
        bestDistance = distance
        presetIndex = i
      }
    }

    const adjacentScales: number[] = []

    // Prioritize zoom direction
    if (this.zoomDirection === 'in' && presetIndex < ZOOM_PRESETS.length - 1) {
      adjacentScales.push(ZOOM_PRESETS[presetIndex + 1])
    } else if (this.zoomDirection === 'out' && presetIndex > 0) {
      adjacentScales.push(ZOOM_PRESETS[presetIndex - 1])
    } else {
      // Preload both directions if no clear direction
      if (presetIndex > 0) adjacentScales.push(ZOOM_PRESETS[presetIndex - 1])
      if (presetIndex < ZOOM_PRESETS.length - 1) adjacentScales.push(ZOOM_PRESETS[presetIndex + 1])
    }

    this.lastPreloadPlan = {
      currentScale,
      nearestPreset: ZOOM_PRESETS[presetIndex],
      adjacentScales: [...adjacentScales],
      timestamp: Date.now()
    }

    for (const scale of adjacentScales) {
      for (const pageIndex of visiblePageIndices) {
        const pageWidth = pageWidths[pageIndex] ?? 0
        const pageHeight = pageHeights[pageIndex] ?? 0
        if (pageWidth === 0 || pageHeight === 0) continue

        const keys = getPageTileKeys(pageIndex, pageWidth, pageHeight, scale)
        for (const key of keys) {
          if (!TileCache.has(key)) {
            this.requestTile(key, TilePriority.PRELOAD).catch(() => {
              // Silently handle cancellations
            })
          }
        }
      }
    }
  }

  /**
   * Cancel all pending jobs for a specific scale
   */
  cancelScaleJobs(scale: number, tolerance: number = 0.01): void {
    // Cancel queued jobs
    this.queue = this.queue.filter(job => {
      if (Math.abs(job.key.scale - scale) < tolerance) {
        job.abortController.abort()
        job.reject(new DOMException('Cancelled', 'AbortError'))
        return false
      }
      return true
    })

    // Cancel active jobs
    for (const [keyStr, job] of this.activeJobs.entries()) {
      if (Math.abs(job.key.scale - scale) < tolerance) {
        job.abortController.abort()
        this.activeJobs.delete(keyStr)
      }
    }
  }

  /**
   * Cancel all jobs except those at the current scale
   */
  cancelExceptScale(scale: number, tolerance: number = 0.01): void {
    // Cancel queued jobs
    this.queue = this.queue.filter(job => {
      if (Math.abs(job.key.scale - scale) >= tolerance) {
        job.abortController.abort()
        job.reject(new DOMException('Cancelled', 'AbortError'))
        return false
      }
      return true
    })

    // Cancel active jobs
    for (const [keyStr, job] of this.activeJobs.entries()) {
      if (Math.abs(job.key.scale - scale) >= tolerance) {
        job.abortController.abort()
        this.activeJobs.delete(keyStr)
      }
    }
  }

  /**
   * Cancel jobs that are far from the current interaction scale while keeping
   * nearby scales alive to avoid starvation during continuous pinch streams.
   */
  cancelFarFromScale(
    scale: number,
    keepDistance: number = 0.18,
    options: { cancelActive?: boolean } = {}
  ): void {
    const cancelActive = options.cancelActive !== false
    // Cancel queued jobs
    this.queue = this.queue.filter(job => {
      if (Math.abs(job.key.scale - scale) > keepDistance) {
        job.abortController.abort()
        job.reject(new DOMException('Cancelled', 'AbortError'))
        return false
      }
      return true
    })

    if (!cancelActive) return
    // Cancel active jobs
    for (const [keyStr, job] of this.activeJobs.entries()) {
      if (Math.abs(job.key.scale - scale) > keepDistance) {
        job.abortController.abort()
        this.activeJobs.delete(keyStr)
      }
    }
  }

  /**
   * Cancel all pending and active jobs
   */
  cancelAll(): void {
    for (const job of this.queue) {
      job.abortController.abort()
      job.reject(new DOMException('Cancelled', 'AbortError'))
    }
    this.queue = []

    for (const job of this.activeJobs.values()) {
      job.abortController.abort()
    }
    this.activeJobs.clear()
  }

  /**
   * Get queue statistics
   */
  getStats(): {
    queueLength: number
    activeJobs: number
    byPriority: Record<TilePriority, number>
    preloadPlan: {
      currentScale: number
      nearestPreset: number
      adjacentScales: number[]
      timestamp: number
    } | null
  } {
    const byPriority: Record<TilePriority, number> = {
      [TilePriority.VISIBLE]: 0,
      [TilePriority.ADJACENT]: 0,
      [TilePriority.PRELOAD]: 0,
      [TilePriority.BACKGROUND]: 0
    }
    for (const job of this.queue) {
      byPriority[job.priority]++
    }
    return {
      queueLength: this.queue.length,
      activeJobs: this.activeJobs.size,
      byPriority,
      preloadPlan: this.lastPreloadPlan
    }
  }

  /**
   * Sort queue by priority (lower number = higher priority)
   */
  private sortQueue(): void {
    this.queue.sort((a, b) => a.priority - b.priority)
  }

  /**
   * Process the queue, respecting concurrency limits
   */
  private async processQueue(): Promise<void> {
    if (this.isProcessing) return
    this.isProcessing = true

    try {
      while (this.queue.length > 0 && this.activeJobs.size < this.getRenderConcurrencyLimit()) {
        const job = this.queue.shift()
        if (!job) break

        const keyStr = tileKeyToString(job.key)

        // Check cache again (might have been rendered by another job)
        const cached = TileCache.get(job.key)
        if (cached) {
          job.resolve(cached)
          continue
        }

        this.activeJobs.set(keyStr, job)
        this.processJob(job).finally(() => {
          this.activeJobs.delete(keyStr)
          // Continue processing queue
          if (this.queue.length > 0) {
            this.processQueue()
          }
        })
      }
    } finally {
      this.isProcessing = false
    }
  }

  /**
   * Process a single render job
   */
  private async processJob(job: TileJob): Promise<void> {
    if (!this.pageProxyGetter) {
      job.reject(new Error('PageProxyGetter not set'))
      return
    }

    try {
      // Get page proxy
      const pageProxy = await this.pageProxyGetter(job.key.pageIndex)

      // Check for cancellation
      if (job.abortController.signal.aborted) {
        return
      }

      // Render tile
      const tile = await renderTile(pageProxy, job.key, job.abortController.signal)

      // Store in cache
      TileCache.set(tile)

      // Resolve promise
      job.resolve(tile)
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        // Silently handle cancellation
        return
      }
      job.reject(error instanceof Error ? error : new Error(String(error)))
    }
  }

  private getRenderConcurrencyLimit(): number {
    if (!this.interactionActive) return MAX_CONCURRENT_RENDERS
    return Math.max(2, Math.ceil(MAX_CONCURRENT_RENDERS / 2))
  }
}

// Singleton instance
export const TileCoordinator = new TileCoordinatorImpl()
