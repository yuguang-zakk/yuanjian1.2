/**
 * TileGrid - Renders a grid of tiles for a PDF page
 *
 * Positions tiles absolutely within the page container.
 * Uses CSS transforms for smooth transitions between cached scales.
 */

import { memo, useLayoutEffect, useMemo, useRef } from 'react'
import type { TileBitmap } from '@/lib/tiles/types'
import { TILE_SIZE, DEVICE_PIXEL_RATIO } from '@/utils/constants'

const TILE_SCALE_EPSILON = 0.001

interface TileGridProps {
  /** Tiles to render */
  tiles: TileBitmap[]
  /** Current PDF scale */
  scale: number
  /** Page width at current scale */
  pageWidth: number
  /** Page height at current scale */
  pageHeight: number
  /** Keep fallback tiles visible while user is actively zooming/panning */
  isInteractionActive?: boolean
}

/**
 * Individual tile canvas that displays a rendered tile bitmap
 */
const TileCanvas = memo<{
  tile: TileBitmap
  scale: number
  hasExactReplacement: boolean
  isInteractionActive: boolean
}>(({ tile, scale, hasExactReplacement, isInteractionActive }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  // Calculate position and size
  const ratio = tile.key.scale > 0 ? scale / tile.key.scale : 1
  const x = tile.key.tileX * TILE_SIZE * ratio
  const y = tile.key.tileY * TILE_SIZE * ratio
  const displayWidth = tile.width * ratio
  const displayHeight = tile.height * ratio

  // Draw tile pixels once per tile bitmap update.
  // Do not redraw for every viewer-scale change; CSS width/height handles visual scaling.
  useLayoutEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return

    const ctx = canvas.getContext('2d')
    if (!ctx) return

    // Set canvas physical size to the tile's intrinsic bitmap size
    canvas.width = Math.ceil(tile.width * DEVICE_PIXEL_RATIO)
    canvas.height = Math.ceil(tile.height * DEVICE_PIXEL_RATIO)

    // Apply DPR transform deterministically
    ctx.setTransform(DEVICE_PIXEL_RATIO, 0, 0, DEVICE_PIXEL_RATIO, 0, 0)

    // Draw the tile bitmap to canvas
    ctx.drawImage(
      tile.canvas as HTMLCanvasElement,
      0,
      0,
      tile.canvas.width,
      tile.canvas.height,
      0,
      0,
      tile.width,
      tile.height
    )
  }, [tile])

  const isExactScale = Math.abs(tile.key.scale - scale) < TILE_SCALE_EPSILON
  const opacity = !isInteractionActive && !isExactScale && hasExactReplacement ? 0 : 1

  return (
    <canvas
      ref={canvasRef}
      data-tile-scale={tile.key.scale.toFixed(4)}
      style={{
        position: 'absolute',
        left: x,
        top: y,
        width: displayWidth,
        height: displayHeight,
        opacity,
        transition: 'opacity 120ms linear',
        // Ensure crisp rendering
        imageRendering: 'auto'
      }}
    />
  )
})

TileCanvas.displayName = 'TileCanvas'

export const TileGrid = memo<TileGridProps>(({
  tiles,
  scale,
  pageWidth,
  pageHeight,
  isInteractionActive = false
}) => {
  const exactTileCoords = useMemo(() => {
    const coords = new Set<string>()
    for (const tile of tiles) {
      if (Math.abs(tile.key.scale - scale) < TILE_SCALE_EPSILON) {
        coords.add(`${tile.key.tileX}:${tile.key.tileY}`)
      }
    }
    return coords
  }, [tiles, scale])

  return (
    <div
      className="tile-grid"
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        width: pageWidth,
        height: pageHeight,
        overflow: 'hidden',
        // Keep tiles above the fallback bitmap but below text/annotations.
        zIndex: 2,
        pointerEvents: 'none'
      }}
    >
      {tiles.map(tile => (
        <TileCanvas
          key={`${tile.key.pageIndex}-${tile.key.scale.toFixed(4)}-${tile.key.tileX}-${tile.key.tileY}`}
          tile={tile}
          scale={scale}
          hasExactReplacement={exactTileCoords.has(`${tile.key.tileX}:${tile.key.tileY}`)}
          isInteractionActive={isInteractionActive}
        />
      ))}
    </div>
  )
})

TileGrid.displayName = 'TileGrid'
