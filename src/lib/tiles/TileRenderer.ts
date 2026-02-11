/**
 * TileRenderer - Direct pdf.js tile rendering
 *
 * Renders individual tiles from PDF pages using pdf.js directly,
 * bypassing react-pdf for the canvas layer.
 */

import type { PDFPageProxy } from 'pdfjs-dist'
import type { TileKey, TileBitmap } from './types'
import { getTileDimensions } from './types'
import { CanvasPool } from './CanvasPool'
import { TILE_SIZE, DEVICE_PIXEL_RATIO } from '@/utils/constants'

/**
 * Render a single tile from a PDF page
 *
 * @param pageProxy - The pdf.js page proxy object
 * @param key - Tile key identifying position and scale
 * @param signal - AbortSignal for cancellation
 * @returns Promise resolving to the rendered tile bitmap
 */
export async function renderTile(
  pageProxy: PDFPageProxy,
  key: TileKey,
  signal?: AbortSignal
): Promise<TileBitmap> {
  // Get viewport at the target scale
  const viewport = pageProxy.getViewport({ scale: key.scale })
  const pageWidth = viewport.width
  const pageHeight = viewport.height

  // Calculate tile dimensions (may be smaller at edges)
  const { width, height, x, y } = getTileDimensions(
    key.tileX,
    key.tileY,
    TILE_SIZE,
    pageWidth,
    pageHeight
  )

  // Check for cancellation before heavy work
  if (signal?.aborted) {
    throw new DOMException('Tile render aborted', 'AbortError')
  }

  // Physical pixel dimensions (accounting for device pixel ratio)
  const physicalWidth = Math.ceil(width * DEVICE_PIXEL_RATIO)
  const physicalHeight = Math.ceil(height * DEVICE_PIXEL_RATIO)

  // Acquire a canvas from the pool
  const canvas = CanvasPool.acquire(physicalWidth, physicalHeight)

  // Set actual dimensions (pool may return larger canvas)
  canvas.width = physicalWidth
  canvas.height = physicalHeight

  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null
  if (!ctx) {
    CanvasPool.release(canvas)
    throw new Error('Failed to get 2D context for tile rendering')
  }

  // Create a viewport for this specific tile
  // We offset the viewport to render only the tile region
  const tileViewport = pageProxy.getViewport({
    scale: key.scale * DEVICE_PIXEL_RATIO,
    offsetX: -x * DEVICE_PIXEL_RATIO,
    offsetY: -y * DEVICE_PIXEL_RATIO
  })

  // Check for cancellation before render
  if (signal?.aborted) {
    CanvasPool.release(canvas)
    throw new DOMException('Tile render aborted', 'AbortError')
  }

  // Render the page to the canvas
  const renderTask = pageProxy.render({
    canvasContext: ctx as CanvasRenderingContext2D,
    viewport: tileViewport,
    // Background is transparent by default
  })

  // Handle cancellation during render
  if (signal) {
    const abortHandler = () => {
      renderTask.cancel()
    }
    signal.addEventListener('abort', abortHandler, { once: true })

    try {
      await renderTask.promise
    } catch (error: unknown) {
      if (signal.aborted || (error instanceof Error && error.message?.includes('cancelled'))) {
        CanvasPool.release(canvas)
        throw new DOMException('Tile render aborted', 'AbortError')
      }
      throw error
    } finally {
      signal.removeEventListener('abort', abortHandler)
    }
  } else {
    await renderTask.promise
  }

  // Calculate memory size (RGBA = 4 bytes per pixel)
  const byteSize = physicalWidth * physicalHeight * 4

  return {
    key,
    canvas,
    width,
    height,
    lastAccessed: Date.now(),
    byteSize
  }
}

/**
 * Render all tiles for a page at a specific scale
 *
 * @param pageProxy - The pdf.js page proxy object
 * @param pageIndex - 0-based page index
 * @param scale - Target scale
 * @param signal - AbortSignal for cancellation
 * @param onTileComplete - Callback for each completed tile (for progressive display)
 * @returns Promise resolving to array of rendered tiles
 */
export async function renderPageTiles(
  pageProxy: PDFPageProxy,
  pageIndex: number,
  scale: number,
  signal?: AbortSignal,
  onTileComplete?: (tile: TileBitmap) => void
): Promise<TileBitmap[]> {
  const viewport = pageProxy.getViewport({ scale })
  const pageWidth = viewport.width
  const pageHeight = viewport.height

  const cols = Math.ceil(pageWidth / TILE_SIZE)
  const rows = Math.ceil(pageHeight / TILE_SIZE)

  const tiles: TileBitmap[] = []
  const renderPromises: Promise<void>[] = []

  // Render tiles in row-major order (top-left to bottom-right)
  for (let tileY = 0; tileY < rows; tileY++) {
    for (let tileX = 0; tileX < cols; tileX++) {
      if (signal?.aborted) {
        throw new DOMException('Page render aborted', 'AbortError')
      }

      const key: TileKey = { pageIndex, scale, tileX, tileY }

      const promise = renderTile(pageProxy, key, signal)
        .then(tile => {
          tiles.push(tile)
          onTileComplete?.(tile)
        })

      renderPromises.push(promise)
    }
  }

  await Promise.all(renderPromises)
  return tiles
}

/**
 * Calculate the number of tiles needed for a page at a given scale
 */
export function getTileCount(pageWidth: number, pageHeight: number, scale: number): number {
  const scaledWidth = pageWidth * scale
  const scaledHeight = pageHeight * scale
  const cols = Math.ceil(scaledWidth / TILE_SIZE)
  const rows = Math.ceil(scaledHeight / TILE_SIZE)
  return cols * rows
}

/**
 * Get all tile keys needed for a page at a given scale
 */
export function getPageTileKeys(
  pageIndex: number,
  pageWidth: number,
  pageHeight: number,
  scale: number
): TileKey[] {
  const scaledWidth = pageWidth * scale
  const scaledHeight = pageHeight * scale
  const cols = Math.ceil(scaledWidth / TILE_SIZE)
  const rows = Math.ceil(scaledHeight / TILE_SIZE)

  const keys: TileKey[] = []
  for (let tileY = 0; tileY < rows; tileY++) {
    for (let tileX = 0; tileX < cols; tileX++) {
      keys.push({ pageIndex, scale, tileX, tileY })
    }
  }
  return keys
}
