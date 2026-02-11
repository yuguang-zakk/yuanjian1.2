/**
 * useTileManager - Manages tiles for a single page
 *
 * Handles requesting, caching, and updating tiles for a PDF page.
 * Returns the current set of rendered tiles for display.
 */

import { useState, useEffect, useRef, useCallback } from 'react'
import type { PDFPageProxy } from 'pdfjs-dist'
import type { TileBitmap, TileKey } from '@/lib/tiles/types'
import { TileCache, TileCoordinator, getPageTileKeys, TilePriority } from '@/lib/tiles'
import { TILE_SIZE } from '@/utils/constants'

const INTERACTION_DEFERRED_REQUEST_LIMIT = 192
const INTERACTION_VISIBLE_REQUEST_LIMIT = 120
const INTERACTION_ADJACENT_REQUEST_LIMIT = 120
const INTERACTION_SCALE_ACCEPT_DISTANCE = 0.35

export interface VisibleTileWindow {
  minCol: number
  maxCol: number
  minRow: number
  maxRow: number
  centerCol: number
  centerRow: number
}

interface UseTileManagerOptions {
  pageIndex: number
  pageWidth: number  // Native page width (unscaled)
  pageHeight: number // Native page height (unscaled)
  scale: number
  pageProxy: PDFPageProxy | null
  isVisible: boolean
  visibleTileWindow?: VisibleTileWindow | null
  isInteractionActive?: boolean
}

interface UseTileManagerReturn {
  /** Current tiles to render */
  tiles: TileBitmap[]
  /** Whether all tiles are loaded for current scale */
  isComplete: boolean
  /** Number of tiles expected for current scale */
  expectedTileCount: number
  /** Force refresh tiles */
  refresh: () => void
}

