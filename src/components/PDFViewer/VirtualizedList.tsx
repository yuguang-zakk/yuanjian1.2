import React, { useCallback, useMemo, forwardRef, CSSProperties } from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { VariableSizeList, ListChildComponentProps } from 'react-window'
import { TiledPage } from './TiledPage'
import { PageWrapper } from './PageWrapper'
import type { Annotation, Stroke, Point, Tool, PdfComment, TextBoxAnnotationUpdates } from '@/types'
import type { HighlightRect } from '@/utils/coordinateTransform'
import { DEFAULT_PAGE_HEIGHT, PAGE_GAP_NATIVE, OVERSCAN_COUNT } from '@/utils/constants'
import './PDFViewer.css'

// Custom inner element that sets minWidth to enable horizontal scrolling when pages are wider than viewport.
interface InnerElementProps {
  style: CSSProperties
  children: React.ReactNode
}

// Stable inner element type. Min-width is managed from PDFViewer handoff logic
// to avoid conflicting writes during gesture commit/release.
const InnerElement = forwardRef<HTMLDivElement, InnerElementProps>(({ style, ...rest }, ref) => (
  <div ref={ref} style={style} {...rest} />
))
InnerElement.displayName = 'InnerElement'

const VariableSizeListComponent = VariableSizeList as unknown as React.ComponentType<any>

interface VirtualizedListProps {
  numPages: number
  pdfDocument: PDFDocumentProxy
  pdfScale: number
  cssScale: number
  interactionScale?: number
  containerWidth: number
  containerHeight: number
  // Per-page native sizes and nativeTop (scale 1)
  pageRegistry: Array<{ pageIndex: number; nativeTop: number; nativeHeight: number; nativeWidth: number }>
  highlights: Map<number, HighlightRect[]>
  annotations: Map<number, Annotation[]>
  comments: Map<number, PdfComment[]>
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
  listRef?: React.RefObject<VariableSizeList>
  /**
   * Ref to the outer scrollable element used by react-window.
   * Using this avoids relying on the private _outerRef property on the List instance.
   * Can be either a RefObject or a callback ref function.
   */
  outerRef?: React.RefObject<HTMLDivElement> | ((node: HTMLDivElement | null) => void)
  /**
   * Ref to the inner element so consumers can measure the actual content box.
   */
  innerRef?: React.RefObject<HTMLDivElement> | ((node: HTMLDivElement | null) => void)
  /**
   * Called when the react-window list renders new ranges; used to compute
   * current page for floating indicator.
   */
  onItemsRendered?: (visibleStartIndex: number, visibleStopIndex: number) => void
}

