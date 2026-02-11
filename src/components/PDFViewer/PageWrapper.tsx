import React, { memo, useMemo, useRef, useCallback, useLayoutEffect, useState, useEffect } from 'react'
import { Page } from 'react-pdf'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { AnnotationCanvas } from './AnnotationCanvas'
import { CommentLayer } from './CommentLayer'
import { TextAnnotationLayer } from './TextAnnotationLayer'
import type { Annotation, Stroke, Point, Tool, PdfComment, TextBoxAnnotationUpdates } from '@/types'
import { DEVICE_PIXEL_RATIO } from '@/utils/constants'
import './PDFViewer.css'
import type { HighlightRect } from '@/utils/coordinateTransform'
import { useTextSelection } from '@/hooks/useTextSelection'
import { getPageSnapshot, setPageSnapshot, type PageSnapshot } from '@/lib/pdf/PageSnapshotCache'

interface PageWrapperProps {
  pageNumber: number
  pdfDocument: PDFDocumentProxy
  pdfScale: number
  cssScale: number
  pageWidth: number
  pageHeight: number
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

export const PageWrapper = memo<PageWrapperProps>(
  ({
    pageNumber,
    pdfDocument,
    pdfScale,
    cssScale,
    pageWidth: basePageWidth,
    pageHeight: basePageHeight,
    style,
    annotations,
    highlights,
    comments,
    activeStroke,
    tool,
    isZooming,
    isResizing,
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
    const scaledPageWidth = basePageWidth * pdfScale
    const scaledPageHeight = basePageHeight * pdfScale

    const canvasSize = useMemo(
      () => ({
        width: scaledPageWidth,
        height: scaledPageHeight
      }),
      [scaledPageWidth, scaledPageHeight]
    )

    const containerRef = useRef<HTMLDivElement>(null)
    const pdfCanvasRef = useRef<HTMLCanvasElement | null>(null)
    const backupCanvasRef = useRef<HTMLCanvasElement | null>(null)
    const backupCanvasAltRef = useRef<HTMLCanvasElement | null>(null)
    const hasBackupRef = useRef(false)
    const [hasBackup, setHasBackup] = useState(false)
    const [activeBackupIndex, setActiveBackupIndex] = useState(0)
    const activeBackupIndexRef = useRef(0)
    const [renderReady, setRenderReady] = useState(false)
    const renderReadyRef = useRef(false)
    const expectedRenderSizeRef = useRef({ width: 0, height: 0 })
    const isResizingRef = useRef(isResizing)
    const isZoomingRef = useRef(isZooming)
    const lastSizeChangeRef = useRef(0)
    const lastZoomEndRef = useRef(0)
    const hideTimeoutRef = useRef<number | null>(null)
    const pendingSwapRef = useRef(false)
    const documentKey = useMemo(() => {
      return pdfDocument.fingerprints?.[0] ?? 'doc'
    }, [pdfDocument])
    const snapshotKey = useMemo(
      () => `${documentKey}-${pageNumber}`,
      [documentKey, pageNumber]
    )
    const ALWAYS_SHOW_BACKUP = true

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

    const setActiveBackup = useCallback((index: number) => {
      activeBackupIndexRef.current = index
      setActiveBackupIndex(index)
    }, [])

    const getBackupCanvas = useCallback((index: number) => {
      return index === 0 ? backupCanvasRef.current : backupCanvasAltRef.current
    }, [])

    const drawSnapshotToBackup = useCallback((snapshot: PageSnapshot) => {
      const targetIndex = hasBackupRef.current ? (activeBackupIndexRef.current === 0 ? 1 : 0) : 0
      const backup = getBackupCanvas(targetIndex)
      if (!backup) return
      const ctx = backup.getContext('2d')
      if (!ctx) return
      backup.width = snapshot.width
      backup.height = snapshot.height
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.clearRect(0, 0, backup.width, backup.height)
      ctx.drawImage(snapshot.canvas, 0, 0)
      hasBackupRef.current = true
      // Keep DOM attribute in sync immediately to prevent the react-pdf canvas
      // from flashing on while the backup is already visible via imperative styles.
      if (containerRef.current) {
        containerRef.current.dataset.hasBackup = 'true'
      }
      setHasBackup(true)
      setActiveBackup(targetIndex)
    }, [getBackupCanvas, setActiveBackup])

    const commitBackupFromSource = useCallback(() => {
      const source = pdfCanvasRef.current
      if (!source || source.width === 0) return
      const targetIndex = hasBackupRef.current ? (activeBackupIndexRef.current === 0 ? 1 : 0) : 0
      const backup = getBackupCanvas(targetIndex)
      if (!backup) return
      backup.width = source.width
      backup.height = source.height
      const ctx = backup.getContext('2d')
      if (!ctx) return
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.clearRect(0, 0, backup.width, backup.height)
      ctx.drawImage(source, 0, 0)
      hasBackupRef.current = true
      if (containerRef.current) {
        containerRef.current.dataset.hasBackup = 'true'
      }
      setPageSnapshot(snapshotKey, source)
      setHasBackup(true)
      setActiveBackup(targetIndex)
    }, [getBackupCanvas, setActiveBackup, snapshotKey])

    useLayoutEffect(() => {
      if (hasBackupRef.current) return
      const snapshot = getPageSnapshot(snapshotKey)
      if (snapshot) {
        drawSnapshotToBackup(snapshot)
        setHasBackup(true)
      }
    }, [snapshotKey, drawSnapshotToBackup])

    useLayoutEffect(() => {
      isResizingRef.current = isResizing
    }, [isResizing])

    useLayoutEffect(() => {
      isZoomingRef.current = isZooming
      if (isZooming) {
        lastZoomEndRef.current = 0
      } else {
        lastZoomEndRef.current = performance.now()
      }
    }, [isZooming])

    useEffect(() => {
      renderReadyRef.current = renderReady
    }, [renderReady])

    const scheduleHideBackup = useCallback(() => {
      return
    }, [])

    useEffect(() => {
      if (isResizing) return
      const backup = backupCanvasRef.current
      const source = pdfCanvasRef.current
      if (!backup || !source || source.width === 0 || !renderReady) return
      const expected = expectedRenderSizeRef.current
      if (
        expected.width > 0 &&
        (Math.abs(source.width - expected.width) > 1 || Math.abs(source.height - expected.height) > 1)
      ) {
        return
      }
      scheduleHideBackup()
    }, [isResizing, scaledPageWidth, scaledPageHeight, renderReady, scheduleHideBackup])

    // Show last good backup during re-render to avoid flash.
    useLayoutEffect(() => {
      lastSizeChangeRef.current = performance.now()
      const expectedWidth = Math.max(1, Math.round(scaledPageWidth * DEVICE_PIXEL_RATIO))
      const expectedHeight = Math.max(1, Math.round(scaledPageHeight * DEVICE_PIXEL_RATIO))
      expectedRenderSizeRef.current = { width: expectedWidth, height: expectedHeight }
      setRenderReady(false)
      renderReadyRef.current = false

      const backup = getBackupCanvas(activeBackupIndexRef.current)
      if (!backup) {
        return
      }

      if (!hasBackupRef.current) {
        const snapshot = getPageSnapshot(snapshotKey)
        if (snapshot) {
          drawSnapshotToBackup(snapshot)
        }
      }

      if (hasBackupRef.current) {
        // Keep previous bitmap visible while the new render happens.
        if (containerRef.current) {
          containerRef.current.dataset.hasBackup = 'true'
        }
        backup.style.transform = 'none'
        backup.style.transformOrigin = 'top left'
        backup.style.transition = 'none'
        backup.style.opacity = '1'
      }
    }, [drawSnapshotToBackup, getBackupCanvas, scaledPageWidth, scaledPageHeight, snapshotKey])

    const handleRenderSuccess = useCallback(() => {
      const source = pdfCanvasRef.current
      if (!source || source.width === 0) return
      const expected = expectedRenderSizeRef.current
      if (
        expected.width > 0 &&
        (Math.abs(source.width - expected.width) > 1 || Math.abs(source.height - expected.height) > 1)
      ) {
        return
      }

      if (isZoomingRef.current && hasBackupRef.current) {
        setRenderReady(true)
        renderReadyRef.current = true
        pendingSwapRef.current = true
        return
      }

      commitBackupFromSource()

      setRenderReady(true)
      renderReadyRef.current = true
      if (hasBackupRef.current) {
        setHasBackup(true)
      }

      if (isResizingRef.current) {
        return
      }

      // Double rAF: guarantees PDF canvas is painted before hiding backup
      // First rAF: waits for current frame's paint to complete
      // Second rAF: executes swap right before the following frame's paint
      scheduleHideBackup()
    }, [commitBackupFromSource, scheduleHideBackup])

    useEffect(() => {
      if (isZooming) return
      if (!pendingSwapRef.current) return
      pendingSwapRef.current = false
      commitBackupFromSource()
    }, [commitBackupFromSource, isZooming])

    useEffect(() => {
      return () => {
        if (hideTimeoutRef.current) {
          window.clearTimeout(hideTimeoutRef.current)
          hideTimeoutRef.current = null
        }
      }
    }, [])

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
          data-zooming={isZooming}
          data-resizing={isResizing}
          data-render-ready={renderReady}
          data-has-backup={hasBackup}
          style={{
            width: scaledPageWidth,
            height: scaledPageHeight
          }}
          onMouseDown={handleContainerMouseDown}
        >
          <canvas
            ref={backupCanvasRef}
            className="page-backup-canvas"
            data-backup-active={hasBackup && activeBackupIndex === 0 ? 'true' : 'false'}
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              width: '100%',
              height: '100%',
              pointerEvents: 'none',
              zIndex: 1,
              opacity: hasBackup && activeBackupIndex === 0 ? 1 : 0
            }}
          />
          <canvas
            ref={backupCanvasAltRef}
            className="page-backup-canvas"
            data-backup-active={hasBackup && activeBackupIndex === 1 ? 'true' : 'false'}
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              width: '100%',
              height: '100%',
              pointerEvents: 'none',
              zIndex: 1,
              opacity: hasBackup && activeBackupIndex === 1 ? 1 : 0
            }}
          />
          <Page
            pageNumber={pageNumber}
            pdf={pdfDocument}
            width={scaledPageWidth}
            renderTextLayer={true}
            renderAnnotationLayer={false}
            className="pdf-page"
            loading={null}
            error={<div className="page-error">Error loading page {pageNumber}</div>}
            devicePixelRatio={DEVICE_PIXEL_RATIO}
            onRenderSuccess={handleRenderSuccess}
            onGetTextError={handleGetTextError}
            onRenderTextLayerError={handleTextLayerError}
            canvasRef={pdfCanvasRef}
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
      prevProps.isResizing === nextProps.isResizing &&
      prevProps.activeCommentId === nextProps.activeCommentId &&
      prevProps.commentMode === nextProps.commentMode &&
      prevProps.commentPopoverMaxWidth === nextProps.commentPopoverMaxWidth &&
      prevProps.commentPopoverMaxHeight === nextProps.commentPopoverMaxHeight &&
      prevProps.selectedAnnotationId === nextProps.selectedAnnotationId &&
      prevProps.viewOnly === nextProps.viewOnly
    )
  }
)

PageWrapper.displayName = 'PageWrapper'