export function useTileManager({
  pageIndex,
  pageWidth,
  pageHeight,
  scale,
  pageProxy,
  isVisible,
  visibleTileWindow = null,
  isInteractionActive = false
}: UseTileManagerOptions): UseTileManagerReturn {
  const [tiles, setTiles] = useState<TileBitmap[]>(() => TileCache.getClosestPageTiles(pageIndex, scale))
  const [version, setVersion] = useState(0)
  const mountedRef = useRef(true)
  const lastScaleRef = useRef(scale)
  const requestSeqRef = useRef(0)
  const interactionEpochRef = useRef(0)
  const interactionActiveRef = useRef(isInteractionActive)
  const currentScaleRef = useRef(scale)

  const isSameScale = useCallback((a: number, b: number) => Math.abs(a - b) < 0.001, [])
  const tileId = useCallback(
    (tile: TileBitmap) =>
      `${tile.key.pageIndex}-${tile.key.scale.toFixed(4)}-${tile.key.tileX}-${tile.key.tileY}`,
    []
  )
  const mergeTiles = useCallback((current: TileBitmap[], incoming: TileBitmap[]) => {
    if (incoming.length === 0) return current
    const existing = new Set(current.map(tileId))
    let changed = false
    const merged = [...current]
    for (const tile of incoming) {
      const id = tileId(tile)
      if (existing.has(id)) continue
      existing.add(id)
      merged.push(tile)
      changed = true
    }
    return changed ? merged : current
  }, [tileId])
  const isInWindow = useCallback((key: TileKey, window: VisibleTileWindow) => {
    return (
      key.tileX >= window.minCol &&
      key.tileX <= window.maxCol &&
      key.tileY >= window.minRow &&
      key.tileY <= window.maxRow
    )
  }, [])
  const tileDistanceToCenter = useCallback((key: TileKey, window: VisibleTileWindow) => {
    const dx = key.tileX - window.centerCol
    const dy = key.tileY - window.centerRow
    return dx * dx + dy * dy
  }, [])

  // Calculate expected tile count
  const scaledWidth = pageWidth * scale
  const scaledHeight = pageHeight * scale
  const cols = Math.ceil(scaledWidth / TILE_SIZE)
  const rows = Math.ceil(scaledHeight / TILE_SIZE)
  const expectedTileCount = cols * rows

  // Check if all tiles for the current scale are loaded
  const currentTileCount = tiles.filter(tile => isSameScale(tile.key.scale, scale)).length
  const isComplete = currentTileCount >= expectedTileCount

  // Force refresh function
  const refresh = useCallback(() => {
    setVersion(v => v + 1)
  }, [])

  useEffect(() => {
    currentScaleRef.current = scale
  }, [scale])

  useEffect(() => {
    if (isInteractionActive && !interactionActiveRef.current) {
      interactionEpochRef.current += 1
      // Invalidate any non-interaction requests when a gesture begins.
      requestSeqRef.current += 1
    }
    interactionActiveRef.current = isInteractionActive
  }, [isInteractionActive])

  // Load tiles when scale changes or visibility changes
  useEffect(() => {
    if (!pageProxy || !isVisible || pageWidth === 0 || pageHeight === 0) {
      return
    }

    mountedRef.current = true
    const prevScale = lastScaleRef.current
    const scaleChanged = prevScale !== scale
    lastScaleRef.current = scale
    if (scaleChanged && isInteractionActive) {
      const scaleDelta = Math.abs(scale - prevScale)
      // Keep nearby scales alive during continuous gesture updates; avoid
      // canceling active jobs so at least one interaction scale can finish.
      const keepDistance = scaleDelta >= 0.25 ? 0.4 : 0.5
      TileCoordinator.cancelFarFromScale(scale, keepDistance, { cancelActive: false })
      TileCache.pruneForInteraction(scale, 0.5, 240)
    }

    // Get tile keys for this page at current scale
    const tileKeys = getPageTileKeys(pageIndex, pageWidth, pageHeight, scale)

    // Check what's already cached
    const cachedTiles: TileBitmap[] = []
    const missingKeys: TileKey[] = []

    for (const key of tileKeys) {
      const cached = TileCache.get(key)
      if (cached) {
        cachedTiles.push(cached)
      } else {
        missingKeys.push(key)
      }
    }

    // Keep previous visible tiles as fallback to avoid white holes while the
    // new scale fills in. Never replace with a partial cached set.
    if (scaleChanged) {
      const fallbackTiles =
        cachedTiles.length > 0
          ? cachedTiles
          : TileCache.getClosestPageTiles(pageIndex, scale)
      if (fallbackTiles.length > 0) {
        setTiles(prev => (prev.length === 0 ? fallbackTiles : mergeTiles(prev, fallbackTiles)))
      }
    } else if (cachedTiles.length > 0) {
      setTiles(prev => (prev.length === 0 ? cachedTiles : mergeTiles(prev, cachedTiles)))
    }

    // Request missing tiles
    if (missingKeys.length > 0) {
      const abortController = new AbortController()
      const requestSeq = isInteractionActive
        ? interactionEpochRef.current
        : requestSeqRef.current + 1
      if (!isInteractionActive) {
        requestSeqRef.current = requestSeq
      }
      const requestIsInteraction = isInteractionActive
      let rafId: number | null = null
      let rafScheduled = false
      const pendingTiles: TileBitmap[] = []
      const window =
        visibleTileWindow &&
        visibleTileWindow.maxCol >= visibleTileWindow.minCol &&
        visibleTileWindow.maxRow >= visibleTileWindow.minRow
          ? visibleTileWindow
          : null
      const expandedWindow = window
        ? {
            minCol: Math.max(0, window.minCol - (isInteractionActive ? 6 : 2)),
            maxCol: window.maxCol + (isInteractionActive ? 6 : 2),
            minRow: Math.max(0, window.minRow - (isInteractionActive ? 6 : 2)),
            maxRow: window.maxRow + (isInteractionActive ? 6 : 2),
            centerCol: window.centerCol,
            centerRow: window.centerRow
          }
        : null
      const visibleKeys: TileKey[] = []
      const adjacentKeys: TileKey[] = []
      const deferredKeys: TileKey[] = []

      for (const key of missingKeys) {
        if (!window) {
          visibleKeys.push(key)
          continue
        }
        if (isInWindow(key, window)) {
          visibleKeys.push(key)
          continue
        }
        if (expandedWindow && isInWindow(key, expandedWindow)) {
          adjacentKeys.push(key)
          continue
        }
        deferredKeys.push(key)
      }

      if (window) {
        visibleKeys.sort((a, b) => tileDistanceToCenter(a, window) - tileDistanceToCenter(b, window))
        adjacentKeys.sort((a, b) => tileDistanceToCenter(a, window) - tileDistanceToCenter(b, window))
        deferredKeys.sort((a, b) => tileDistanceToCenter(a, window) - tileDistanceToCenter(b, window))
      }

      const flushPendingTiles = () => {
        rafScheduled = false
        if (
          !mountedRef.current ||
          abortController.signal.aborted ||
          (requestIsInteraction
            ? (!interactionActiveRef.current || interactionEpochRef.current !== requestSeq)
            : requestSeqRef.current !== requestSeq) ||
          pendingTiles.length === 0
        ) {
          return
        }
        const next = pendingTiles.splice(0, pendingTiles.length)
        setTiles(prev => mergeTiles(prev, next))
      }

      const scheduleFlush = () => {
        if (rafScheduled) return
        rafScheduled = true
        rafId = requestAnimationFrame(flushPendingTiles)
      }

      const requestKey = (key: TileKey, priority: TilePriority) => {
        TileCoordinator.requestTile(key, priority)
          .then(tile => {
            if (
              !mountedRef.current ||
              abortController.signal.aborted ||
              (requestIsInteraction
                ? (!interactionActiveRef.current || interactionEpochRef.current !== requestSeq)
                : requestSeqRef.current !== requestSeq)
            ) {
              return
            }
            if (requestIsInteraction) {
              const currentScale = currentScaleRef.current
              if (Math.abs(tile.key.scale - currentScale) > INTERACTION_SCALE_ACCEPT_DISTANCE) {
                return
              }
            }
            pendingTiles.push(tile)
            scheduleFlush()
          })
          .catch(() => {
            // Silently handle cancellations and errors
          })
      }

      // Request visible-viewport tiles first, then adjacent, then full-page fill.
      // Keep background fill active even during interactions so zoom-out never
      // collapses to a viewport-only fallback bitmap.
      const visibleLimit = isInteractionActive
        ? Math.min(INTERACTION_VISIBLE_REQUEST_LIMIT, visibleKeys.length)
        : visibleKeys.length
      const adjacentLimit = isInteractionActive
        ? Math.min(INTERACTION_ADJACENT_REQUEST_LIMIT, adjacentKeys.length)
        : adjacentKeys.length
      visibleKeys.slice(0, visibleLimit).forEach((key) => requestKey(key, TilePriority.VISIBLE))
      adjacentKeys.slice(0, adjacentLimit).forEach((key) => requestKey(key, TilePriority.ADJACENT))
      const deferredPriority = isInteractionActive ? TilePriority.BACKGROUND : TilePriority.PRELOAD
      const deferredLimit = isInteractionActive
        ? Math.min(INTERACTION_DEFERRED_REQUEST_LIMIT, deferredKeys.length)
        : deferredKeys.length
      deferredKeys.slice(0, deferredLimit).forEach((key) => requestKey(key, deferredPriority))

      return () => {
        if (!requestIsInteraction) {
          abortController.abort()
        }
        if (rafId != null) cancelAnimationFrame(rafId)
      }
    }
  }, [
    pageIndex,
    pageWidth,
    pageHeight,
    scale,
    pageProxy,
    isVisible,
    version,
    isSameScale,
    mergeTiles,
    visibleTileWindow,
    isInteractionActive,
    isInWindow,
    tileDistanceToCenter
  ])

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      mountedRef.current = false
    }
  }, [])

  // Once all tiles for the current scale are present, drop fallback tiles
  useEffect(() => {
    if (tiles.length === 0) return
    const currentTiles = tiles.filter(tile => isSameScale(tile.key.scale, scale))
    if (currentTiles.length >= expectedTileCount && currentTiles.length !== tiles.length) {
      setTiles(currentTiles)
    }
  }, [tiles, scale, expectedTileCount, isSameScale])

  return {
    tiles,
    isComplete,
    expectedTileCount,
    refresh
  }
}