interface RowData {
  pdfDocument: PDFDocumentProxy
  pdfScale: number
  cssScale: number
  pageRegistry: Array<{ pageIndex: number; nativeTop: number; nativeHeight: number; nativeWidth: number }>
  annotations: Map<number, Annotation[]>
  highlights: Map<number, HighlightRect[]>
  comments: Map<number, PdfComment[]>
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

const USE_TILE_RENDERER = true
const ZOOM_OVERSCAN_COUNT = 14
const ZOOM_OVERSCAN_MAX = 120

const Row = ({ index, style, data }: ListChildComponentProps<RowData>) => {
  const pageNumber = index + 1
  const {
    pdfDocument,
    pdfScale,
    cssScale,
    pageRegistry,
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
  } = data

  const pageAnnotations = annotations.get(pageNumber) || []
  const pageHighlights = highlights.get(pageNumber) || []
  const pageComments = comments.get(pageNumber) || []

  // Only pass activeStroke if it belongs to this page
  const pageActiveStroke =
    activeStroke && activeStroke.pageNumber === pageNumber ? activeStroke : null

  const PageComponent = USE_TILE_RENDERER ? TiledPage : PageWrapper

  return (
    <PageComponent
      pageNumber={pageNumber}
      pdfDocument={pdfDocument}
      pdfScale={pdfScale}
      cssScale={cssScale}
      // Pass per-page native sizes (unscaled)
      pageWidth={pageRegistry[index]?.nativeWidth ?? 0}
      pageHeight={pageRegistry[index]?.nativeHeight ?? 0}
      style={style}
      annotations={pageAnnotations}
      highlights={pageHighlights}
      comments={pageComments}
      activeStroke={pageActiveStroke}
      tool={tool}
      isZooming={isZooming}
      isResizing={isResizing}
      onStartStroke={onStartStroke}
      onContinueStroke={onContinueStroke}
      onEndStroke={onEndStroke}
      onEraseAt={onEraseAt}
      onAddHighlight={onAddHighlight}
      onOpenComment={onOpenComment}
      onOpenCommentStyle={onOpenCommentStyle}
      activeCommentId={activeCommentId}
      commentMode={commentMode}
      commentPopoverMaxWidth={commentPopoverMaxWidth}
      commentPopoverMaxHeight={commentPopoverMaxHeight}
      onCloseComment={onCloseComment}
      onUpdateCommentSnapshot={onUpdateCommentSnapshot}
      onCommentModeChange={onCommentModeChange}
      selectedAnnotationId={selectedAnnotationId}
      viewOnly={viewOnly}
      onCreateTextAnnotation={onCreateTextAnnotation}
      onSelectAnnotation={onSelectAnnotation}
      onMoveAnnotation={onMoveAnnotation}
      onUpdateTextAnnotation={onUpdateTextAnnotation}
    />
  )
}

export const VirtualizedList: React.FC<VirtualizedListProps> = ({
  numPages,
  pdfDocument,
  pdfScale,
  cssScale,
  interactionScale,
  containerWidth,
  containerHeight,
  pageRegistry,
  highlights,
  annotations,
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
  onUpdateTextAnnotation,
  listRef,
  outerRef,
  innerRef,
  onItemsRendered
}) => {
  // Variable height per page: scaled native height + scaled native gap
  const getItemSize = useCallback(
    (index: number) => {
      const nativeH = pageRegistry[index]?.nativeHeight ?? 0
      return Math.max(1, Math.round(nativeH * pdfScale + PAGE_GAP_NATIVE * pdfScale))
    },
    [pageRegistry, pdfScale]
  )

  // Adjust container dimensions for CSS scale
  const adjustedHeight = useMemo(() => containerHeight / cssScale, [containerHeight, cssScale])
  const adjustedWidth = useMemo(() => containerWidth / cssScale, [containerWidth, cssScale])
  const avgNativeHeight = useMemo(() => {
    if (!pageRegistry || pageRegistry.length === 0) return DEFAULT_PAGE_HEIGHT
    let sum = 0
    for (const page of pageRegistry) sum += page.nativeHeight
    return sum > 0 ? sum / pageRegistry.length : DEFAULT_PAGE_HEIGHT
  }, [pageRegistry])

  const clampedInteractionScale = useMemo(() => {
    if (!isZooming) return 1
    const raw = Number.isFinite(interactionScale as number) && (interactionScale as number) > 0
      ? (interactionScale as number)
      : 1
    return Math.min(Math.max(raw, 0.2), 4)
  }, [interactionScale, isZooming])

  const extraZoomOverscan = useMemo(() => {
    if (!isZooming || clampedInteractionScale >= 1) return 0
    const avgScaledHeight = Math.max(1, (avgNativeHeight + PAGE_GAP_NATIVE) * pdfScale)
    const approxVisibleCount = Math.max(1, Math.ceil(containerHeight / avgScaledHeight))
    const extraVisible = Math.ceil(approxVisibleCount * (1 / clampedInteractionScale - 1))
    return Math.ceil(extraVisible / 2)
  }, [avgNativeHeight, clampedInteractionScale, containerHeight, isZooming, pdfScale])

  const effectiveOverscanCount = isZooming
    ? Math.min(
      ZOOM_OVERSCAN_MAX,
      Math.max(OVERSCAN_COUNT, ZOOM_OVERSCAN_COUNT, extraZoomOverscan + 2)
    )
    : OVERSCAN_COUNT

  // Memoize row data to prevent unnecessary re-renders
  const itemData = useMemo<RowData>(
    () => ({
      pdfDocument,
      pdfScale,
      cssScale,
      pageRegistry,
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
    }),
    [
      pdfDocument,
      pdfScale,
      cssScale,
      pageRegistry,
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
    ]
  )

  const handleItemKey = useCallback((index: number) => `page-${index + 1}`, [])

  return (
    <VariableSizeListComponent
      ref={listRef}
      className="virtualized-list"
      outerRef={outerRef as any}
      innerRef={innerRef as any}
      height={adjustedHeight}
      width={adjustedWidth}
      itemCount={numPages}
      itemSize={getItemSize}
      overscanCount={effectiveOverscanCount}
      itemData={itemData}
      itemKey={handleItemKey}
      innerElementType={InnerElement}
      onItemsRendered={onItemsRendered ? ({ visibleStartIndex, visibleStopIndex }: { visibleStartIndex: number; visibleStopIndex: number }) => onItemsRendered(visibleStartIndex, visibleStopIndex) : undefined}
    >
      {Row}
    </VariableSizeListComponent>
  )
}
