/**
 * TiledPage - Tile-based page renderer
 *
 * Replaces PageWrapper with tile-based rendering for flash-free zoom.
 * Keeps react-pdf's text layer while using direct pdf.js for canvas rendering.
 */

import React, { memo, useMemo, useRef, useCallback, useEffect, useLayoutEffect, useState } from 'react'
import { Page } from 'react-pdf'
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import { AnnotationCanvas } from './AnnotationCanvas'
import { CommentLayer } from './CommentLayer'
import { TileGrid } from './TileGrid'
import { useTileManager, type VisibleTileWindow } from '@/hooks/useTileManager'
import type { Annotation, Stroke, Point, Tool, PdfComment, TextBoxAnnotationUpdates } from '@/types'
import type { HighlightRect } from '@/utils/coordinateTransform'
import { useTextSelection } from '@/hooks/useTextSelection'
import { TextAnnotationLayer } from './TextAnnotationLayer'
import {
  INTERACTION_TILE_SCALE_RATIO,
  INTERACTION_TILE_SCALE_STEP,
  INTERACTION_TILE_VIEW_MARGIN_TILES,
  MIN_SCALE,
  MAX_SCALE,
  TILE_SIZE,
  DEVICE_PIXEL_RATIO
} from '@/utils/constants'
import './PDFViewer.css'

const TILE_SCALE_EPSILON = 0.001
const toTileCoordKey = (tileX: number, tileY: number) => `${tileX}:${tileY}`
const TILE_SKEWPORT_RATIO = 0.75
const TILE_SKEWPORT_MIN_TILES = 4
const TILE_SKEWPORT_MAX_TILES = 20
const TILE_IDLE_MARGIN_RATIO = 0.35
const INTERACTION_SCALE_SAMPLE_EPSILON = INTERACTION_TILE_SCALE_STEP * 0.5
const INTERACTION_SCALE_SAMPLE_INTERVAL_MS = 80
const INTERACTION_SCALE_FORCE_UPDATE_STEP = 0.08
const INTERACTION_WINDOW_TRACK_INTERVAL_MS = 50
const INTERACTION_LOD_STEP = 0.2
const INTERACTION_LOD_FORCE_RATIO_DELTA = 0.2
const PREVIEW_SCALE = 0.12
const INTERACTION_TILE_READY_DISTANCE = 0.35

interface TiledPageProps {
  pageNumber: number
  pdfDocument: PDFDocumentProxy
  pdfScale: number
  cssScale: number
  pageWidth: number  // Native width (unscaled)
  pageHeight: number // Native height (unscaled)
  style: React.CSSProperties
  annotations: Annotation[]
  highlights: HighlightRect[]
  comments: PdfComment[]
  activeStroke: Stroke | null
  tool: Tool
  isZooming: boolean
  isResizing: boolean
  onStartStroke: (pageNumber: number, point: Point) => void
  onContinueStroke: (point: Point) => void
  onEndStroke: () => void
  onEraseAt: (pageNumber: number, point: Point) => void
  onAddHighlight: (pageNumber: number, rects: HighlightRect[]) => void
  onOpenComment: (commentId: string, options?: { mode?: 'view' | 'edit' }) => void
  onOpenCommentStyle: (commentId: string) => void
  activeCommentId: string | null
  commentMode: 'view' | 'edit'
  commentPopoverMaxWidth: number
  commentPopoverMaxHeight: number
  onCloseComment: () => void
  onUpdateCommentSnapshot: (commentId: string, snapshot: unknown | null, text: string) => void
  onCommentModeChange: (mode: 'view' | 'edit') => void
  selectedAnnotationId: string | null
  viewOnly: boolean
  onCreateTextAnnotation: (pageNumber: number, point: Point) => string | null
  onSelectAnnotation: (annotationId: string | null) => void
  onMoveAnnotation: (annotationId: string, delta: Point) => void
  onUpdateTextAnnotation: (
    annotationId: string,
    updates: TextBoxAnnotationUpdates
  ) => void
}

export const TiledPage = memo<TiledPageProps>(
  ({
    pageNumber,
    pdfDocument,
    pdfScale,
    cssScale,
    pageWidth: nativePageWidth,
    pageHeight: nativePageHeight,
    style,
    annotations,
    highlights,
    comments,
    activeStroke,
    tool,
    isZooming,
    isResizing: _isResizing,
    onStartStroke,
    onContinueStroke,
    onEndStroke,
    onEraseAt,
    onAddHighlight,
    onOpenComment,
    onOpenCommentStyle,
    activeCommentId,
    commentMode,
    commentPopoverMaxWidth,
    commentPopoverMaxHeight,
    onCloseComment,
    onUpdateCommentSnapshot,
    onCommentModeChange,
    selectedAnnotationId,
    viewOnly,
    onCreateTextAnnotation,
    onSelectAnnotation,
    onMoveAnnotation,
    onUpdateTextAnnotation
  }) => {
    const pageIndex = pageNumber - 1
    const scaledPageWidth = nativePageWidth * pdfScale
    const scaledPageHeight = nativePageHeight * pdfScale

    const containerRef = useRef<HTMLDivElement>(null)
    const previewCanvasRef = useRef<HTMLCanvasElement>(null)
    const visibleTileWindowRef = useRef<VisibleTileWindow | null>(null)
    const [pageProxy, setPageProxy] = useState<PDFPageProxy | null>(null)
    const [visibleTileWindow, setVisibleTileWindow] = useState<VisibleTileWindow | null>(null)
    const [tilesReadyForDisplay, setTilesReadyForDisplay] = useState(false)
    const [previewReady, setPreviewReady] = useState(false)
    const [interactionVisualScale, setInteractionVisualScale] = useState(pdfScale)
    const interactionScaleSampleAtRef = useRef(0)

    useEffect(() => {
      if (!isZooming || !visibleTileWindow) {
        setInteractionVisualScale(pdfScale)
        interactionScaleSampleAtRef.current = 0
        return
      }
      let rafId: number | null = null
      const sample = () => {
        rafId = null
        const container = containerRef.current
        const zoomLayer = container?.closest('.zoom-layer') as HTMLElement | null
        const ratioVar = zoomLayer?.style.getPropertyValue('--zoom-scale').trim() ?? ''
        const ratioParsed = Number.parseFloat(ratioVar)
        const ratio = Number.isFinite(ratioParsed) && ratioParsed > 0 ? ratioParsed : 1
        const nextScale = Math.min(Math.max(pdfScale * ratio, MIN_SCALE), MAX_SCALE)
        setInteractionVisualScale((prev) => (
          (() => {
            const delta = Math.abs(prev - nextScale)
            if (delta < INTERACTION_SCALE_SAMPLE_EPSILON) return prev
            const relativeDelta = delta / Math.max(prev, 0.0001)
            const now = performance.now()
            const forceUpdate =
              delta >= INTERACTION_SCALE_FORCE_UPDATE_STEP ||
              relativeDelta >= INTERACTION_LOD_FORCE_RATIO_DELTA
            const intervalElapsed =
              now - interactionScaleSampleAtRef.current >= INTERACTION_SCALE_SAMPLE_INTERVAL_MS
            if (!forceUpdate && !intervalElapsed) return prev
            interactionScaleSampleAtRef.current = now
            return nextScale
          })()
        ))
        rafId = requestAnimationFrame(sample)
      }
      rafId = requestAnimationFrame(sample)
      return () => {
        if (rafId != null) cancelAnimationFrame(rafId)
      }
    }, [isZooming, pdfScale, visibleTileWindow])

    const tileRenderScale = useMemo(() => {
      if (!isZooming) return pdfScale
      const sourceScale = Number.isFinite(interactionVisualScale) && interactionVisualScale > 0
        ? interactionVisualScale
        : pdfScale
      const scaled = sourceScale * INTERACTION_TILE_SCALE_RATIO
      return Math.min(Math.max(scaled, MIN_SCALE), MAX_SCALE)
    }, [interactionVisualScale, isZooming, pdfScale])

    // Get the PDF page proxy for tile rendering
    useEffect(() => {
      let mounted = true
      pdfDocument.getPage(pageNumber).then(proxy => {
        if (mounted) {
          setPageProxy(proxy)
        }
      })
      return () => {
        mounted = false
      }
    }, [pdfDocument, pageNumber])

    useEffect(() => {
      if (!pageProxy) return
      const canvas = previewCanvasRef.current
      if (!canvas) return
      let cancelled = false
      setPreviewReady(false)
      const viewport = pageProxy.getViewport({ scale: PREVIEW_SCALE * DEVICE_PIXEL_RATIO })
      const width = Math.max(1, Math.ceil(viewport.width))
      const height = Math.max(1, Math.ceil(viewport.height))
      if (canvas.width !== width) canvas.width = width
      if (canvas.height !== height) canvas.height = height
      const ctx = canvas.getContext('2d', { alpha: false })
      if (!ctx) return
      const renderTask = pageProxy.render({
        canvasContext: ctx,
        viewport
      })
      renderTask.promise.then(() => {
        if (!cancelled) setPreviewReady(true)
      }).catch((error: unknown) => {
        if (cancelled) return
        const message = error instanceof Error ? error.message : String(error ?? '')
        if (message.includes('cancelled') || message.includes('AbortException')) return
        console.warn(`Preview render error on page ${pageNumber}:`, error)
      })
      return () => {
        cancelled = true
        try {
          renderTask.cancel()
        } catch {}
      }
    }, [pageProxy, pageNumber])

    useLayoutEffect(() => {
      const container = containerRef.current
      if (!container) return
      const outer = container.closest('.virtualized-list') as HTMLElement | null
      if (!outer) return

      let rafId: number | null = null
      let settleRafId: number | null = null
      let trackingRafId: number | null = null

      const setWindow = (next: VisibleTileWindow | null) => {
        const prev = visibleTileWindowRef.current
        const unchanged =
          prev === next ||
          (!!prev &&
            !!next &&
            prev.minCol === next.minCol &&
            prev.maxCol === next.maxCol &&
            prev.minRow === next.minRow &&
            prev.maxRow === next.maxRow &&
            prev.centerCol === next.centerCol &&
            prev.centerRow === next.centerRow)
        if (unchanged) return
        visibleTileWindowRef.current = next
        setVisibleTileWindow(next)
      }

      const updateWindow = () => {
        rafId = null
        const pageRect = container.getBoundingClientRect()
        const viewportRect = outer.getBoundingClientRect()
        const ratioFromLayout =
          scaledPageWidth > 0 && Number.isFinite(scaledPageWidth)
            ? pageRect.width / scaledPageWidth
            : 1
        const visualRatio =
          Number.isFinite(ratioFromLayout) && ratioFromLayout > 0.01
            ? ratioFromLayout
            : 1

        // getBoundingClientRect() is in transformed screen-space. Convert back
        // to page-space so tile window expansion tracks zoom-out reveal correctly.
        const left = Math.max(0, (viewportRect.left - pageRect.left) / visualRatio)
        const right = Math.min(scaledPageWidth, (viewportRect.right - pageRect.left) / visualRatio)
        const top = Math.max(0, (viewportRect.top - pageRect.top) / visualRatio)
        const bottom = Math.min(scaledPageHeight, (viewportRect.bottom - pageRect.top) / visualRatio)

        if (
          right <= left ||
          bottom <= top ||
          scaledPageWidth <= 0 ||
          scaledPageHeight <= 0
        ) {
          setWindow(null)
          return
        }

        const cols = Math.max(1, Math.ceil(scaledPageWidth / TILE_SIZE))
        const rows = Math.max(1, Math.ceil(scaledPageHeight / TILE_SIZE))
        const visibleCols = Math.max(1, Math.ceil((right - left) / TILE_SIZE))
        const visibleRows = Math.max(1, Math.ceil((bottom - top) / TILE_SIZE))
        const skewCols = isZooming
          ? Math.min(
            TILE_SKEWPORT_MAX_TILES,
            Math.max(TILE_SKEWPORT_MIN_TILES, Math.ceil(visibleCols * TILE_SKEWPORT_RATIO))
          )
          : Math.max(1, Math.ceil(visibleCols * TILE_IDLE_MARGIN_RATIO))
        const skewRows = isZooming
          ? Math.min(
            TILE_SKEWPORT_MAX_TILES,
            Math.max(TILE_SKEWPORT_MIN_TILES, Math.ceil(visibleRows * TILE_SKEWPORT_RATIO))
          )
          : Math.max(1, Math.ceil(visibleRows * TILE_IDLE_MARGIN_RATIO))
        const marginCols = Math.max(INTERACTION_TILE_VIEW_MARGIN_TILES, skewCols)
        const marginRows = Math.max(INTERACTION_TILE_VIEW_MARGIN_TILES, skewRows)

        const minCol = Math.max(0, Math.floor(left / TILE_SIZE) - Math.ceil(marginCols))
        const maxCol = Math.min(cols - 1, Math.floor(right / TILE_SIZE) + Math.ceil(marginCols))
        const minRow = Math.max(0, Math.floor(top / TILE_SIZE) - Math.ceil(marginRows))
        const maxRow = Math.min(rows - 1, Math.floor(bottom / TILE_SIZE) + Math.ceil(marginRows))
        const centerCol = Math.min(cols - 1, Math.max(0, Math.floor((left + right) / (2 * TILE_SIZE))))
        const centerRow = Math.min(rows - 1, Math.max(0, Math.floor((top + bottom) / (2 * TILE_SIZE))))

        setWindow({ minCol, maxCol, minRow, maxRow, centerCol, centerRow })
      }

      const queueWindowUpdate = () => {
        if (rafId != null) return
        rafId = requestAnimationFrame(updateWindow)
      }

      // Compute the visible window immediately in layout phase so we don't
      // evaluate tile readiness against stale viewport geometry for one frame.
      updateWindow()
      // Keep follow-up window updates bounded, but allow more catch-up frames
      // during active zoom so tile requests can cover the expanded viewport.
      let settleFrames = isZooming ? 10 : 12
      let lastTrackTs = 0
      const settleTick = () => {
        updateWindow()
        settleFrames -= 1
        if (settleFrames <= 0) {
          settleRafId = null
          return
        }
        settleRafId = requestAnimationFrame(settleTick)
      }
      settleRafId = requestAnimationFrame(settleTick)
      const trackWindowWhileZooming = () => {
        trackingRafId = null
        if (!isZooming) return
        const now = performance.now()
        if (now - lastTrackTs >= INTERACTION_WINDOW_TRACK_INTERVAL_MS) {
          updateWindow()
          lastTrackTs = now
        }
        trackingRafId = requestAnimationFrame(trackWindowWhileZooming)
      }
      if (isZooming) {
        trackingRafId = requestAnimationFrame(trackWindowWhileZooming)
      }
      outer.addEventListener('scroll', queueWindowUpdate, { passive: true })
      window.addEventListener('resize', queueWindowUpdate)
      const observer = new ResizeObserver(queueWindowUpdate)
      observer.observe(container)
      observer.observe(outer)

      return () => {
        outer.removeEventListener('scroll', queueWindowUpdate)
        window.removeEventListener('resize', queueWindowUpdate)
        observer.disconnect()
        if (rafId != null) cancelAnimationFrame(rafId)
        if (settleRafId != null) cancelAnimationFrame(settleRafId)
        if (trackingRafId != null) cancelAnimationFrame(trackingRafId)
      }
    }, [isZooming, scaledPageWidth, scaledPageHeight])

    // Manage tiles for this page
    const { tiles, isComplete } = useTileManager({
      pageIndex,
      pageWidth: nativePageWidth,
      pageHeight: nativePageHeight,
      scale: tileRenderScale,
      pageProxy,
      isVisible: visibleTileWindow != null,
      visibleTileWindow,
      isInteractionActive: isZooming
    })

    // "isComplete" means full-page tile coverage, which can lag during zoom.
    // For snapshot release readiness we only need the currently visible window.
    const exactScaleTileCoords = useMemo(() => {
      const coords = new Set<string>()
      for (const tile of tiles) {
        if (Math.abs(tile.key.scale - tileRenderScale) > TILE_SCALE_EPSILON) continue
        coords.add(toTileCoordKey(tile.key.tileX, tile.key.tileY))
      }
      return coords
    }, [tileRenderScale, tiles])

    const interactionScaleTileCoords = useMemo(() => {
      if (!isZooming) return exactScaleTileCoords
      const coords = new Set<string>()
      for (const tile of tiles) {
        if (Math.abs(tile.key.scale - tileRenderScale) > INTERACTION_TILE_READY_DISTANCE) continue
        coords.add(toTileCoordKey(tile.key.tileX, tile.key.tileY))
      }
      return coords
    }, [exactScaleTileCoords, isZooming, tileRenderScale, tiles])

    const visibleTilesComplete = useMemo(() => {
      if (!visibleTileWindow) return isComplete
      if (exactScaleTileCoords.size === 0) return false

      const minCol = Math.max(0, visibleTileWindow.minCol)
      const maxCol = Math.max(minCol, visibleTileWindow.maxCol)
      const minRow = Math.max(0, visibleTileWindow.minRow)
      const maxRow = Math.max(minRow, visibleTileWindow.maxRow)

      for (let row = minRow; row <= maxRow; row += 1) {
        for (let col = minCol; col <= maxCol; col += 1) {
          if (!exactScaleTileCoords.has(toTileCoordKey(col, row))) {
            return false
          }
        }
      }
      return true
    }, [exactScaleTileCoords, isComplete, visibleTileWindow])

    const centerTileReady = useMemo(() => {
      if (!visibleTileWindow) return isComplete
      const readyCoords = isZooming ? interactionScaleTileCoords : exactScaleTileCoords
      if (readyCoords.size === 0) return false
      const cCol = Math.max(0, visibleTileWindow.centerCol)
      const cRow = Math.max(0, visibleTileWindow.centerRow)
      if (readyCoords.has(toTileCoordKey(cCol, cRow))) return true
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          if (dx === 0 && dy === 0) continue
          if (readyCoords.has(toTileCoordKey(cCol + dx, cRow + dy))) {
            return true
          }
        }
      }
      return false
    }, [exactScaleTileCoords, interactionScaleTileCoords, isComplete, isZooming, visibleTileWindow])

    useEffect(() => {
      let rafId: number | null = null
      if (!visibleTilesComplete) {
        setTilesReadyForDisplay(false)
        return () => {}
      }
      // Keep fallback visible through the frame where exact-scale tile canvases mount.
      rafId = requestAnimationFrame(() => {
        setTilesReadyForDisplay(true)
      })
      return () => {
        if (rafId != null) cancelAnimationFrame(rafId)
      }
    }, [visibleTilesComplete, pdfScale])
    // Keep react-pdf fallback visible if current-scale tiles are temporarily missing.
    const displayTilesReady = tilesReadyForDisplay && exactScaleTileCoords.size > 0

    const canvasSize = useMemo(
      () => ({
        width: scaledPageWidth,
        height: scaledPageHeight
      }),
      [scaledPageWidth, scaledPageHeight]
    )

    const handleHighlight = useCallback(
      (rects: HighlightRect[]) => {
        onAddHighlight(pageNumber, rects)
      },
      [onAddHighlight, pageNumber]
    )

    // Capture native text selection on this page when tool is 'highlighter'
    useTextSelection(
      containerRef,
      pdfScale,
      cssScale,
      handleHighlight,
      tool === 'highlighter' && !viewOnly
    )

    const handleContainerMouseDown = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
      if (tool !== 'text' || viewOnly) return
      if (!containerRef.current) return
      const target = event.target as HTMLElement | null
      if (target?.closest('.text-annotation-item')) return
      if (target?.closest('.comment-anchor') || target?.closest('.comment-popover')) return
      const rect = containerRef.current.getBoundingClientRect()
      const point = {
        x: Math.max(0, (event.clientX - rect.left) / Math.max(pdfScale, 0.0001)),
        y: Math.max(0, (event.clientY - rect.top) / Math.max(pdfScale, 0.0001))
      }
      const id = onCreateTextAnnotation(pageNumber, point)
      if (id) {
        onSelectAnnotation(id)
      }
      event.preventDefault()
      event.stopPropagation()
    }, [onCreateTextAnnotation, onSelectAnnotation, pageNumber, pdfScale, tool, viewOnly])

    const handleTextLayerError = useCallback((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error ?? '')
      if (message.includes('TextLayer task cancelled') || message.includes('AbortException')) {
        return
      }
      console.warn(`Text layer render error on page ${pageNumber}:`, error)
    }, [pageNumber])

    const handleGetTextError = useCallback((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error ?? '')
      if (message.includes('TextLayer task cancelled') || message.includes('AbortException')) {
        return
      }
      console.warn(`Text content fetch error on page ${pageNumber}:`, error)
    }, [pageNumber])

    return (
      <div className="page-wrapper" style={style}>
        <div
          className="page-container"
          ref={containerRef}
          data-page-number={pageNumber}
          data-scale={Math.round(pdfScale * 100) / 100}
          data-tile-render-scale={Math.round(tileRenderScale * 1000) / 1000}
          data-zooming={isZooming}
          data-tiles-complete={displayTilesReady ? 'true' : 'false'}
          data-tiles-center-ready={centerTileReady ? 'true' : 'false'}
          data-preview-ready={previewReady ? 'true' : 'false'}
          // Tiled pages do not have a full-page backup bitmap like PageWrapper.
          // Keep this false so snapshot release doesn't unlock on partial tile coverage.
          data-has-backup="false"
          style={{
            width: scaledPageWidth,
            height: scaledPageHeight
          }}
          onMouseDown={handleContainerMouseDown}
        >
          {/* Layer -1: low-res preview canvas (fills gaps during zoom-out) */}
          <canvas
            ref={previewCanvasRef}
            className="page-preview-canvas"
            aria-hidden="true"
          />

          {/* Layer 0: Tile-based canvas rendering */}
          <TileGrid
            tiles={tiles}
            scale={pdfScale}
            pageWidth={scaledPageWidth}
            pageHeight={scaledPageHeight}
            isInteractionActive={isZooming}
          />

          {/* Layer 1: Text layer from react-pdf
              We still render the canvas but hide it via CSS since react-pdf doesn't
              support text-only mode. The tile grid provides the visual rendering. */}
          <Page
            pageNumber={pageNumber}
            pdf={pdfDocument}
            width={scaledPageWidth}
            renderTextLayer={true}
            renderAnnotationLayer={false}
            className={`pdf-page pdf-page-tiles-mode${displayTilesReady ? ' tiles-ready' : ''}`}
            loading={null}
            error={<div className="page-error">Error loading page {pageNumber}</div>}
            onGetTextError={handleGetTextError}
            onRenderTextLayerError={handleTextLayerError}
          />

          {/* Layer 2: Annotation Canvas (Glass Layer) */}
          <AnnotationCanvas
            pageNumber={pageNumber}
            width={canvasSize.width}
            height={canvasSize.height}
            pdfScale={pdfScale}
            cssScale={cssScale}
            highlights={highlights}
            annotations={annotations}
            activeStroke={activeStroke}
            tool={tool}
            onStartStroke={onStartStroke}
            onContinueStroke={onContinueStroke}
            onEndStroke={onEndStroke}
            onEraseAt={onEraseAt}
          />

          <TextAnnotationLayer
            annotations={annotations}
            pdfScale={pdfScale}
            tool={tool}
            viewOnly={viewOnly}
            selectedAnnotationId={selectedAnnotationId}
            onSelectAnnotation={onSelectAnnotation}
            onMoveAnnotation={onMoveAnnotation}
            onUpdateTextAnnotation={onUpdateTextAnnotation}
          />

          <CommentLayer
            comments={comments}
            pdfScale={pdfScale}
            activeCommentId={activeCommentId}
            commentMode={commentMode}
            commentPopoverMaxWidth={commentPopoverMaxWidth}
            commentPopoverMaxHeight={commentPopoverMaxHeight}
            onOpenComment={onOpenComment}
            onOpenCommentStyle={onOpenCommentStyle}
            onCloseComment={onCloseComment}
            onUpdateCommentSnapshot={onUpdateCommentSnapshot}
            onCommentModeChange={onCommentModeChange}
          />
        </div>
      </div>
    )
  },
  (prevProps, nextProps) => {
    // Custom comparison for performance
    return (
      prevProps.pageNumber === nextProps.pageNumber &&
      prevProps.pdfScale === nextProps.pdfScale &&
      prevProps.cssScale === nextProps.cssScale &&
      prevProps.pageWidth === nextProps.pageWidth &&
      prevProps.pageHeight === nextProps.pageHeight &&
      prevProps.style === nextProps.style &&
      prevProps.annotations === nextProps.annotations &&
      prevProps.highlights === nextProps.highlights &&
      prevProps.comments === nextProps.comments &&
      prevProps.activeStroke === nextProps.activeStroke &&
      prevProps.tool === nextProps.tool &&
      prevProps.isZooming === nextProps.isZooming &&
      prevProps.activeCommentId === nextProps.activeCommentId &&
      prevProps.commentMode === nextProps.commentMode &&
      prevProps.commentPopoverMaxWidth === nextProps.commentPopoverMaxWidth &&
      prevProps.commentPopoverMaxHeight === nextProps.commentPopoverMaxHeight &&
      prevProps.selectedAnnotationId === nextProps.selectedAnnotationId &&
      prevProps.viewOnly === nextProps.viewOnly
    )
  }
)

TiledPage.displayName = 'TiledPage'
