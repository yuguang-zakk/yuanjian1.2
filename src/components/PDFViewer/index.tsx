import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { VariableSizeList } from 'react-window'
import 'react-pdf/dist/Page/AnnotationLayer.css'
import 'react-pdf/dist/Page/TextLayer.css'

import { ZoomContainer } from './ZoomContainer'
import { VirtualizedList } from './VirtualizedList'
import { FloatingToolbar } from './FloatingToolbar/FloatingToolbar'
import { PageNumberPill } from './PageNumberPill/PageNumberPill'
import { SelectionToolbar } from './SelectionToolbar'
import { ScreenshotOverlay } from './ScreenshotOverlay'
import type { ScreenshotSelectionRect } from './ScreenshotOverlay'
import { usePDFDocument } from '@/hooks/usePDFDocument'
import { useZoomGesture } from '@/hooks/useZoomGesture'
import { useAnnotations } from '@/hooks/useAnnotations'
import { usePdfComments } from '@/hooks/usePdfComments'
import { useSelectionPosition } from '@/hooks/useSelectionPosition'
import { generateId, getHighlightRectsFromSelection, isPointNearStroke } from '@/utils/coordinateTransform'
import type { HighlightRect } from '@/utils/coordinateTransform'
import type { Annotation, PdfComment, Point, TextBoxAnnotation, Tool } from '@/types'
import {
  DEFAULT_SCALE,
  MIN_SCALE,
  MAX_SCALE,
  PAGE_GAP_NATIVE,
  COMMENT_DEFAULT_COLOR,
  COMMENT_DEFAULT_OPACITY,
  COMMENT_DEFAULT_THICKNESS,
  COMMENT_DEFAULT_STYLE,
  HIGHLIGHTER_LINE_WIDTH,
  TEXT_BOX_DEFAULT_HEIGHT,
  TEXT_BOX_DEFAULT_WIDTH,
  getNextZoomLevel,
  getPrevZoomLevel
} from '@/utils/constants'
import { CanvasPool, TileCache, TileCoordinator, TilePriority } from '@/lib/tiles'
import {
  ZOOM_HANDOFF,
  createInitialZoomHandoffState,
  patchZoomHandoffState,
  type PendingZoomScroll,
  type ZoomHandoffState
} from './zoom/ZoomHandoffController'
import { getTransformIdentityCheck } from './zoom/ZoomReadiness'
import { resetZoomTransformVars } from './zoom/ZoomSnapshotController'
import './PDFViewer.css'

interface PDFViewerProps {
  onFilesystemChange?: () => void
  openRequest?: { path: string; nonce: number } | null
}

const HIGHLIGHT_SWATCHES = [
  '#FFF59D',
  '#FFD54F',
  '#FFB74D',
  '#FF8A65',
  '#F06292',
  '#BA68C8',
  '#64B5F6',
  '#4DB6AC',
  '#AED581',
  '#E0E0E0'
]

const PEN_SWATCHES = ['#111827', '#1D4ED8', '#059669', '#DC2626', '#9333EA', '#D97706']
const TEXT_BG_SWATCHES = ['#FFFFFF', '#FEF3C7', '#DCFCE7', '#DBEAFE', '#FCE7F3', '#E2E8F0']
const TEXT_FONT_CHOICES = ['Nunito', 'Inter', 'Merriweather', 'JetBrains Mono']
const SNAPSHOT_PADDING_BASE = 0.22
const SNAPSHOT_PADDING_MAX = 0.9
const SNAPSHOT_PADDING_EXTRA = 0.08
const SNAPSHOT_RECAPTURE_THRESHOLD = 0.12
const SNAPSHOT_RECAPTURE_MIN_MS = 80
const SNAPSHOT_GESTURE_START_DELTA = 0.02
const SNAPSHOT_FADE_MS = 140
interface ZoomDebugFrame {
  pageNumber: number | null
  pageTileRenderScale: number
  pagePreviewReady: boolean
  centerDriftPx: number
  centerWidthPx: number
  scrollLeft: number
  scrollWidth: number
  clientWidth: number
  innerStyleMinWidthPx: number
  innerComputedMinWidthPx: number
  visualRatio: number
  visualScale: number
  gestureZooming: boolean
  visualTransform: boolean
  postCommitPan: boolean
  gestureSnapshotActive: boolean
  gestureSnapshotPadding: number
  gestureSnapshotRatio: number
  gestureSnapshotBaseRatio: number
  gestureSnapshotReleasing: boolean
  gestureSnapshotReleaseActive: boolean
  gestureSnapshotScrollAbort: boolean
  gestureOriginLocal: { x: number; y: number } | null
  gestureOriginScreen: { x: number; y: number } | null
  lastWheelDelta: number
  lastWheelDeltaMode: number
  lastWheelGapMs: number
  lastWheelCtrl: boolean
  lastWheelMeta: boolean
  lastWheelAccumulated: number
  lastWheelNextVisual: number
  tileQueueLength: number
  tileActiveJobs: number
  tileVisibleQueued: number
  tileAdjacentQueued: number
  tilePreloadQueued: number
  tileBackgroundQueued: number
  tileCacheCount: number
  tileCacheUsagePercent: number
  tileScaleSummary: string
  tileScaleCount: number
  tileScaleMin: number
  tileScaleMax: number
  centerTileCanvasCount: number
  centerTileScaleSummary: string
  centerTileScaleCount: number
  centerTileScaleMin: number
  centerTileScaleMax: number
  centerTilesComplete: boolean
  centerTilesCenterReady: boolean
  canvasPoolInUse: number
  canvasPoolTotal: number
  canvasPoolHardMax: number
  timestampMs: number
}

type ZoomTraceEventType = 'wheel' | 'gesturestart' | 'gesturechange' | 'gestureend' | 'input-debug'

interface ZoomTraceEvent {
  type: ZoomTraceEventType
  ts: number
  source?: 'pinch' | 'input-debug'
  deltaY?: number
  deltaMode?: number
  scale?: number
  clientX?: number
  clientY?: number
  ctrlKey?: boolean
  metaKey?: boolean
  metaPhysicalDown?: boolean
  isTrusted?: boolean
  nativeTimeStamp?: number
  absTsMs?: number
  note?: string
  inputChannel?: string
  inputAllowed?: boolean
  inputReason?: string
  inputAuthority?: string
  inputWheelMode?: string
  inputInteractionId?: number
  inputElapsedMs?: number
  inputWheelPacketCount?: number
  inputGesturePacketCount?: number
  latchedContinuation?: boolean
  gapMsFromPrevAcceptedWheel?: number
  latchWindowRemainingMs?: number
  interactionRestartCause?: string
}

type PinchDetail = {
  type: 'begin' | 'update' | 'end'
  scale?: number
  x?: number | null
  y?: number | null
}

interface ZoomTrace {
  name: string
  createdAt: number
  events: ZoomTraceEvent[]
}

type ZoomMetricSource = 'programmatic' | 'wheel' | 'gesture' | 'unknown'

interface ZoomMetricsPayload {
  timestamp: number
  pdfScale: number
  visualScale: number
  isZooming: boolean
  source: ZoomMetricSource
  interactionId: number
  inputChannel?: string
  inputAllowed?: boolean
  inputReason?: string
  inputAuthority?: string
  inputWheelMode?: string
  inputInteractionId?: number
  inputElapsedMs?: number
  inputWheelPacketCount?: number
  inputGesturePacketCount?: number
  inputAbsTsMs?: number
  inputGapMsFromPrevAcceptedWheel?: number
  inputLatchedContinuation?: boolean
  inputLatchWindowRemainingMs?: number
  inputInteractionRestartCause?: string
  inputCommitQueuedAt?: number
  inputCommitAppliedAt?: number
  gestureZoomingAttr?: boolean
  visualTransformAttr?: boolean
}

interface ZoomInputDebugPayload {
  ts: number
  absTsMs?: number
  interactionId?: number
  elapsedMs?: number
  wheelPacketCount?: number
  gesturePacketCount?: number
  gapMsFromPrevAcceptedWheel?: number
  latchedContinuation?: boolean
  latchWindowRemainingMs?: number
  interactionRestartCause?: string
  channel: string
  allowed?: boolean
  reason?: string
  ctrlKey?: boolean
  metaKey?: boolean
  metaPhysicalDown?: boolean
  deltaY?: number
  deltaMode?: number
  scale?: number
  authority?: string
  wheelMode?: string
  gain?: number
  onsetBoost?: number
  effectiveDelta?: number
  commitQueuedAt?: number
  commitAppliedAt?: number
}

const ZOOM_TRACE_STORAGE_PREFIX = 'pdfviewer.zoomTrace.'

interface RevealEdgeSample {
  ts: number
  relativeMs: number
  scrollLeft: number
  maxScrollLeft: number
  innerStyleMinWidthPx: number
  centerDriftPx: number
  centerPageWidthPx: number
  viewportWidthPx: number
  geometryMismatchPx: number
  zoomScale: number
  zoomTxPx: number
  zoomTyPx: number
  gestureZooming: boolean
  visualTransform: boolean
  postCommitPan: boolean
}

export const PDFViewer: React.FC<PDFViewerProps> = ({ openRequest, onFilesystemChange }) => {
  const containerRef = useRef<HTMLDivElement>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<VariableSizeList>(null)
  const outerRef = useRef<HTMLDivElement | null>(null)
  const innerRef = useRef<HTMLDivElement>(null)
  const transformRef = useRef<HTMLDivElement>(null)
  const skipScrollAdjustRef = useRef(false)
  const handoffStateRef = useRef<ZoomHandoffState>(createInitialZoomHandoffState())
  const expectedCenterIndexRef = useRef<number | null>(null)
  const buttonZoomTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const buttonZoomReleaseRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const releaseZoomWidthLockNowRef = useRef<() => void>(() => {})
  const zoomWidthReleaseRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const targetScaleRef = useRef(DEFAULT_SCALE)
  const zoomCenterRef = useRef<{ x: number; y: number } | null>(null)
  const zoomBaseContentWidthRef = useRef(0)
  const visibleRangeRef = useRef({ start: 0, stop: 0 })
  const snapshotCanvasRef = useRef<HTMLCanvasElement>(null)
  const snapshotBackupCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const snapshotScratchCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const snapshotBackupValidRef = useRef(false)
  const gestureSnapshotActiveRef = useRef(false)
  const gestureSnapshotPaddingRef = useRef(SNAPSHOT_PADDING_BASE)
  const gestureSnapshotCapturedAtRef = useRef(0)
  const gestureSnapshotLastRatioRef = useRef(1)
  const gestureSnapshotBaseRatioRef = useRef(1)
  const gestureSnapshotEpochRef = useRef(0)
  const gestureSnapshotLoopActiveRef = useRef(false)
  const gestureSnapshotRafRef = useRef<number | null>(null)
  const gestureSnapshotReleaseRafRef = useRef<number | null>(null)
  const gestureSnapshotCleanupRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const gestureSnapshotReleaseActiveRef = useRef(false)
  const gestureSnapshotScrollAbortRef = useRef(false)
  const lastGestureOriginLocalRef = useRef<{ x: number; y: number } | null>(null)
  const lastGestureOriginScreenRef = useRef<{ x: number; y: number } | null>(null)
  const zoomLockActiveRef = useRef(false)
  const toolbarZoomBaseScaleRef = useRef(1)
  const revealEdgeSamplesRef = useRef<RevealEdgeSample[]>([])
  const revealEdgeRafRef = useRef<number | null>(null)
  const revealEdgeCollectingRef = useRef(false)
  const revealEdgeStaleOffTsRef = useRef(0)
  const revealEdgeGestureOffTsRef = useRef(0)
  const markRevealEdgeStaleOffRef = useRef<() => void>(() => {})
  const markRevealEdgeGestureOffRef = useRef<() => void>(() => {})
  const gestureCleanupEpochRef = useRef(0)
  const tileFirstFinalizeAfterLayoutRef = useRef(false)

  useEffect(() => {
    if (typeof document === 'undefined') return
    if (!snapshotBackupCanvasRef.current) {
      snapshotBackupCanvasRef.current = document.createElement('canvas')
    }
    if (!snapshotScratchCanvasRef.current) {
      snapshotScratchCanvasRef.current = document.createElement('canvas')
    }
  }, [])

  useEffect(() => {
    const outer = outerRef.current
    if (!outer) return
    const handleScroll = () => {
      if (!gestureSnapshotReleaseActiveRef.current) return
      gestureSnapshotScrollAbortRef.current = true
    }
    outer.addEventListener('scroll', handleScroll, { passive: true })
    return () => {
      outer.removeEventListener('scroll', handleScroll)
    }
  }, [])

  const [containerSize, setContainerSize] = useState({ width: 0, height: 0 })
  const containerSizeRef = useRef({ width: 0, height: 0 })
  const [isResizing, setIsResizing] = useState(false)
  const [interactionScale, setInteractionScale] = useState(1)
  const interactionScaleRef = useRef(1)
  const resizeTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const isResizingRef = useRef(false)
  const pendingContainerSizeRef = useRef<{ width: number; height: number } | null>(null)
  const [cardWidth, setCardWidth] = useState(0)
  const [autoFit, setAutoFit] = useState(false)
  const [currentPage, setCurrentPage] = useState(1)
  const [activeCommentId, setActiveCommentId] = useState<string | null>(null)
  const [commentMode, setCommentMode] = useState<'view' | 'edit'>('view')

  const {
    pdfDocument,
    numPages,
    pageDimensions,
    pageRegistry,
    filePath,
    isLoading,
    error,
    loadPDF,
    getPageProxy
  } = usePDFDocument()

  useEffect(() => {
    snapshotBackupValidRef.current = false
    const backupCanvas = snapshotBackupCanvasRef.current
    if (backupCanvas) {
      backupCanvas.width = 0
      backupCanvas.height = 0
    }
  }, [filePath])

  useEffect(() => {
    if (pdfDocument && getPageProxy) {
      TileCoordinator.setPageProxyGetter(getPageProxy)
    }
  }, [pdfDocument, getPageProxy])

  const {
    annotations,
    highlights,
    activeStroke,
    tool,
    setTool,
    penColor,
    penWidth,
    highlightColor,
    highlightOpacity,
    highlightWidth,
    highlightStyle,
    setPenColor,
    setPenWidth,
    setHighlightColor,
    setHighlightOpacity,
    setHighlightWidth,
    setHighlightStyle,
    startStroke,
    continueStroke,
    endStroke,
    eraseAt,
    addHighlights,
    addTextAnnotation,
    updateTextAnnotation,
    moveAnnotation,
    deleteAnnotation,
    updateHighlightGroup,
    deleteHighlightGroup,
    undo,
    loadAnnotations
  } = useAnnotations()

  const { comments, addComment, updateComment, deleteComment } = usePdfComments(filePath)

  const [selectedHighlightId, setSelectedHighlightId] = useState<string | null>(null)
  const highlightPanelRef = useRef<HTMLDivElement>(null)
  const lastHighlightThicknessRef = useRef<number | null>(null)

  const [selectedCommentId, setSelectedCommentId] = useState<string | null>(null)
  const commentPanelRef = useRef<HTMLDivElement>(null)
  const [commentColor, setCommentColor] = useState(COMMENT_DEFAULT_COLOR)
  const [commentOpacity, setCommentOpacity] = useState(COMMENT_DEFAULT_OPACITY)
  const [commentThickness, setCommentThickness] = useState(COMMENT_DEFAULT_THICKNESS)
  const [commentStyle, setCommentStyle] = useState<'underline' | 'strikethrough'>(COMMENT_DEFAULT_STYLE)
  const [selectedAnnotationId, setSelectedAnnotationId] = useState<string | null>(null)
  const dragAnnotationRef = useRef<{
    annotationId: string
    pageNumber: number
    lastPoint: Point
  } | null>(null)
  const [isViewOnly, setIsViewOnly] = useState(false)

  const [textBackgroundColor, setTextBackgroundColor] = useState('#FFFFFF')
  const [textColor, setTextColor] = useState('#111827')
  const [textFontFamily, setTextFontFamily] = useState('Nunito')
  const [textFontSize, setTextFontSize] = useState(16)
  const [textRounded, setTextRounded] = useState(false)
  const [textFramed, setTextFramed] = useState(true)
  const [zoomDebugEnabled, setZoomDebugEnabled] = useState(false)
  const [zoomDebugFrame, setZoomDebugFrame] = useState<ZoomDebugFrame | null>(null)
  const [zoomDebugLastActiveFrame, setZoomDebugLastActiveFrame] = useState<ZoomDebugFrame | null>(null)
  const [zoomDebugLastActiveAt, setZoomDebugLastActiveAt] = useState(0)
  useEffect(() => {
    if (typeof window === 'undefined') return
    try {
      const params = new URLSearchParams(window.location.search)
      if (params.get('zoomDebug') === '1') {
        setZoomDebugEnabled(true)
        return
      }
      if (window.__PDFVIEWER_DEBUG__ === true) {
        setZoomDebugEnabled(true)
        return
      }
      const isLocalDev = import.meta.env.DEV ||
        window.location.hostname === 'localhost' ||
        window.location.protocol === 'http:'
      const stored = window.localStorage.getItem('pdfviewer.zoomDebug')
      if (stored == null && isLocalDev) {
        window.localStorage.setItem('pdfviewer.zoomDebug', '1')
        setZoomDebugEnabled(true)
        return
      }
      setZoomDebugEnabled(stored === '1')
    } catch {
      setZoomDebugEnabled(false)
    }
  }, [])
  const zoomInputDebugEnabled = useMemo(() => {
    if (typeof window === 'undefined') return false
    try {
      const params = new URLSearchParams(window.location.search)
      if (params.get('zoomInputDebug') === '1') return true
      return window.localStorage.getItem('pdfviewer.zoomInputDebug') === '1'
    } catch {
      return false
    }
  }, [])
  const [zoomInputDebugLog, setZoomInputDebugLog] = useState<string[]>([])
  const zoomMetricsEnabled = useMemo(() => {
    if (typeof window === 'undefined') return false
    try {
      const params = new URLSearchParams(window.location.search)
      if (params.get('zoomMetrics') === '1') return true
      if (window.localStorage.getItem('pdfviewer.zoomMetrics') === '1') return true
    } catch {
      // Ignore URL/localStorage errors.
    }
    return window.__PDFVIEWER_DEBUG__ === true
  }, [])
  const zoomMetricsSourceRef = useRef<ZoomMetricSource>('programmatic')
  const zoomMetricsInteractionIdRef = useRef(0)
  const wheelDebugRef = useRef<{
    deltaY: number
    deltaMode: number
    wheelGapMs: number
    ctrlKey: boolean
    metaKey: boolean
    accumulated: number
    nextVisual: number
  } | null>(null)
  const zoomInputDebugRef = useRef<ZoomInputDebugPayload | null>(null)
  const zoomCaptureParam = useMemo(() => {
    if (typeof window === 'undefined') return null
    try {
      const params = new URLSearchParams(window.location.search)
      return params.get('zoomCapture')
    } catch {
      return null
    }
  }, [])
  const zoomReplayName = useMemo(() => {
    if (typeof window === 'undefined') return null
    try {
      const params = new URLSearchParams(window.location.search)
      return params.get('zoomReplay')
    } catch {
      return null
    }
  }, [])
  const zoomCaptureEnabled = useMemo(() => {
    if (zoomCaptureParam != null) return true
    if (typeof window === 'undefined') return false
    try {
      return window.localStorage.getItem('pdfviewer.zoomCapture') === '1'
    } catch {
      return false
    }
  }, [zoomCaptureParam])
  const zoomCaptureName = useMemo(() => {
    if (zoomCaptureParam && zoomCaptureParam !== '1') return zoomCaptureParam
    return 'last'
  }, [zoomCaptureParam])
  const [zoomCaptureActive, setZoomCaptureActive] = useState(false)
  const [zoomCaptureCount, setZoomCaptureCount] = useState(0)
  const [zoomCaptureLastEvent, setZoomCaptureLastEvent] = useState<string>('')
  const [zoomReplayActive, setZoomReplayActive] = useState(false)
  const zoomCaptureRef = useRef<{
    name: string
    startedAt: number
    events: ZoomTraceEvent[]
  } | null>(null)
  const zoomReplayRef = useRef<{
    active: boolean
    timeouts: number[]
  }>({ active: false, timeouts: [] })
  const captureMetaKeyDownRef = useRef(false)

  const highlightThicknessMin = highlightStyle === 'highlight' ? 6 : 1
  const highlightThicknessMax = highlightStyle === 'highlight' ? 40 : 12

  const scrollbarTrackRef = useRef<HTMLDivElement>(null)
  const [scrollbarState, setScrollbarState] = useState({ thumbTop: 0, thumbHeight: 40 })
  const [scrollbarFrame, setScrollbarFrame] = useState({ top: 0, left: 0, height: 0, visible: false })
  const scrollbarDragRef = useRef<{
    startY: number
    startTop: number
    maxTop: number
    maxScroll: number
  } | null>(null)
  const screenshotStatusTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [screenshotPngBase64, setScreenshotPngBase64] = useState<string | null>(null)
  const [screenshotStatus, setScreenshotStatus] = useState<string | null>(null)

  const normalizeHexColor = useCallback((value: string, fallback: string) => {
    const trimmed = value.trim()
    if (!trimmed) return fallback
    const hex = trimmed.startsWith('#') ? trimmed.slice(1) : trimmed
    if (![3, 6].includes(hex.length) || !/^[0-9a-fA-F]+$/.test(hex)) {
      return fallback
    }
    return `#${hex.toUpperCase()}`
  }, [])

  const showScreenshotStatus = useCallback((message: string) => {
    if (screenshotStatusTimeoutRef.current) {
      clearTimeout(screenshotStatusTimeoutRef.current)
    }
    setScreenshotStatus(message)
    screenshotStatusTimeoutRef.current = setTimeout(() => {
      setScreenshotStatus(null)
      screenshotStatusTimeoutRef.current = null
    }, 2600)
  }, [])

  const clearScreenshotState = useCallback(() => {
    setScreenshotPngBase64(null)
    setScreenshotStatus(null)
    if (screenshotStatusTimeoutRef.current) {
      clearTimeout(screenshotStatusTimeoutRef.current)
      screenshotStatusTimeoutRef.current = null
    }
  }, [])

  const handleHighlightColorInput = useCallback((value: string) => {
    const normalized = normalizeHexColor(value, highlightColor)
    setHighlightColor(normalized)
    if (selectedHighlightId) {
      updateHighlightGroup(selectedHighlightId, { color: normalized })
    }
  }, [normalizeHexColor, highlightColor, selectedHighlightId, setHighlightColor, updateHighlightGroup])

  const handleHighlightOpacityChange = useCallback((value: string) => {
    const parsed = Number.parseFloat(value)
    if (Number.isNaN(parsed)) return
    const next = Math.min(Math.max(parsed, 0.1), 1)
    setHighlightOpacity(next)
    if (selectedHighlightId) {
      updateHighlightGroup(selectedHighlightId, { opacity: next })
    }
  }, [selectedHighlightId, setHighlightOpacity, updateHighlightGroup])

  const handleHighlightWidthChange = useCallback((value: string) => {
    const parsed = Number.parseFloat(value)
    if (Number.isNaN(parsed)) return
    const next = Math.min(Math.max(parsed, highlightThicknessMin), highlightThicknessMax)
    setHighlightWidth(next)
    if (selectedHighlightId) {
      updateHighlightGroup(selectedHighlightId, { thickness: next })
    }
  }, [selectedHighlightId, setHighlightWidth, updateHighlightGroup, highlightThicknessMin, highlightThicknessMax])

  const handleHighlightStyleChange = useCallback((style: 'highlight' | 'underline' | 'strikethrough') => {
    const targetMin = style === 'highlight' ? 6 : 1
    const targetMax = style === 'highlight' ? 40 : 12
    let nextThickness = highlightWidth

    if (style === 'highlight') {
      const restore = lastHighlightThicknessRef.current ?? highlightWidth
      nextThickness = Math.max(restore, targetMin)
    } else {
      if (highlightStyle === 'highlight') {
        lastHighlightThicknessRef.current = highlightWidth
      }
      nextThickness = Math.min(highlightWidth, HIGHLIGHTER_LINE_WIDTH)
    }

    nextThickness = Math.min(Math.max(nextThickness, targetMin), targetMax)
    setHighlightStyle(style)
    if (nextThickness !== highlightWidth) {
      setHighlightWidth(nextThickness)
    }
    if (selectedHighlightId) {
      updateHighlightGroup(selectedHighlightId, { style, thickness: nextThickness })
    }
  }, [selectedHighlightId, setHighlightStyle, updateHighlightGroup, highlightWidth, setHighlightWidth, highlightStyle])

  const persistCommentStyle = useCallback((updates: Partial<NonNullable<PdfComment['annotationStyle']>>) => {
    if (!selectedCommentId) return
    updateComment(selectedCommentId, {
      annotationStyle: {
        color: commentColor,
        opacity: commentOpacity,
        thickness: commentThickness,
        style: commentStyle,
        ...updates
      }
    })
  }, [selectedCommentId, updateComment, commentColor, commentOpacity, commentThickness, commentStyle])

  const syncHighlightPanel = useCallback((groupId: string) => {
    let matched: HighlightRect | undefined
    for (const rects of highlights.values()) {
      const found = rects.find((rect) => rect.groupId === groupId)
      if (found) {
        matched = found
        break
      }
    }
    if (!matched) return
    setHighlightColor(matched.color ?? highlightColor)
    setHighlightOpacity(matched.opacity ?? highlightOpacity)
    setHighlightWidth(matched.thickness ?? highlightWidth)
    setHighlightStyle(matched.style ?? highlightStyle)
  }, [highlights, highlightColor, highlightOpacity, highlightWidth, highlightStyle, setHighlightColor, setHighlightOpacity, setHighlightWidth, setHighlightStyle])

  const syncCommentPanel = useCallback((commentId: string) => {
    let matched: PdfComment | undefined
    for (const pageComments of comments.values()) {
      const found = pageComments.find((comment) => comment.id === commentId)
      if (found) {
        matched = found
        break
      }
    }
    if (!matched) return
    const style = matched.annotationStyle ?? {}
    setCommentColor(style.color ?? COMMENT_DEFAULT_COLOR)
    setCommentOpacity(style.opacity ?? COMMENT_DEFAULT_OPACITY)
    setCommentThickness(style.thickness ?? COMMENT_DEFAULT_THICKNESS)
    setCommentStyle(style.style ?? COMMENT_DEFAULT_STYLE)
  }, [comments])

  const handleDeleteHighlight = useCallback(() => {
    if (!selectedHighlightId) return
    deleteHighlightGroup(selectedHighlightId)
    setSelectedHighlightId(null)
  }, [deleteHighlightGroup, selectedHighlightId])

  const handleDeleteComment = useCallback(() => {
    if (!selectedCommentId) return
    deleteComment(selectedCommentId)
    if (activeCommentId === selectedCommentId) {
      setActiveCommentId(null)
      setCommentMode('view')
    }
    setSelectedCommentId(null)
  }, [activeCommentId, deleteComment, selectedCommentId])

  const handleCommentColorInput = useCallback((value: string) => {
    const normalized = normalizeHexColor(value, commentColor)
    setCommentColor(normalized)
    persistCommentStyle({ color: normalized })
  }, [normalizeHexColor, commentColor, persistCommentStyle])

  const handleCommentOpacityChange = useCallback((value: string) => {
    const parsed = Number.parseFloat(value)
    if (Number.isNaN(parsed)) return
    const next = Math.min(Math.max(parsed, 0.1), 1)
    setCommentOpacity(next)
    persistCommentStyle({ opacity: next })
  }, [persistCommentStyle])

  const handleCommentThicknessChange = useCallback((value: string) => {
    const parsed = Number.parseFloat(value)
    if (Number.isNaN(parsed)) return
    const next = Math.min(Math.max(parsed, 1), 12)
    setCommentThickness(next)
    persistCommentStyle({ thickness: next })
  }, [persistCommentStyle])

  const handleCommentStyleChange = useCallback((style: 'underline' | 'strikethrough') => {
    setCommentStyle(style)
    persistCommentStyle({ style })
  }, [persistCommentStyle])

  // Refs for trackpad zoom callbacks (defined after snapshot functions)
  const gestureCleanupRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const gestureCleanupRafRef = useRef<number | null>(null)
  const gestureRevealRafRef = useRef<number | null>(null)
  const gestureForceRevealRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const cleanupLastScrollLeftRef = useRef<number | null>(null)
  const cleanupLastScrollWidthRef = useRef<number | null>(null)
  const cleanupScrollStableFramesRef = useRef(0)
  const cleanupRevealPreparedRef = useRef(false)
  const cleanupCenterStableFramesRef = useRef(0)
  const cleanupLastCenterDriftRef = useRef<number | null>(null)
  const postCommitPanTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const postCommitPanRafRef = useRef<number | null>(null)
  const postCommitPanTickRef = useRef<(() => void) | null>(null)
  const advanceZoomHandoff = useCallback((patch: Partial<ZoomHandoffState>) => {
    handoffStateRef.current = patchZoomHandoffState(handoffStateRef.current, patch)
  }, [])
  const setGestureZoomingAttr = useCallback((active: boolean) => {
    const content = containerRef.current
    if (!content) return
    content.setAttribute('data-gesture-zooming', active ? 'true' : 'false')
  }, [])
  const setVisualTransformAttr = useCallback((active: boolean) => {
    const content = containerRef.current
    if (!content) return
    content.setAttribute('data-visual-transform', active ? 'true' : 'false')
  }, [])
  const setPostCommitPanAttr = useCallback((active: boolean) => {
    const content = containerRef.current
    if (!content) return
    content.setAttribute('data-post-commit-pan', active ? 'true' : 'false')
  }, [])
  const setPostCommitAnchorTarget = useCallback((left: number | null, lockMs = 0) => {
    if (left == null || !Number.isFinite(left)) {
      advanceZoomHandoff({ anchorLeft: null, anchorLockUntilMs: 0 })
      return
    }
    advanceZoomHandoff({
      anchorLeft: left,
      anchorLockUntilMs: performance.now() + Math.max(0, lockMs)
    })
  }, [advanceZoomHandoff])
  const clearCommitFallbackAttrs = useCallback(() => {
    const root = containerRef.current
    if (!root) return
    const nodes = root.querySelectorAll<HTMLElement>('.page-container[data-commit-fallback="true"]')
    nodes.forEach((node) => node.removeAttribute('data-commit-fallback'))
  }, [])
  const stopPostCommitPanLoop = useCallback(() => {
    if (postCommitPanRafRef.current != null) {
      cancelAnimationFrame(postCommitPanRafRef.current)
      postCommitPanRafRef.current = null
    }
  }, [])
  const startPostCommitPanLoop = useCallback(() => {
    if (postCommitPanRafRef.current != null) return
    const tick = () => {
      postCommitPanRafRef.current = null
      const content = containerRef.current
      if (!content || content.getAttribute('data-post-commit-pan') !== 'true') return
      postCommitPanTickRef.current?.()
      postCommitPanRafRef.current = requestAnimationFrame(tick)
    }
    postCommitPanRafRef.current = requestAnimationFrame(tick)
  }, [])
  const clearPostCommitPanGuard = useCallback(() => {
    if (postCommitPanTimeoutRef.current) {
      clearTimeout(postCommitPanTimeoutRef.current)
      postCommitPanTimeoutRef.current = null
    }
    setPostCommitAnchorTarget(null)
    stopPostCommitPanLoop()
    clearCommitFallbackAttrs()
    setPostCommitPanAttr(false)
    const phase = handoffStateRef.current.phase
    if (phase === 'post-commit-pan') {
      advanceZoomHandoff({ phase: 'idle' })
    }
  }, [clearCommitFallbackAttrs, setPostCommitAnchorTarget, setPostCommitPanAttr, stopPostCommitPanLoop])
  const startPostCommitPanGuard = useCallback((durationMs = ZOOM_HANDOFF.postCommitGuardLaggingMs) => {
    setPostCommitPanAttr(true)
    startPostCommitPanLoop()
    advanceZoomHandoff({ phase: 'post-commit-pan' })
    if (postCommitPanTimeoutRef.current) {
      clearTimeout(postCommitPanTimeoutRef.current)
      postCommitPanTimeoutRef.current = null
    }
    postCommitPanTimeoutRef.current = setTimeout(() => {
      postCommitPanTimeoutRef.current = null
      setPostCommitAnchorTarget(null)
      stopPostCommitPanLoop()
      clearCommitFallbackAttrs()
      setPostCommitPanAttr(false)
      if (handoffStateRef.current.phase === 'post-commit-pan') {
        advanceZoomHandoff({ phase: 'idle' })
      }
    }, durationMs)
  }, [
    advanceZoomHandoff,
    clearCommitFallbackAttrs,
    setPostCommitAnchorTarget,
    setPostCommitPanAttr,
    startPostCommitPanLoop,
    stopPostCommitPanLoop
  ])
  const armPostCommitPanIfNeeded = useCallback((laggingNodeCount: number) => {
    const handoff = handoffStateRef.current
    const expectedViewportWidth = handoff.lastCommitViewportWidth > 0
      ? handoff.lastCommitViewportWidth
      : (outerRef.current?.clientWidth ?? 0)
    const narrowCommitExpected =
      handoff.lastCommitExpectedNarrow === true ||
      handoff.lastCommitPreserveNarrow === true ||
      (
        handoff.lastCommitEstimatedContentWidth > 0 &&
        expectedViewportWidth > 0 &&
        handoff.lastCommitEstimatedContentWidth <= expectedViewportWidth + 0.5
      )
    if (narrowCommitExpected && laggingNodeCount <= 0) {
      clearPostCommitPanGuard()
      return
    }
    const shouldArm =
      laggingNodeCount > 0 ||
      (handoff.anchorLeft != null &&
        performance.now() <= handoff.anchorLockUntilMs)
    if (!shouldArm) {
      clearPostCommitPanGuard()
      return
    }
    startPostCommitPanGuard(
      laggingNodeCount > 0
        ? ZOOM_HANDOFF.postCommitGuardLaggingMs
        : ZOOM_HANDOFF.postCommitGuardReadyMs
    )
  }, [clearPostCommitPanGuard, startPostCommitPanGuard])
  const clearZoomWidthReleaseTimer = useCallback(() => {
    if (zoomWidthReleaseRef.current) {
      clearTimeout(zoomWidthReleaseRef.current)
      zoomWidthReleaseRef.current = null
    }
  }, [])
  const lockZoomWidthForCommit = useCallback(() => {
    clearZoomWidthReleaseTimer()
    const outer = outerRef.current
    const inner = innerRef.current
    if (!outer || !inner) return

    const styleMin = Number.parseFloat(inner.style.minWidth || '0')
    const baselineWidth = Math.max(
      outer.clientWidth,
      outer.scrollWidth,
      inner.scrollWidth,
      Number.isFinite(styleMin) ? styleMin : 0
    )
    if (!Number.isFinite(baselineWidth) || baselineWidth <= 0) return
    const lockWidth = Math.ceil(baselineWidth)
    advanceZoomHandoff({ widthLockPx: lockWidth })
    const lockedMinWidth = `${lockWidth}px`
    if (inner.style.minWidth !== lockedMinWidth) {
      inner.style.minWidth = lockedMinWidth
    }
  }, [advanceZoomHandoff, clearZoomWidthReleaseTimer])
  const resetSnapshotOverlayLayout = useCallback((overlay: Element | null | undefined) => {
    const overlayEl = overlay as HTMLElement | null | undefined
    if (!overlayEl) return
    overlayEl.removeAttribute('data-overlay-mode')
    overlayEl.style.position = ''
    overlayEl.style.inset = ''
    overlayEl.style.left = ''
    overlayEl.style.top = ''
    overlayEl.style.width = ''
    overlayEl.style.height = ''
  }, [])
  const clearStaleLayer = useCallback((options?: { recordRevealEdge?: boolean }) => {
    if (!handoffStateRef.current.staleLayerActive) return
    const contentEl = containerRef.current
    const snapshotOverlay = contentEl?.querySelector('.zoom-snapshot-overlay')
    const snapshotCanvas = snapshotCanvasRef.current
    advanceZoomHandoff({ staleLayerActive: false })
    contentEl?.removeAttribute('data-stale-layer')
    if (options?.recordRevealEdge === true) {
      markRevealEdgeStaleOffRef.current()
    }
    resetSnapshotOverlayLayout(snapshotOverlay)
    snapshotOverlay?.removeAttribute('data-active')
    if (snapshotCanvas) {
      snapshotCanvas.style.transform = ''
      snapshotCanvas.style.transition = ''
    }
  }, [advanceZoomHandoff, resetSnapshotOverlayLayout])
  const cancelGestureCleanup = useCallback(() => {
    gestureCleanupEpochRef.current += 1
    if (gestureCleanupRef.current) {
      clearTimeout(gestureCleanupRef.current)
      gestureCleanupRef.current = null
    }
    if (gestureCleanupRafRef.current != null) {
      cancelAnimationFrame(gestureCleanupRafRef.current)
      gestureCleanupRafRef.current = null
    }
    if (gestureRevealRafRef.current != null) {
      cancelAnimationFrame(gestureRevealRafRef.current)
      gestureRevealRafRef.current = null
    }
    if (gestureForceRevealRef.current) {
      clearTimeout(gestureForceRevealRef.current)
      gestureForceRevealRef.current = null
    }
    advanceZoomHandoff({ cleanupStartedAtMs: 0 })
    cleanupLastScrollLeftRef.current = null
    cleanupLastScrollWidthRef.current = null
    cleanupScrollStableFramesRef.current = 0
    cleanupRevealPreparedRef.current = false
    cleanupCenterStableFramesRef.current = 0
    cleanupLastCenterDriftRef.current = null
  }, [advanceZoomHandoff])
  const getVisiblePageNodes = useCallback(() => {
    const outer = outerRef.current
    const root = containerRef.current
    if (!outer || !root) return [] as HTMLElement[]
    const viewport = outer.getBoundingClientRect()
    const nodes = Array.from(root.querySelectorAll<HTMLElement>('.page-container[data-page-number]'))
    return nodes.filter((node) => {
      const rect = node.getBoundingClientRect()
      return (
        rect.bottom > viewport.top - 80 &&
        rect.top < viewport.bottom + 80 &&
        rect.right > viewport.left - 80 &&
        rect.left < viewport.right + 80
      )
    })
  }, [])
  const getVisiblePageStates = useCallback((expectedScale?: number) => {
    const outer = outerRef.current
    if (!outer) return [] as Array<{ node: HTMLElement; ready: boolean; centerDistance: number }>
    const viewport = outer.getBoundingClientRect()
    const viewportCenterY = viewport.top + viewport.height / 2
    const scaleKey =
      typeof expectedScale === 'number' && Number.isFinite(expectedScale)
        ? String(Math.round(expectedScale * 100) / 100)
        : null
    const visibleNodes = getVisiblePageNodes()
    if (visibleNodes.length === 0) return [] as Array<{ node: HTMLElement; ready: boolean; centerDistance: number }>

    return visibleNodes.map((node) => {
      const pageRect = node.getBoundingClientRect()
      const sampleLeft = Math.max(pageRect.left, viewport.left)
      const sampleRight = Math.min(pageRect.right, viewport.right)
      const sampleTop = Math.max(pageRect.top, viewport.top)
      const sampleBottom = Math.min(pageRect.bottom, viewport.bottom)
      const areaReady = sampleRight - sampleLeft > 2 && sampleBottom - sampleTop > 2
      const scaleReady = (() => {
        if (!scaleKey) return true
        const currentScale = node.dataset.scale
        if (!currentScale) return true
        return currentScale === scaleKey
      })()
      const tilesComplete = node.dataset.tilesComplete
      const renderReady = node.dataset.renderReady
      const bitmapReady = (() => {
        if (tilesComplete != null) return tilesComplete === 'true'
        if (renderReady != null) return renderReady === 'true'
        return true
      })()

      const annotationCanvas = node.querySelector<HTMLCanvasElement>('canvas.annotation-canvas')
      const annotationReady = (() => {
        if (!annotationCanvas) return true
        const annotationRect = annotationCanvas.getBoundingClientRect()
        return (
          annotationCanvas.width > 0 &&
          annotationCanvas.height > 0 &&
          annotationRect.width > 0 &&
          annotationRect.height > 0
        )
      })()

      const hasReadyFlag =
        node.dataset.tilesCenterReady === 'true' ||
        node.dataset.tilesComplete === 'true' ||
        node.dataset.renderReady === 'true' ||
        node.dataset.hasBackup === 'true'
      const candidateCanvases = hasReadyFlag
        ? []
        : Array.from(
          node.querySelectorAll<HTMLCanvasElement>(
            '.tile-grid canvas, .page-backup-canvas, .react-pdf__Page__canvas'
          )
        )
      const hasDrawableCanvas = hasReadyFlag || candidateCanvases.some((canvas) => {
        if (canvas.width <= 0 || canvas.height <= 0) return false
        const style = window.getComputedStyle(canvas)
        if (style.display === 'none' || style.visibility === 'hidden') return false
        const opacity = Number.parseFloat(style.opacity || '1')
        if (Number.isFinite(opacity) && opacity < 0.02) return false
        const rect = canvas.getBoundingClientRect()
        return rect.width > 0 && rect.height > 0
      })

      return {
        node,
        ready: areaReady && scaleReady && bitmapReady && annotationReady && hasDrawableCanvas,
        centerDistance: Math.abs(pageRect.top + pageRect.height / 2 - viewportCenterY)
      }
    })
  }, [getVisiblePageNodes])
  const setCommitFallbackNodes = useCallback((nodes: HTMLElement[]) => {
    const root = containerRef.current
    if (!root) return
    const next = new Set(nodes)
    const active = root.querySelectorAll<HTMLElement>('.page-container[data-commit-fallback="true"]')
    active.forEach((node) => {
      if (!next.has(node)) node.removeAttribute('data-commit-fallback')
    })
    nodes.forEach((node) => node.setAttribute('data-commit-fallback', 'true'))
  }, [])
  const syncCommitFallbackForVisiblePages = useCallback((expectedScale?: number) => {
    const states = getVisiblePageStates(expectedScale)
    if (states.length === 0) {
      clearCommitFallbackAttrs()
      return
    }
    const laggingNodes = states.filter((state) => !state.ready).map((state) => state.node)
    setCommitFallbackNodes(laggingNodes)
  }, [clearCommitFallbackAttrs, getVisiblePageStates, setCommitFallbackNodes])
  const hasAnyDrawableCanvas = useCallback((node: HTMLElement) => {
    const hasReadyFlag =
      node.dataset.tilesCenterReady === 'true' ||
      node.dataset.tilesComplete === 'true' ||
      node.dataset.renderReady === 'true' ||
      node.dataset.hasBackup === 'true'
    if (hasReadyFlag) return true

    const candidateCanvases = Array.from(
      node.querySelectorAll<HTMLCanvasElement>(
        '.tile-grid canvas, .page-backup-canvas, .react-pdf__Page__canvas'
      )
    )
    return candidateCanvases.some((canvas) => {
      if (canvas.width <= 0 || canvas.height <= 0) return false
      const style = window.getComputedStyle(canvas)
      if (style.display === 'none' || style.visibility === 'hidden') return false
      const opacity = Number.parseFloat(style.opacity || '1')
      if (Number.isFinite(opacity) && opacity < 0.02) return false
      const rect = canvas.getBoundingClientRect()
      return rect.width > 0 && rect.height > 0
    })
  }, [])
  const getNarrowCenterPageDrift = useCallback(() => {
    const outer = outerRef.current
    if (!outer) return null
    const visibleNodes = getVisiblePageNodes()
    if (visibleNodes.length === 0) return null
    const viewport = outer.getBoundingClientRect()
    const viewportCenterY = viewport.top + viewport.height / 2
    const viewportCenterX = viewport.left + viewport.width / 2
    const centerNode = visibleNodes.reduce((closest, node) => {
      const rect = node.getBoundingClientRect()
      const distance = Math.abs(rect.top + rect.height / 2 - viewportCenterY)
      if (!closest) return { node, distance }
      return distance < closest.distance ? { node, distance } : closest
    }, null as { node: HTMLElement; distance: number } | null)?.node
    if (!centerNode) return null
    const centerRect = centerNode.getBoundingClientRect()
    if (centerRect.width > outer.clientWidth + 0.5) return null
    return centerRect.left + centerRect.width / 2 - viewportCenterX
  }, [getVisiblePageNodes])
  const getCenterPageGeometryMismatch = useCallback(() => {
    const outer = outerRef.current
    if (!outer) return null
    const visibleNodes = getVisiblePageNodes()
    if (visibleNodes.length === 0) return null
    const viewport = outer.getBoundingClientRect()
    const viewportCenterY = viewport.top + viewport.height / 2
    const centerNode = visibleNodes.reduce((closest, node) => {
      const rect = node.getBoundingClientRect()
      const distance = Math.abs(rect.top + rect.height / 2 - viewportCenterY)
      if (!closest) return { node, distance }
      return distance < closest.distance ? { node, distance } : closest
    }, null as { node: HTMLElement; distance: number } | null)?.node
    if (!centerNode) return null
    const rect = centerNode.getBoundingClientRect()
    const styleWidth = Number.parseFloat(centerNode.style.width || '0')
    const styleHeight = Number.parseFloat(centerNode.style.height || '0')
    const clientWidth = centerNode.clientWidth
    const clientHeight = centerNode.clientHeight
    const expectedWidth = styleWidth > 0 ? styleWidth : clientWidth
    const expectedHeight = styleHeight > 0 ? styleHeight : clientHeight
    if (expectedWidth <= 0 || expectedHeight <= 0) return null
    const widthMismatch = Math.abs(rect.width - expectedWidth)
    const heightMismatch = Math.abs(rect.height - expectedHeight)
    return {
      maxMismatch: Math.max(widthMismatch, heightMismatch),
      widthMismatch,
      heightMismatch
    }
  }, [getVisiblePageNodes])
  const shouldCollectRevealEdgeProbe = useCallback(() => {
    if (typeof window === 'undefined') return false
    return zoomDebugEnabled
  }, [zoomDebugEnabled])
  const sampleRevealEdgeFrame = useCallback((ts: number) => {
    const outer = outerRef.current
    const content = containerRef.current
    const inner = innerRef.current
    const transformEl = transformRef.current
    if (!outer || !content) return null
    const viewport = outer.getBoundingClientRect()
    const viewportCenterY = viewport.top + viewport.height / 2
    const viewportCenterX = viewport.left + viewport.width / 2
    const visibleNodes = getVisiblePageNodes()
    const centerNode = visibleNodes.reduce((closest, node) => {
      const rect = node.getBoundingClientRect()
      const distance = Math.abs(rect.top + rect.height / 2 - viewportCenterY)
      if (!closest) return { node, distance }
      return distance < closest.distance ? { node, distance } : closest
    }, null as { node: HTMLElement; distance: number } | null)?.node
    const centerRect = centerNode?.getBoundingClientRect() ?? null
    const centerDriftPx = centerRect
      ? centerRect.left + centerRect.width / 2 - viewportCenterX
      : 0
    const styleWidth = Number.parseFloat(centerNode?.style.width || '0')
    const styleHeight = Number.parseFloat(centerNode?.style.height || '0')
    const clientWidth = centerNode?.clientWidth ?? 0
    const clientHeight = centerNode?.clientHeight ?? 0
    const expectedWidth = styleWidth > 0 ? styleWidth : clientWidth
    const expectedHeight = styleHeight > 0 ? styleHeight : clientHeight
    const geometryMismatchPx =
      centerRect && expectedWidth > 0 && expectedHeight > 0
        ? Math.max(
          Math.abs(centerRect.width - expectedWidth),
          Math.abs(centerRect.height - expectedHeight)
        )
        : 0
    const maxScrollLeft = Math.max(0, outer.scrollWidth - outer.clientWidth)
    const styleMin = Number.parseFloat(inner?.style.minWidth || '0')
    const zoomScaleVar = transformEl?.style.getPropertyValue('--zoom-scale').trim() ?? ''
    const zoomScaleParsed = Number.parseFloat(zoomScaleVar)
    const zoomScale = Number.isFinite(zoomScaleParsed) ? zoomScaleParsed : 1
    const zoomTxVar = transformEl?.style.getPropertyValue('--zoom-tx').trim() ?? ''
    const zoomTyVar = transformEl?.style.getPropertyValue('--zoom-ty').trim() ?? ''
    const zoomTxParsed = Number.parseFloat(zoomTxVar)
    const zoomTyParsed = Number.parseFloat(zoomTyVar)
    const zoomTxPx = Number.isFinite(zoomTxParsed) ? zoomTxParsed : 0
    const zoomTyPx = Number.isFinite(zoomTyParsed) ? zoomTyParsed : 0
    return {
      ts,
      relativeMs: 0,
      scrollLeft: outer.scrollLeft,
      maxScrollLeft,
      innerStyleMinWidthPx: Number.isFinite(styleMin) ? styleMin : 0,
      centerDriftPx,
      centerPageWidthPx: centerRect?.width ?? 0,
      viewportWidthPx: outer.clientWidth,
      geometryMismatchPx,
      zoomScale,
      zoomTxPx,
      zoomTyPx,
      gestureZooming: content.getAttribute('data-gesture-zooming') === 'true',
      visualTransform: content.getAttribute('data-visual-transform') === 'true',
      postCommitPan: content.getAttribute('data-post-commit-pan') === 'true'
    } satisfies RevealEdgeSample
  }, [getVisiblePageNodes])
  const stopRevealEdgeProbe = useCallback(() => {
    if (revealEdgeRafRef.current != null) {
      cancelAnimationFrame(revealEdgeRafRef.current)
      revealEdgeRafRef.current = null
    }
    revealEdgeCollectingRef.current = false
  }, [])
  const runRevealEdgeProbeRef = useRef<() => void>(() => {})
  const runRevealEdgeProbe = useCallback(() => {
    if (!revealEdgeCollectingRef.current) return
    const now = performance.now()
    const sample = sampleRevealEdgeFrame(now)
    if (sample) {
      revealEdgeSamplesRef.current.push(sample)
    }
    const staleOffTs = revealEdgeStaleOffTsRef.current
    if (staleOffTs > 0) {
      const minTs = staleOffTs - ZOOM_HANDOFF.revealEdgePreWindowMs - 60
      const maxTs = staleOffTs + ZOOM_HANDOFF.revealEdgePostWindowMs + 80
      revealEdgeSamplesRef.current = revealEdgeSamplesRef.current.filter(
        (entry) => entry.ts >= minTs && entry.ts <= maxTs
      )
      if (now >= staleOffTs + ZOOM_HANDOFF.revealEdgePostWindowMs + 40) {
        stopRevealEdgeProbe()
        return
      }
    } else {
      const minTs = now - 1400
      revealEdgeSamplesRef.current = revealEdgeSamplesRef.current.filter((entry) => entry.ts >= minTs)
    }
    revealEdgeRafRef.current = requestAnimationFrame(() => runRevealEdgeProbeRef.current())
  }, [sampleRevealEdgeFrame, stopRevealEdgeProbe])
  useEffect(() => {
    runRevealEdgeProbeRef.current = runRevealEdgeProbe
  }, [runRevealEdgeProbe])
  const startRevealEdgeProbe = useCallback(() => {
    if (!shouldCollectRevealEdgeProbe()) return
    stopRevealEdgeProbe()
    revealEdgeSamplesRef.current = []
    revealEdgeCollectingRef.current = true
    revealEdgeStaleOffTsRef.current = 0
    revealEdgeGestureOffTsRef.current = 0
    const now = performance.now()
    const sample = sampleRevealEdgeFrame(now)
    if (sample) {
      revealEdgeSamplesRef.current.push(sample)
    }
    revealEdgeRafRef.current = requestAnimationFrame(() => runRevealEdgeProbeRef.current())
  }, [sampleRevealEdgeFrame, shouldCollectRevealEdgeProbe, stopRevealEdgeProbe])
  const markRevealEdgeStaleOff = useCallback(() => {
    if (!revealEdgeCollectingRef.current) return
    if (revealEdgeStaleOffTsRef.current > 0) return
    const ts = performance.now()
    revealEdgeStaleOffTsRef.current = ts
    advanceZoomHandoff({
      revealEdgeTs: ts,
      firstExposedDriftPx: null,
      lastStableDriftTs: 0
    })
  }, [advanceZoomHandoff])
  const markRevealEdgeGestureOff = useCallback(() => {
    if (!revealEdgeCollectingRef.current) return
    if (revealEdgeGestureOffTsRef.current > 0) return
    revealEdgeGestureOffTsRef.current = performance.now()
  }, [])
  useEffect(() => {
    markRevealEdgeStaleOffRef.current = markRevealEdgeStaleOff
  }, [markRevealEdgeStaleOff])
  useEffect(() => {
    markRevealEdgeGestureOffRef.current = markRevealEdgeGestureOff
  }, [markRevealEdgeGestureOff])
  const getRevealEdgeProbeWindow = useCallback(() => {
    const staleOffTs = revealEdgeStaleOffTsRef.current
    const gestureOffTs = revealEdgeGestureOffTsRef.current
    const samples = revealEdgeSamplesRef.current
    if (samples.length === 0) {
      return {
        staleOffTs,
        gestureOffTs,
        samples: [] as RevealEdgeSample[]
      }
    }
    if (staleOffTs <= 0) {
      const originTs = samples[0].ts
      return {
        staleOffTs,
        gestureOffTs,
        samples: samples.map((entry) => ({
          ...entry,
          relativeMs: entry.ts - originTs
        }))
      }
    }
    const minTs = staleOffTs - ZOOM_HANDOFF.revealEdgePreWindowMs
    const maxTs = staleOffTs + ZOOM_HANDOFF.revealEdgePostWindowMs
    const filtered = samples
      .filter((entry) => entry.ts >= minTs && entry.ts <= maxTs)
      .map((entry) => ({
        ...entry,
        relativeMs: entry.ts - staleOffTs
      }))
    return {
      staleOffTs,
      gestureOffTs,
      samples: filtered
    }
  }, [])
  const resetTransformToIdentityNow = useCallback(() => {
    const transformEl = transformRef.current
    if (!transformEl) {
      if (handoffStateRef.current.deferredTransformReset) {
        advanceZoomHandoff({ deferredTransformReset: false })
      }
      return
    }
    const { identity } = getTransformIdentityCheck(transformEl)
    const needsReset =
      !identity ||
      handoffStateRef.current.deferredTransformReset
    if (!needsReset) return
    resetZoomTransformVars(transformEl)
    advanceZoomHandoff({ deferredTransformReset: false })
  }, [advanceZoomHandoff])
  const getHandoffReadiness = useCallback((expectedScale?: number) => {
    const states = getVisiblePageStates(expectedScale)
    const allVisibleReady = states.length === 0 ? true : states.every((state) => state.ready)
    const laggingNodes = states.filter((state) => !state.ready).map((state) => state.node)
    const centerState = states.reduce<typeof states[number] | null>((closest, state) => {
      if (!closest) return state
      return state.centerDistance < closest.centerDistance ? state : closest
    }, null)
    const centerFallbackReady = (() => {
      if (!centerState) return states.length === 0
      const node = centerState.node
      const tilesCenterReady = node.dataset.tilesCenterReady
      const tilesComplete = node.dataset.tilesComplete
      const renderReady = node.dataset.renderReady
      const hasBackup = node.dataset.hasBackup
      if (tilesCenterReady != null && tilesCenterReady === 'true') return true
      if (hasAnyDrawableCanvas(node)) return true
      if (tilesComplete != null) return tilesComplete === 'true' || renderReady === 'true'
      if (renderReady != null) return renderReady === 'true'
      if (hasBackup != null) return hasBackup === 'true'
      return centerState.ready
    })()
    const outer = outerRef.current
    const handoff = handoffStateRef.current
    const expectedViewportWidth =
      handoff.lastCommitViewportWidth > 0
        ? handoff.lastCommitViewportWidth
        : (outer?.clientWidth ?? 0)
    const narrowCommitExpected =
      handoff.lastCommitExpectedNarrow === true ||
      handoff.lastCommitPreserveNarrow === true ||
      (handoff.lastCommitEstimatedContentWidth > 0 &&
        expectedViewportWidth > 0 &&
        handoff.lastCommitEstimatedContentWidth <= expectedViewportWidth + 0.5)
    const horizontalStable = (() => {
      if (!outer) return true
      const left = outer.scrollLeft
      const width = outer.scrollWidth
      cleanupLastScrollLeftRef.current = left
      cleanupLastScrollWidthRef.current = width
      const maxLeft = Math.max(0, width - outer.clientWidth)
      if (!narrowCommitExpected) {
        return left >= -0.5 && left <= maxLeft + 0.5
      }
      const targetLeft = handoff.lastCommitTargetLeftForReveal != null
        ? Math.min(Math.max(0, handoff.lastCommitTargetLeftForReveal), maxLeft)
        : 0
      return maxLeft <= 0.5 && Math.abs(left - targetLeft) <= 0.5
    })()
    const geometryMismatch = getCenterPageGeometryMismatch()
    const rightDriftPx = Math.abs(getNarrowCenterPageDrift() ?? 0)
    const geometryStable =
      geometryMismatch == null || geometryMismatch.maxMismatch <= ZOOM_HANDOFF.revealGateGeometryThresholdPx
    const driftStable = rightDriftPx <= ZOOM_HANDOFF.revealGateRightDriftThresholdPx
    const transformEl = transformRef.current
    const scaleVar = transformEl?.style.getPropertyValue('--zoom-scale').trim() ?? ''
    const numericScale = Number.parseFloat(scaleVar)
    const transformReset =
      !scaleVar || (Number.isFinite(numericScale) && Math.abs(numericScale - 1) < 0.0001)
    const gestureAttrActive = containerRef.current?.getAttribute('data-gesture-zooming') === 'true'
    const visualAttrActive = containerRef.current?.getAttribute('data-visual-transform') === 'true'
    const transformAttrsReset = !gestureAttrActive && !visualAttrActive
    const layoutSettled = handoffStateRef.current.pendingScroll == null && !skipScrollAdjustRef.current
    const strictStable = geometryStable && driftStable && transformReset && transformAttrsReset
    const ready = centerFallbackReady && horizontalStable && layoutSettled && strictStable
    const safeLaggingNodes =
      strictStable ? laggingNodes : states.map((state) => state.node)
    return {
      states,
      laggingNodes: safeLaggingNodes,
      allVisibleReady,
      centerFallbackReady,
      narrowCommitExpected,
      horizontalStable,
      layoutSettled,
      geometryMismatch,
      rightDriftPx,
      transformReset,
      transformAttrsReset,
      strictStable,
      ready
    }
  }, [
    getCenterPageGeometryMismatch,
    getNarrowCenterPageDrift,
    getVisiblePageStates,
    hasAnyDrawableCanvas
  ])
  const forceHorizontalSnapForNarrowCenterPage = useCallback((
    options?: { allowDuringTransform?: boolean }
  ) => {
    const outer = outerRef.current
    if (!outer) return false
    const maxLeft = Math.max(0, outer.scrollWidth - outer.clientWidth)
    const clampLeft = (value: number) => Math.min(Math.max(0, value), maxLeft)
    const handoff = handoffStateRef.current
    const anchorTarget = handoff.anchorLeft
    if (anchorTarget != null) {
      if (performance.now() <= handoff.anchorLockUntilMs) {
        const desired = clampLeft(anchorTarget)
        if (Math.abs(desired - outer.scrollLeft) > 0.5) {
          outer.scrollLeft = desired
        }
        return true
      }
      advanceZoomHandoff({ anchorLeft: null, anchorLockUntilMs: 0 })
    }
    const content = containerRef.current
    const visualTransformActive = (
      handoff.deferredTransformReset ||
      content?.getAttribute('data-visual-transform') === 'true' ||
      content?.getAttribute('data-gesture-zooming') === 'true'
    )
    if (visualTransformActive && !options?.allowDuringTransform) {
      const clampedLeft = clampLeft(outer.scrollLeft)
      if (Math.abs(clampedLeft - outer.scrollLeft) > 0.5) {
        outer.scrollLeft = clampedLeft
      }
      return false
    }
    const narrowCenterDrift = getNarrowCenterPageDrift()
    if (narrowCenterDrift != null) {
      // Keep the visible narrow page centered in the viewport. Setting scrollLeft=0
      // is only correct when inner width == viewport width; with mixed page widths
      // react-window can keep a wider inner box, and forcing 0 causes right-shift.
      const desiredLeft = clampLeft(outer.scrollLeft + narrowCenterDrift)
      if (Math.abs(desiredLeft - outer.scrollLeft) > 0.5) {
        outer.scrollLeft = desiredLeft
      }
      return true
    }
    const clampedLeft = clampLeft(outer.scrollLeft)
    if (Math.abs(clampedLeft - outer.scrollLeft) > 0.5) {
      outer.scrollLeft = clampedLeft
    }
    return false
  }, [advanceZoomHandoff, getNarrowCenterPageDrift])
  const snapHorizontalAfterCommit = useCallback((expectedScale?: number) => {
    void expectedScale
    const snapNow = () => {
      forceHorizontalSnapForNarrowCenterPage()
    }
    snapNow()
    requestAnimationFrame(() => {
      snapNow()
      requestAnimationFrame(() => {
        snapNow()
      })
    })
  }, [forceHorizontalSnapForNarrowCenterPage])
  useEffect(() => {
    postCommitPanTickRef.current = () => {
      const content = containerRef.current
      const shouldStabilizeHorizontal =
        handoffStateRef.current.anchorLeft != null ||
        content?.getAttribute('data-gesture-zooming') === 'true'
      if (shouldStabilizeHorizontal) {
        forceHorizontalSnapForNarrowCenterPage({ allowDuringTransform: false })
      }
      syncCommitFallbackForVisiblePages(targetScaleRef.current)
    }
    return () => {
      postCommitPanTickRef.current = null
    }
  }, [forceHorizontalSnapForNarrowCenterPage, syncCommitFallbackForVisiblePages])
  const enforceNarrowCommitConvergence = useCallback(() => {
    const outer = outerRef.current
    if (!outer) return true
    const handoff = handoffStateRef.current
    const expectedViewportWidth =
      handoff.lastCommitViewportWidth > 0 ? handoff.lastCommitViewportWidth : outer.clientWidth
    const narrowCommitExpected =
      handoff.lastCommitExpectedNarrow === true ||
      handoff.lastCommitPreserveNarrow === true ||
      (handoff.lastCommitEstimatedContentWidth > 0 &&
        handoff.lastCommitEstimatedContentWidth <= expectedViewportWidth + 0.5)
    if (!narrowCommitExpected) return true
    const maxLeft = Math.max(0, outer.scrollWidth - outer.clientWidth)
    const targetLeft = handoff.lastCommitTargetLeftForReveal != null
      ? Math.min(Math.max(0, handoff.lastCommitTargetLeftForReveal), maxLeft)
      : 0
    if (maxLeft <= 0.5) {
      if (Math.abs(outer.scrollLeft - targetLeft) > 0.5) {
        outer.scrollLeft = targetLeft
      }
      return Math.abs(outer.scrollLeft - targetLeft) <= 0.5
    }
    const clampedLeft = Math.min(Math.max(0, outer.scrollLeft), maxLeft)
    if (Math.abs(clampedLeft - outer.scrollLeft) > 0.5) {
      outer.scrollLeft = clampedLeft
    }
    return false
  }, [])
  const scheduleGestureCleanup = useCallback((expectedScale?: number) => {
    cancelGestureCleanup()
    const cleanupEpoch = gestureCleanupEpochRef.current + 1
    gestureCleanupEpochRef.current = cleanupEpoch
    const isCurrentCleanup = () => gestureCleanupEpochRef.current === cleanupEpoch
    advanceZoomHandoff({
      phase: 'gesture-cleanup',
      cleanupStartedAtMs: performance.now()
    })
    cleanupLastScrollLeftRef.current = null
    cleanupLastScrollWidthRef.current = null
    cleanupScrollStableFramesRef.current = 0
    cleanupRevealPreparedRef.current = false
    cleanupCenterStableFramesRef.current = 0
    cleanupLastCenterDriftRef.current = null
    // Keep a short grace window before releasing stale/gesture layers so
    // brief inter-event gaps during continuous trackpad input don't cause
    // visible flag/layer flapping.
    const clearDelayMs = handoffStateRef.current.staleLayerActive
      ? ZOOM_HANDOFF.cleanupDelayWithStaleMs
      : ZOOM_HANDOFF.cleanupDelayDefaultMs
    const maxWaitMs = ZOOM_HANDOFF.cleanupMaxWaitMs
    const hardMaxWaitMs = ZOOM_HANDOFF.cleanupHardMaxWaitMs
    let revealed = false
    const finalizeReveal = (
      statesOverride?: Array<{ node: HTMLElement; ready: boolean; centerDistance: number }>
    ) => {
      if (!isCurrentCleanup() || revealed) return
      revealed = true
      if (gestureForceRevealRef.current) {
        clearTimeout(gestureForceRevealRef.current)
        gestureForceRevealRef.current = null
      }
      if (gestureCleanupRafRef.current != null) {
        cancelAnimationFrame(gestureCleanupRafRef.current)
        gestureCleanupRafRef.current = null
      }
      advanceZoomHandoff({ cleanupStartedAtMs: 0 })
      cleanupRevealPreparedRef.current = false
      cleanupCenterStableFramesRef.current = 0
      cleanupLastCenterDriftRef.current = null
      resetTransformToIdentityNow()
      setVisualTransformAttr(false)
      markRevealEdgeGestureOffRef.current()
      setGestureZoomingAttr(false)
      const readiness = getHandoffReadiness(expectedScale)
      const states = statesOverride ?? readiness.states
      const laggingNodes = readiness.laggingNodes
      setCommitFallbackNodes(laggingNodes)
      armPostCommitPanIfNeeded(laggingNodes.length)
      snapHorizontalAfterCommit(expectedScale)
      syncCommitFallbackForVisiblePages(expectedScale)
      // Critical: release width lock while stale layer is still hiding content.
      // This prevents users from seeing the transient "right-shift then snap-back"
      // when lock width collapses after reveal.
      releaseZoomWidthLockNowRef.current()
      const revealStartedAt = performance.now()
      const revealLoop = () => {
        if (!isCurrentCleanup()) {
          gestureRevealRafRef.current = null
          return
        }
        resetTransformToIdentityNow()
        setVisualTransformAttr(false)
        markRevealEdgeGestureOffRef.current()
        setGestureZoomingAttr(false)
        const narrowConverged = enforceNarrowCommitConvergence()
        const readinessNow = getHandoffReadiness(expectedScale)
        if (readinessNow.strictStable) {
          cleanupCenterStableFramesRef.current += 1
        } else {
          cleanupCenterStableFramesRef.current = 0
        }
        const revealTimedOut =
          performance.now() - revealStartedAt >= ZOOM_HANDOFF.revealGateMaxExtraWaitMs
        const revealReady =
          narrowConverged &&
          cleanupCenterStableFramesRef.current >= ZOOM_HANDOFF.revealGateStableFrames
        if (!revealReady && !revealTimedOut) {
          setCommitFallbackNodes(readinessNow.laggingNodes)
          forceHorizontalSnapForNarrowCenterPage({ allowDuringTransform: true })
          syncCommitFallbackForVisiblePages(expectedScale)
          gestureRevealRafRef.current = requestAnimationFrame(revealLoop)
          return
        }
        if (!revealReady && revealTimedOut) {
          enforceNarrowCommitConvergence()
          if (shouldCollectRevealEdgeProbe()) {
            const edge = getRevealEdgeProbeWindow()
            const recent = edge.samples.slice(-3)
            console.warn(
              'ZOOM handoff reveal timeout',
              JSON.stringify({
                rightDriftPx: Number(readinessNow.rightDriftPx.toFixed(2)),
                geometryMismatchPx: Number((readinessNow.geometryMismatch?.maxMismatch ?? 0).toFixed(2)),
                narrowCommitExpected: readinessNow.narrowCommitExpected,
                horizontalStable: readinessNow.horizontalStable,
                layoutSettled: readinessNow.layoutSettled,
                transformReset: readinessNow.transformReset,
                transformAttrsReset: readinessNow.transformAttrsReset,
                staleOffTs: edge.staleOffTs,
                gestureOffTs: edge.gestureOffTs,
                recentEdgeSamples: recent
              })
            )
          }
        }
        gestureRevealRafRef.current = null
        clearStaleLayer({ recordRevealEdge: true })
        // Keep flags already-reset before exposure to avoid first-visible-frame corrections.
        setGestureZoomingAttr(false)
        setVisualTransformAttr(false)
        // Width lock was already released under stale coverage.
      }
      gestureRevealRafRef.current = requestAnimationFrame(revealLoop)
    }
    const forceRevealDelayMs = handoffStateRef.current.staleLayerActive
      ? ZOOM_HANDOFF.forceRevealDelayWithStaleMs
      : ZOOM_HANDOFF.forceRevealDelayDefaultMs
    gestureForceRevealRef.current = setTimeout(() => {
      if (!isCurrentCleanup()) return
      gestureForceRevealRef.current = null
      finalizeReveal()
    }, forceRevealDelayMs)
    const check = () => {
      if (!isCurrentCleanup()) {
        gestureCleanupRafRef.current = null
        return
      }
      const elapsed = performance.now() - handoffStateRef.current.cleanupStartedAtMs
      const narrowConverged = enforceNarrowCommitConvergence()
      const readiness = getHandoffReadiness(expectedScale)
      const states = readiness.states
      const ready = readiness.ready && narrowConverged
      if (ready) {
        cleanupCenterStableFramesRef.current += 1
        cleanupScrollStableFramesRef.current += 1
      } else {
        cleanupCenterStableFramesRef.current = 0
        cleanupScrollStableFramesRef.current = 0
      }
      const stableFrameCount = Math.min(
        cleanupCenterStableFramesRef.current,
        cleanupScrollStableFramesRef.current
      )
      const readyStable = stableFrameCount >= ZOOM_HANDOFF.revealGateStableFrames
      const timedOut = handoffStateRef.current.staleLayerActive
        ? elapsed >= hardMaxWaitMs
        : elapsed >= maxWaitMs
      const shouldPrepareReveal = cleanupRevealPreparedRef.current || readyStable || timedOut
      if (shouldPrepareReveal) {
        if (!cleanupRevealPreparedRef.current) {
          resetTransformToIdentityNow()
          setVisualTransformAttr(false)
          markRevealEdgeGestureOffRef.current()
          setGestureZoomingAttr(false)
          const laggingNodes = readiness.laggingNodes
          setCommitFallbackNodes(laggingNodes)
          armPostCommitPanIfNeeded(laggingNodes.length)
          snapHorizontalAfterCommit(expectedScale)
          syncCommitFallbackForVisiblePages(expectedScale)
          cleanupRevealPreparedRef.current = true
        }

        forceHorizontalSnapForNarrowCenterPage({ allowDuringTransform: true })
        syncCommitFallbackForVisiblePages(expectedScale)
        finalizeReveal(states)
        return
      }
      gestureCleanupRafRef.current = requestAnimationFrame(check)
    }
    gestureCleanupRef.current = setTimeout(() => {
      if (!isCurrentCleanup()) return
      gestureCleanupRef.current = null
      check()
    }, clearDelayMs)
  }, [
    advanceZoomHandoff,
    armPostCommitPanIfNeeded,
    cancelGestureCleanup,
    clearStaleLayer,
    enforceNarrowCommitConvergence,
    forceHorizontalSnapForNarrowCenterPage,
    getRevealEdgeProbeWindow,
    getHandoffReadiness,
    resetTransformToIdentityNow,
    setGestureZoomingAttr,
    setCommitFallbackNodes,
    setVisualTransformAttr,
    shouldCollectRevealEdgeProbe,
    snapHorizontalAfterCommit,
    syncCommitFallbackForVisiblePages
  ])
  const clampScrollLeftToBounds = useCallback((outer: HTMLDivElement) => {
    const maxLeft = Math.max(0, outer.scrollWidth - outer.clientWidth)
    const clampedLeft = Math.min(Math.max(0, outer.scrollLeft), maxLeft)
    if (clampedLeft !== outer.scrollLeft) outer.scrollLeft = clampedLeft
  }, [])
  const reclampHorizontalAfterLayout = useCallback((outer: HTMLDivElement) => {
    requestAnimationFrame(() => {
      if (!outer.isConnected) return
      clampScrollLeftToBounds(outer)
      forceHorizontalSnapForNarrowCenterPage()
      requestAnimationFrame(() => {
        if (!outer.isConnected) return
        clampScrollLeftToBounds(outer)
        forceHorizontalSnapForNarrowCenterPage()
      })
    })
  }, [clampScrollLeftToBounds, forceHorizontalSnapForNarrowCenterPage])
  const maxNativePageWidth = useMemo(() => {
    if (!pageRegistry || pageRegistry.length === 0) return 0
    let maxWidth = 0
    for (const page of pageRegistry) {
      if (page.nativeWidth > maxWidth) maxWidth = page.nativeWidth
    }
    return maxWidth
  }, [pageRegistry])
  const syncInnerMinWidthForScale = useCallback((scale: number) => {
    const outer = outerRef.current
    const inner = innerRef.current
    if (!outer || !inner) return
    const lockedWidth = handoffStateRef.current.widthLockPx ?? 0
    if (maxNativePageWidth <= 0 && lockedWidth <= 0) {
      inner.style.minWidth = ''
      return
    }
    const expectedWidth =
      maxNativePageWidth > 0 ? Math.max(0, Math.ceil(maxNativePageWidth * Math.max(scale, 0.0001))) : 0
    const effectiveWidth = Math.max(expectedWidth, lockedWidth)
    const nextMinWidth = effectiveWidth > outer.clientWidth + 0.5 ? `${effectiveWidth}px` : ''
    if (inner.style.minWidth !== nextMinWidth) {
      inner.style.minWidth = nextMinWidth
    }
  }, [maxNativePageWidth])
  const releaseZoomWidthLockNow = useCallback(() => {
    clearZoomWidthReleaseTimer()
    if (handoffStateRef.current.widthLockPx == null) return
    advanceZoomHandoff({ widthLockPx: null })
    const scale = Number.isFinite(targetScaleRef.current) ? targetScaleRef.current : DEFAULT_SCALE
    syncInnerMinWidthForScale(scale)
    const outer = outerRef.current
    if (!outer) return
    const maxLeft = Math.max(0, outer.scrollWidth - outer.clientWidth)
    const clampedLeft = Math.min(Math.max(0, outer.scrollLeft), maxLeft)
    if (Math.abs(clampedLeft - outer.scrollLeft) > 0.5) {
      outer.scrollLeft = clampedLeft
    }
    forceHorizontalSnapForNarrowCenterPage({ allowDuringTransform: true })
  }, [
    advanceZoomHandoff,
    clearZoomWidthReleaseTimer,
    forceHorizontalSnapForNarrowCenterPage,
    syncInnerMinWidthForScale
  ])
  useEffect(() => {
    releaseZoomWidthLockNowRef.current = releaseZoomWidthLockNow
  }, [releaseZoomWidthLockNow])
  useEffect(() => {
    const target = Number.isFinite(targetScaleRef.current) ? targetScaleRef.current : DEFAULT_SCALE
    syncInnerMinWidthForScale(target)
  }, [containerSize.width, syncInnerMinWidthForScale])
  const getOuterScrollContainer = useCallback(() => outerRef.current, [])
  const TILE_FIRST_ZOOM_PATH = true
  const {
    pdfScale,
    cssScale,
    isZooming,
    resetZoom,
    setScale,
    wheelListenerRef
  } = useZoomGesture({
    getScrollContainer: getOuterScrollContainer,
    targetRef: outerRef,
    transformRef,
    contentRef: innerRef,
    baseContentWidth: maxNativePageWidth,
    onCommitScroll: (left, top, meta) => {
      const lockAnchor = !(meta?.preserveNarrowHorizontalScroll ?? false)
      const anchorLockMs = lockAnchor ? ZOOM_HANDOFF.anchorLockWideMs : 0
      advanceZoomHandoff({
        pendingScroll: {
          left,
          top,
          lockAnchor,
          anchorLockMs,
          expectedNarrowCommit: meta?.expectedNarrowCommit,
          targetLeftForReveal: meta?.targetLeftForReveal,
          currentCenteringOffset: meta?.currentCenteringOffset,
          nextCenteringOffset: meta?.nextCenteringOffset
        },
        lastCommitPreserveNarrow: !!meta?.preserveNarrowHorizontalScroll,
        lastCommitExpectedNarrow: meta?.expectedNarrowCommit ?? null,
        lastCommitEstimatedContentWidth:
          meta?.estimatedContentWidth && Number.isFinite(meta.estimatedContentWidth)
            ? meta.estimatedContentWidth
            : 0,
        lastCommitViewportWidth:
          meta?.viewportWidth && Number.isFinite(meta.viewportWidth)
            ? meta.viewportWidth
            : 0,
        lastCommitTargetLeftForReveal:
          meta?.targetLeftForReveal != null && Number.isFinite(meta.targetLeftForReveal)
            ? meta.targetLeftForReveal
            : null,
        lastCommitCurrentCenteringOffset:
          meta?.currentCenteringOffset != null && Number.isFinite(meta.currentCenteringOffset)
            ? meta.currentCenteringOffset
            : 0,
        lastCommitNextCenteringOffset:
          meta?.nextCenteringOffset != null && Number.isFinite(meta.nextCenteringOffset)
            ? meta.nextCenteringOffset
            : 0
      })
      if (lockAnchor) {
        setPostCommitAnchorTarget(left, anchorLockMs)
      } else {
        setPostCommitAnchorTarget(null)
      }
    },
    onScaleChange: (_oldScale: number, newScale: number, source) => {
      zoomMetricsSourceRef.current = source ?? 'unknown'
      skipScrollAdjustRef.current = true
      targetScaleRef.current = newScale
      syncInnerMinWidthForScale(newScale)
      TileCoordinator.cancelExceptScale(newScale, 0.0005)
    },
    onInteractionStateChange: (active, mode) => {
      if (active) {
        zoomMetricsInteractionIdRef.current += 1
        zoomMetricsSourceRef.current = mode === 'gesture' ? 'gesture' : 'wheel'
      }
      if (active) {
        if (gestureSnapshotCleanupRef.current) {
          clearTimeout(gestureSnapshotCleanupRef.current)
          gestureSnapshotCleanupRef.current = null
        }
        if (gestureSnapshotReleaseRafRef.current != null) {
          cancelAnimationFrame(gestureSnapshotReleaseRafRef.current)
          gestureSnapshotReleaseRafRef.current = null
        }
      }
      TileCoordinator.setInteractionActive(active)
      if (active) {
        setAutoFit(false)
        lockZoomWidthForCommit()
        setPostCommitAnchorTarget(null)
        clearStaleLayer()
        clearPostCommitPanGuard()
        setGestureZoomingAttr(true)
        setVisualTransformAttr(true)
        advanceZoomHandoff({
          phase: 'gesture-active',
          pendingScroll: null,
          anchorLeft: null,
          anchorLockUntilMs: 0,
          lastCommitPreserveNarrow: null,
          lastCommitExpectedNarrow: null,
          lastCommitEstimatedContentWidth: 0,
          lastCommitViewportWidth: 0,
          lastCommitTargetLeftForReveal: null,
          lastCommitCurrentCenteringOffset: 0,
          lastCommitNextCenteringOffset: 0,
          revealEdgeTs: 0,
          firstExposedDriftPx: null,
          lastStableDriftTs: 0,
          cleanupStartedAtMs: 0,
          snapshotReleaseStartedAtMs: 0
        })
        cancelGestureCleanup()
        if (TILE_FIRST_ZOOM_PATH) {
          gestureSnapshotLoopActiveRef.current = true
          if (gestureSnapshotRafRef.current != null) {
            cancelAnimationFrame(gestureSnapshotRafRef.current)
            gestureSnapshotRafRef.current = null
          }
          const tick = () => {
            gestureSnapshotRafRef.current = null
            if (!gestureSnapshotLoopActiveRef.current) return
            const transformEl = transformRef.current
            const contentEl = containerRef.current
            if (!transformEl || !contentEl) {
              gestureSnapshotRafRef.current = requestAnimationFrame(tick)
              return
            }
            const ratioVar = transformEl.style.getPropertyValue('--zoom-scale').trim()
            const parsed = Number.parseFloat(ratioVar)
            const ratio = Number.isFinite(parsed) && parsed > 0 ? parsed : 1
            gestureSnapshotLastRatioRef.current = ratio
            const ratioDelta = Math.abs(ratio - 1)
            if (ratioDelta >= SNAPSHOT_GESTURE_START_DELTA) {
              if (!gestureSnapshotActiveRef.current) {
                startGestureSnapshot(undefined, undefined, ratio)
              } else {
                updateGestureSnapshot(ratio)
                maybeRecaptureGestureSnapshot(ratio)
              }
            } else if (gestureSnapshotActiveRef.current) {
              updateGestureSnapshot(ratio)
            }
            gestureSnapshotRafRef.current = requestAnimationFrame(tick)
          }
          gestureSnapshotRafRef.current = requestAnimationFrame(tick)
        }
        return
      }
      gestureSnapshotLoopActiveRef.current = false
      if (gestureSnapshotRafRef.current != null) {
        cancelAnimationFrame(gestureSnapshotRafRef.current)
        gestureSnapshotRafRef.current = null
      }
      if (gestureSnapshotActiveRef.current) {
        releaseGestureSnapshot(targetScaleRef.current)
      }
      if (TILE_FIRST_ZOOM_PATH) {
        if (handoffStateRef.current.pendingScroll) {
          tileFirstFinalizeAfterLayoutRef.current = true
          return
        }
        finalizeTileFirstHandoff(targetScaleRef.current)
        return
      }
      scheduleGestureCleanup(targetScaleRef.current)
    },
    shouldCommitInteraction: ({ elapsedMs }) => {
      if (TILE_FIRST_ZOOM_PATH) return true
      const readiness = getHandoffReadiness(targetScaleRef.current)
      if (readiness.ready || readiness.centerFallbackReady) return true
      // Bound waiting to keep interactions deterministic under load.
      return elapsedMs >= ZOOM_HANDOFF.snapshotReleaseCrispWaitMs
    },
    commitMaxWaitMs: TILE_FIRST_ZOOM_PATH ? 320 : ZOOM_HANDOFF.cleanupHardMaxWaitMs,
    onCommitTransform: TILE_FIRST_ZOOM_PATH ? undefined : ((ratio, source, _originX, _originY) => {
      if (source === 'programmatic') return
      const transformEl = transformRef.current
      if (!transformEl) return
      setVisualTransformAttr(true)
      const currentRatioVar = transformEl.style.getPropertyValue('--zoom-scale').trim()
      const currentRatio = Number.parseFloat(currentRatioVar)
      const normalizedRatio = Math.round(ratio * 10000) / 10000
      const commitRatio =
        Number.isFinite(normalizedRatio) && normalizedRatio > 0
          ? normalizedRatio
          : (
              Number.isFinite(currentRatio) && currentRatio > 0
                ? currentRatio
                : 1
            )
      transformEl.style.transition = 'none'
      transformEl.style.setProperty('--zoom-scale', String(commitRatio))
      transformEl.style.setProperty('--zoom-tx', '0px')
      transformEl.style.setProperty('--zoom-ty', '0px')
      advanceZoomHandoff({ deferredTransformReset: true })
    }),
    shouldResetTransform: TILE_FIRST_ZOOM_PATH ? (() => true) : ((source) => source === 'programmatic'),
    enableZoomCallbacks: !TILE_FIRST_ZOOM_PATH
  })

  useEffect(() => {
    if (!isZooming) {
      if (interactionScaleRef.current !== 1) {
        interactionScaleRef.current = 1
        setInteractionScale(1)
      }
      return () => {}
    }

    let rafId: number | null = null
    let lastEmit = 0
    const sample = () => {
      rafId = null
      const transformEl = transformRef.current
      const ratioVar = transformEl?.style.getPropertyValue('--zoom-scale').trim() ?? ''
      const parsed = Number.parseFloat(ratioVar)
      const ratio = Number.isFinite(parsed) && parsed > 0 ? parsed : 1
      const now = performance.now()
      const delta = Math.abs(ratio - interactionScaleRef.current)
      if (delta >= 0.02 || now - lastEmit >= 120) {
        interactionScaleRef.current = ratio
        setInteractionScale(ratio)
        lastEmit = now
      }
      rafId = requestAnimationFrame(sample)
    }
    rafId = requestAnimationFrame(sample)
    return () => {
      if (rafId != null) cancelAnimationFrame(rafId)
    }
  }, [isZooming])

  const totalContentHeight = useMemo(() => {
    if (!pageRegistry || pageRegistry.length === 0) return 0
    const last = pageRegistry[pageRegistry.length - 1]
    return (last.nativeTop + last.nativeHeight + PAGE_GAP_NATIVE) * pdfScale
  }, [pageRegistry, pdfScale])
  const finalizeTileFirstHandoff = useCallback((expectedScale?: number) => {
    cancelGestureCleanup()
    clearStaleLayer()
    setGestureZoomingAttr(false)
    setVisualTransformAttr(false)
    releaseZoomWidthLockNowRef.current()
    setPostCommitAnchorTarget(null)
    clearPostCommitPanGuard()
    const target = Number.isFinite(expectedScale) ? expectedScale : targetScaleRef.current
    snapHorizontalAfterCommit(target)
    syncCommitFallbackForVisiblePages(target)
    advanceZoomHandoff({
      phase: 'idle',
      staleLayerActive: false,
      deferredTransformReset: false,
      cleanupStartedAtMs: 0,
      snapshotReleaseStartedAtMs: 0
    })
  }, [
    advanceZoomHandoff,
    cancelGestureCleanup,
    clearPostCommitPanGuard,
    clearStaleLayer,
    setGestureZoomingAttr,
    setPostCommitAnchorTarget,
    setVisualTransformAttr,
    snapHorizontalAfterCommit,
    syncCommitFallbackForVisiblePages
  ])
  const applyPendingScrollAfterLayout = useCallback((
    outer: HTMLDivElement,
    scroll: PendingZoomScroll,
    onSettled?: () => void
  ) => {
    const newScale = pdfScale || 1
    const estimatedContentHeight = Math.max(0, Math.round(totalContentHeight))
    const lockedWidth = handoffStateRef.current.widthLockPx ?? 0
    const estimatedContentWidth = Math.max(
      lockedWidth,
      maxNativePageWidth > 0 ? Math.max(0, Math.round(maxNativePageWidth * newScale)) : outer.scrollWidth
    )
    const preferredLeft =
      scroll.expectedNarrowCommit &&
      scroll.targetLeftForReveal != null &&
      Number.isFinite(scroll.targetLeftForReveal)
        ? scroll.targetLeftForReveal
        : scroll.left
    const estimatedMaxTop = Math.max(0, estimatedContentHeight - outer.clientHeight)
    const estimatedMaxLeft = Math.max(0, estimatedContentWidth - outer.clientWidth)
    syncInnerMinWidthForScale(newScale)
    outer.scrollTop = Math.min(Math.max(0, scroll.top), estimatedMaxTop)
    const targetLeft = Math.min(Math.max(0, preferredLeft), estimatedMaxLeft)
    if (scroll.lockAnchor) {
      setPostCommitAnchorTarget(targetLeft, scroll.anchorLockMs)
    } else {
      setPostCommitAnchorTarget(null)
    }
    outer.scrollLeft = targetLeft
    const applyResolvedScroll = () => {
      syncInnerMinWidthForScale(newScale)
      const maxTop = Math.max(0, outer.scrollHeight - outer.clientHeight)
      const maxLeft = Math.max(0, outer.scrollWidth - outer.clientWidth)
      outer.scrollTop = Math.min(Math.max(0, scroll.top), maxTop)
      const clampedLeft = Math.min(Math.max(0, preferredLeft), maxLeft)
      outer.scrollLeft = clampedLeft
      if (scroll.lockAnchor) {
        setPostCommitAnchorTarget(clampedLeft, scroll.anchorLockMs)
      } else {
        setPostCommitAnchorTarget(null)
      }
      reclampHorizontalAfterLayout(outer)
    }
    requestAnimationFrame(() => {
      if (!outer.isConnected) return
      applyResolvedScroll()
      requestAnimationFrame(() => {
        if (!outer.isConnected) return
        // A second settle pass absorbs delayed viewport-size changes when
        // overflow thresholds are crossed during zoom commit.
        applyResolvedScroll()
        onSettled?.()
      })
    })
  }, [
    maxNativePageWidth,
    pdfScale,
    reclampHorizontalAfterLayout,
    setPostCommitAnchorTarget,
    syncInnerMinWidthForScale,
    totalContentHeight
  ])

  useEffect(
    () => () => {
      setGestureZoomingAttr(false)
      setVisualTransformAttr(false)
      clearPostCommitPanGuard()
      gestureSnapshotLoopActiveRef.current = false
      if (gestureSnapshotRafRef.current != null) {
        cancelAnimationFrame(gestureSnapshotRafRef.current)
        gestureSnapshotRafRef.current = null
      }
      if (gestureSnapshotReleaseRafRef.current != null) {
        cancelAnimationFrame(gestureSnapshotReleaseRafRef.current)
        gestureSnapshotReleaseRafRef.current = null
      }
      if (gestureSnapshotCleanupRef.current) {
        clearTimeout(gestureSnapshotCleanupRef.current)
        gestureSnapshotCleanupRef.current = null
      }
      gestureSnapshotReleaseActiveRef.current = false
      gestureSnapshotScrollAbortRef.current = false
      TileCoordinator.setInteractionActive(false)
      cancelGestureCleanup()
      clearStaleLayer()
      stopRevealEdgeProbe()
      clearZoomWidthReleaseTimer()
      advanceZoomHandoff({
        pendingScroll: null,
        anchorLeft: null,
        anchorLockUntilMs: 0,
        lastCommitPreserveNarrow: null,
        lastCommitExpectedNarrow: null,
        lastCommitEstimatedContentWidth: 0,
        lastCommitViewportWidth: 0,
        lastCommitTargetLeftForReveal: null,
        lastCommitCurrentCenteringOffset: 0,
        lastCommitNextCenteringOffset: 0,
        revealEdgeTs: 0,
        firstExposedDriftPx: null,
        lastStableDriftTs: 0,
        widthLockPx: null,
        staleLayerActive: false,
        deferredTransformReset: false,
        cleanupStartedAtMs: 0,
        phase: 'idle'
      })
    },
    [
      advanceZoomHandoff,
      cancelGestureCleanup,
      clearPostCommitPanGuard,
      clearStaleLayer,
      clearZoomWidthReleaseTimer,
      stopRevealEdgeProbe,
      setGestureZoomingAttr,
      setVisualTransformAttr
    ]
  )

  useEffect(() => {
    const outer = outerRef.current
    if (!outer) return
    const onScroll = () => {
      const content = containerRef.current
      if (!content) return
      if (content.getAttribute('data-post-commit-pan') !== 'true') return
      const anchorTarget = handoffStateRef.current.anchorLeft
      if (
        anchorTarget != null &&
        performance.now() <= handoffStateRef.current.anchorLockUntilMs &&
        Math.abs(outer.scrollLeft - anchorTarget) > 8
      ) {
        setPostCommitAnchorTarget(null)
      }
      forceHorizontalSnapForNarrowCenterPage()
      syncCommitFallbackForVisiblePages(targetScaleRef.current)
      startPostCommitPanGuard(ZOOM_HANDOFF.postCommitGuardScrollRefreshMs)
    }
    outer.addEventListener('scroll', onScroll, { passive: true })
    return () => outer.removeEventListener('scroll', onScroll)
  }, [
    forceHorizontalSnapForNarrowCenterPage,
    pdfDocument,
    setPostCommitAnchorTarget,
    startPostCommitPanGuard,
    syncCommitFallbackForVisiblePages
  ])

  useEffect(() => {
    const outer = outerRef.current
    const track = scrollbarTrackRef.current
    if (!outer || !track) return
    let frame: number | null = null

    const update = () => {
      frame = null
      const trackHeight = track.clientHeight
      const viewport = outer.clientHeight
      const contentHeight = Math.max(totalContentHeight, viewport)
      if (trackHeight <= 0 || viewport <= 0) return
      const ratio = viewport / contentHeight
      const thumbHeight = Math.max(36, Math.round(trackHeight * ratio))
      const maxThumbTop = Math.max(0, trackHeight - thumbHeight)
      const maxScroll = Math.max(1, contentHeight - viewport)
      const thumbTop = maxThumbTop * (outer.scrollTop / maxScroll)
      setScrollbarState((prev) => {
        if (prev.thumbTop === thumbTop && prev.thumbHeight === thumbHeight) return prev
        return { thumbTop, thumbHeight }
      })
    }

    const onScroll = () => {
      if (frame != null) return
      frame = requestAnimationFrame(update)
    }

    update()
    outer.addEventListener('scroll', onScroll)
    const ro = new ResizeObserver(update)
    ro.observe(track)
    ro.observe(outer)
    return () => {
      outer.removeEventListener('scroll', onScroll)
      ro.disconnect()
      if (frame != null) cancelAnimationFrame(frame)
    }
  }, [totalContentHeight])

  useLayoutEffect(() => {
    const card = cardRef.current
    if (!card) return
    let raf: number | null = null
    const update = () => {
      if (raf != null) cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        const rect = card.getBoundingClientRect()
        const height = Math.max(0, rect.height - 24)
        if (height <= 0) {
          setScrollbarFrame((prev) => ({ ...prev, visible: false }))
          return
        }
        const width = 10
        const gutter = 4
        const left = rect.right - gutter - width
        const top = rect.top + 12
        setScrollbarFrame({ top, left, height, visible: true })
      })
    }
    update()
    const ro = new ResizeObserver(update)
    ro.observe(card)
    window.addEventListener('resize', update)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', update)
      if (raf != null) cancelAnimationFrame(raf)
    }
  }, [])

  const handleScrollbarTrackMouseDown = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    if (!outerRef.current || !scrollbarTrackRef.current) return
    if ((event.target as HTMLElement).classList.contains('pdf-scrollbar-thumb')) return
    const track = scrollbarTrackRef.current
    const outer = outerRef.current
    const trackRect = track.getBoundingClientRect()
    const trackHeight = track.clientHeight
    const viewport = outer.clientHeight
    const contentHeight = Math.max(totalContentHeight, viewport)
    const maxScroll = Math.max(1, contentHeight - viewport)
    const maxThumbTop = Math.max(0, trackHeight - scrollbarState.thumbHeight)
    if (maxThumbTop === 0) return
    const clickY = event.clientY - trackRect.top
    const nextThumbTop = Math.min(Math.max(clickY - scrollbarState.thumbHeight / 2, 0), maxThumbTop)
    const ratio = nextThumbTop / maxThumbTop
    outer.scrollTop = ratio * maxScroll
  }, [scrollbarState.thumbHeight, totalContentHeight])

  const handleScrollbarThumbMouseDown = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    event.preventDefault()
    event.stopPropagation()
    if (!outerRef.current || !scrollbarTrackRef.current) return
    const track = scrollbarTrackRef.current
    const outer = outerRef.current
    const trackHeight = track.clientHeight
    const viewport = outer.clientHeight
    const contentHeight = Math.max(totalContentHeight, viewport)
    const maxScroll = Math.max(1, contentHeight - viewport)
    const maxTop = Math.max(0, trackHeight - scrollbarState.thumbHeight)
    scrollbarDragRef.current = {
      startY: event.clientY,
      startTop: scrollbarState.thumbTop,
      maxTop,
      maxScroll
    }

    const onMove = (moveEvent: MouseEvent) => {
      if (!scrollbarDragRef.current || !outerRef.current) return
      const delta = moveEvent.clientY - scrollbarDragRef.current.startY
      const nextTop = Math.min(
        Math.max(scrollbarDragRef.current.startTop + delta, 0),
        scrollbarDragRef.current.maxTop
      )
      const ratio = scrollbarDragRef.current.maxTop > 0 ? nextTop / scrollbarDragRef.current.maxTop : 0
      outerRef.current.scrollTop = ratio * scrollbarDragRef.current.maxScroll
    }

    const onUp = () => {
      scrollbarDragRef.current = null
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }

    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }, [scrollbarState.thumbHeight, scrollbarState.thumbTop, totalContentHeight])

  const getHighlightBounds = useCallback((rect: HighlightRect) => {
    const thickness = rect.thickness ?? highlightWidth
    const style = rect.style ?? 'highlight'
    if (style === 'underline') {
      const h = thickness
      const y = rect.y + rect.height - h
      return { x: rect.x, y, width: rect.width, height: h }
    }
    if (style === 'strikethrough') {
      const h = thickness
      const y = rect.y + rect.height / 2 - h / 2
      return { x: rect.x, y, width: rect.width, height: h }
    }
    const targetH = Math.max(rect.height, thickness)
    const y = rect.y - (targetH - rect.height) / 2
    return { x: rect.x, y, width: rect.width, height: targetH }
  }, [highlightWidth])

  const getPagePointAtClient = useCallback((pageNumber: number, clientX: number, clientY: number) => {
    const page = document.querySelector<HTMLElement>(`.page-container[data-page-number="${pageNumber}"]`)
    if (!page) return null
    const rect = page.getBoundingClientRect()
    if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) {
      return null
    }
    const totalScale = Math.max(pdfScale * cssScale, 0.0001)
    return {
      x: (clientX - rect.left) / totalScale,
      y: (clientY - rect.top) / totalScale
    }
  }, [cssScale, pdfScale])

  const findStrokeAnnotationAtPoint = useCallback((clientX: number, clientY: number) => {
    const totalScale = Math.max(pdfScale * cssScale, 0.0001)
    const pageNodes = document.querySelectorAll<HTMLElement>('.page-container[data-page-number]')
    for (const page of pageNodes) {
      const rect = page.getBoundingClientRect()
      if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) {
        continue
      }
      const pageNumber = Number(page.dataset.pageNumber)
      if (pageNumber <= 0) return null
      const point = {
        x: (clientX - rect.left) / totalScale,
        y: (clientY - rect.top) / totalScale
      }
      const pageAnnotations = annotations.get(pageNumber) || []
      for (let idx = pageAnnotations.length - 1; idx >= 0; idx -= 1) {
        const annotation = pageAnnotations[idx]
        if (annotation.type === 'text') continue
        const hit = annotation.strokes.some((stroke) => {
          const threshold = Math.max(stroke.width, 8 / totalScale)
          return isPointNearStroke(point, stroke.points, threshold)
        })
        if (hit) {
          return { annotation, pageNumber, point }
        }
      }
      return null
    }
    return null
  }, [annotations, cssScale, pdfScale])

  const findHighlightAtPoint = useCallback((clientX: number, clientY: number) => {
    const totalScale = pdfScale * cssScale
    const pageNodes = document.querySelectorAll<HTMLElement>('.page-container[data-page-number]')
    for (const page of pageNodes) {
      const rect = page.getBoundingClientRect()
      if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) {
        continue
      }
      const pageNumber = Number(page.dataset.pageNumber)
      const pageHighlights = highlights.get(pageNumber) || []
      if (pageHighlights.length === 0) return null
      const x = (clientX - rect.left) / totalScale
      const y = (clientY - rect.top) / totalScale
      for (const h of pageHighlights) {
        const bounds = getHighlightBounds(h)
        if (x >= bounds.x && x <= bounds.x + bounds.width && y >= bounds.y && y <= bounds.y + bounds.height) {
          return h
        }
      }
      return null
    }
    return null
  }, [cssScale, getHighlightBounds, highlights, pdfScale])

  const handleCardPointerDown = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    if (event.button === 2) return
    const target = event.target as HTMLElement | null
    if (highlightPanelRef.current && target && highlightPanelRef.current.contains(target)) {
      return
    }
    if (commentPanelRef.current && target && commentPanelRef.current.contains(target)) {
      return
    }
    if (tool === 'screenshot') return
    if (target?.closest('.style-window')) return
    if (target?.closest('.dynamic-island')) return
    if (target?.closest('.page-pill')) return
    if (target?.closest('.comment-anchor') || target?.closest('.comment-popover')) return
    if (isViewOnly) {
      setSelectedHighlightId(null)
      setSelectedCommentId(null)
      setSelectedAnnotationId(null)
      setActiveCommentId(null)
      setCommentMode('view')
      return
    }
    if (tool === 'select') {
      const annotationHit = findStrokeAnnotationAtPoint(event.clientX, event.clientY)
      if (annotationHit) {
        setSelectedAnnotationId(annotationHit.annotation.id)
        setSelectedHighlightId(null)
        setSelectedCommentId(null)
        dragAnnotationRef.current = {
          annotationId: annotationHit.annotation.id,
          pageNumber: annotationHit.pageNumber,
          lastPoint: annotationHit.point
        }
        return
      }
    }
    const hit = findHighlightAtPoint(event.clientX, event.clientY)
    if (hit?.groupId) {
      setSelectedHighlightId(hit.groupId)
      syncHighlightPanel(hit.groupId)
      setSelectedCommentId(null)
      setSelectedAnnotationId(null)
      return
    }
    setSelectedHighlightId(null)
    setSelectedCommentId(null)
    setSelectedAnnotationId(null)
    if (activeCommentId) {
      setActiveCommentId(null)
      setCommentMode('view')
    }
  }, [activeCommentId, findHighlightAtPoint, findStrokeAnnotationAtPoint, isViewOnly, syncHighlightPanel, tool])

  useEffect(() => {
    const handleMove = (event: MouseEvent) => {
      const drag = dragAnnotationRef.current
      if (!drag || isViewOnly || tool !== 'select') return
      const current = getPagePointAtClient(drag.pageNumber, event.clientX, event.clientY)
      if (!current) return
      const dx = current.x - drag.lastPoint.x
      const dy = current.y - drag.lastPoint.y
      if (Math.abs(dx) < 0.0001 && Math.abs(dy) < 0.0001) return
      moveAnnotation(drag.annotationId, { x: dx, y: dy })
      dragAnnotationRef.current = { ...drag, lastPoint: current }
    }

    const handleUp = () => {
      dragAnnotationRef.current = null
    }

    window.addEventListener('mousemove', handleMove)
    window.addEventListener('mouseup', handleUp)
    return () => {
      window.removeEventListener('mousemove', handleMove)
      window.removeEventListener('mouseup', handleUp)
    }
  }, [getPagePointAtClient, isViewOnly, moveAnnotation, tool])

  useEffect(() => {
    if (!openRequest?.path) return
    loadPDF(openRequest.path).catch((error) => {
      console.error('Failed to open PDF from files list:', error)
    })
    loadAnnotations(openRequest.path).catch((error) => {
      console.error('Failed to load annotations:', error)
    })
  }, [openRequest?.nonce, loadPDF, loadAnnotations])

  const prevScale = useRef(DEFAULT_SCALE)

  useEffect(() => {
    if (!pdfDocument || !pageRegistry || pageRegistry.length === 0) return
    if (isZooming) return
    const start = visibleRangeRef.current.start
    const stop = visibleRangeRef.current.stop
    const visiblePageIndices: number[] = []
    for (let i = start; i <= stop; i++) visiblePageIndices.push(i)
    const widths = pageRegistry.map((page) => page.nativeWidth)
    const heights = pageRegistry.map((page) => page.nativeHeight)
    TileCoordinator.updateZoomDirection(pdfScale)
    if (visiblePageIndices.length > 0) {
      TileCoordinator.preloadAdjacentScales(pdfScale, visiblePageIndices, widths, heights)
    }
  }, [isZooming, pdfDocument, pageRegistry, pdfScale])

  const outerRefCallback = useCallback((node: HTMLDivElement | null) => {
    outerRef.current = node
    wheelListenerRef(node)
  }, [wheelListenerRef])

  useLayoutEffect(() => {
    if (!listRef.current) return
    const outer = outerRef.current
    if (!outer) return

    const oldScale = prevScale.current || 1
    const newScale = pdfScale || 1
    if (newScale === oldScale) return
    syncInnerMinWidthForScale(newScale)

    try {
      // Recompute item sizes without forcing an immediate list re-render.
      // The surrounding scale state update already causes render; this avoids
      // an extra disruptive pass that can fight manual scroll anchoring.
      listRef.current?.resetAfterIndex(0, true)
    } catch {}

    if (handoffStateRef.current.pendingScroll) {
      const pending = handoffStateRef.current.pendingScroll
      advanceZoomHandoff({ pendingScroll: null })
      expectedCenterIndexRef.current = null
      prevScale.current = newScale
      applyPendingScrollAfterLayout(outer, pending, () => {
        if (!TILE_FIRST_ZOOM_PATH || !tileFirstFinalizeAfterLayoutRef.current) return
        tileFirstFinalizeAfterLayoutRef.current = false
        finalizeTileFirstHandoff(newScale)
      })
      return
    }

    if (skipScrollAdjustRef.current) {
      skipScrollAdjustRef.current = false
      setPostCommitAnchorTarget(null)
      reclampHorizontalAfterLayout(outer)
      prevScale.current = newScale
      if (TILE_FIRST_ZOOM_PATH && tileFirstFinalizeAfterLayoutRef.current) {
        tileFirstFinalizeAfterLayoutRef.current = false
        finalizeTileFirstHandoff(newScale)
      }
      return
    }

    const ratio = newScale / oldScale
    outer.scrollTop = outer.scrollTop * ratio
    if (outer.scrollWidth > outer.clientWidth) {
      outer.scrollLeft = outer.scrollLeft * ratio
    }
    setPostCommitAnchorTarget(null)
    reclampHorizontalAfterLayout(outer)
    prevScale.current = newScale
    if (TILE_FIRST_ZOOM_PATH && tileFirstFinalizeAfterLayoutRef.current) {
      tileFirstFinalizeAfterLayoutRef.current = false
      finalizeTileFirstHandoff(newScale)
    }
  }, [
    advanceZoomHandoff,
    applyPendingScrollAfterLayout,
    finalizeTileFirstHandoff,
    pdfScale,
    reclampHorizontalAfterLayout,
    setPostCommitAnchorTarget,
    syncInnerMinWidthForScale
  ])

  const selectedAnnotation = useMemo(() => {
    if (!selectedAnnotationId) return null
    for (const pageAnnotations of annotations.values()) {
      const found = pageAnnotations.find((annotation) => annotation.id === selectedAnnotationId)
      if (found) return found
    }
    return null
  }, [annotations, selectedAnnotationId])

  useEffect(() => {
    if (!activeCommentId) return
    for (const pageComments of comments.values()) {
      if (pageComments.some((comment) => comment.id === activeCommentId)) {
        return
      }
    }
    setActiveCommentId(null)
    setCommentMode('view')
  }, [comments, activeCommentId])

  useEffect(() => {
    const textBox = selectedAnnotation?.textBox
    if (!textBox) return
    setTextBackgroundColor(textBox.style.backgroundColor)
    setTextColor(textBox.style.textColor)
    setTextFontFamily(textBox.style.fontFamily)
    setTextFontSize(textBox.style.fontSize)
    setTextRounded(textBox.style.rounded)
    setTextFramed(textBox.style.framed)
  }, [selectedAnnotation])

  const {
    selection: textSelection,
    selectedText,
    toolbarPosition,
    clearSelection
  } = useSelectionPosition(containerRef, {
    enabled: tool === 'select' && !!pdfDocument && !isViewOnly
  })

  useEffect(() => {
    if (!isViewOnly) return
    setTool('select')
    setSelectedHighlightId(null)
    setSelectedCommentId(null)
    setSelectedAnnotationId(null)
    setActiveCommentId(null)
    setCommentMode('view')
    dragAnnotationRef.current = null
    clearSelection()
  }, [isViewOnly, setTool, clearSelection])

  useEffect(() => {
    if (tool !== 'screenshot') {
      clearScreenshotState()
      return
    }
    clearSelection()
    setSelectedHighlightId(null)
    setSelectedCommentId(null)
    setSelectedAnnotationId(null)
    setActiveCommentId(null)
    setCommentMode('view')
  }, [clearScreenshotState, clearSelection, tool])

  useEffect(() => {
    return () => {
      if (screenshotStatusTimeoutRef.current) {
        clearTimeout(screenshotStatusTimeoutRef.current)
      }
    }
  }, [])

  const handleHighlightFromToolbar = useCallback(() => {
    const sel = window.getSelection()
    if (!sel || sel.isCollapsed) return
    const pageContainers = document.querySelectorAll<HTMLElement>('.page-container[data-page-number]')
    for (const container of pageContainers) {
      const pageNumber = parseInt(container.dataset.pageNumber || '0', 10)
      if (pageNumber <= 0) continue
      const pageRect = container.getBoundingClientRect()
      const rects = getHighlightRectsFromSelection(sel, pageRect, pdfScale, cssScale)
      if (rects.length > 0) {
        const groupId = addHighlights(pageNumber, rects)
        if (groupId) {
          setSelectedHighlightId(groupId)
          syncHighlightPanel(groupId)
          setSelectedAnnotationId(null)
        }
      }
    }
    sel.removeAllRanges()
    clearSelection()
  }, [pdfScale, cssScale, addHighlights, clearSelection, syncHighlightPanel])

  const handleCopyFromToolbar = useCallback(() => {
    if (selectedText) {
      navigator.clipboard.writeText(selectedText).catch(console.error)
    }
  }, [selectedText])

  const handleCancelScreenshot = useCallback(() => {
    clearScreenshotState()
    setTool('select')
  }, [clearScreenshotState, setTool])

  const handleCaptureScreenshotSelection = useCallback(
    async (selection: ScreenshotSelectionRect) => {
      const container = containerRef.current
      if (!container) return
      const containerRect = container.getBoundingClientRect()
      const width = Math.max(1, Math.round(selection.width))
      const height = Math.max(1, Math.round(selection.height))
      const x = Math.round(containerRect.left + selection.x)
      const y = Math.round(containerRect.top + selection.y)
      try {
        const result = await window.api.screenshotCapture({
          x,
          y,
          width,
          height,
          copyToClipboard: true
        })
        setScreenshotPngBase64(result.pngBase64)
        showScreenshotStatus('Copied to clipboard')
      } catch (error) {
        console.error('Failed to capture screenshot:', error)
        showScreenshotStatus('Screenshot failed')
      }
    },
    [showScreenshotStatus]
  )

  const handleScreenshotAskAI = useCallback(() => {
    if (!screenshotPngBase64) {
      showScreenshotStatus('Capture an area first')
      return
    }
    alert('Ask AI for screenshots is coming soon!')
  }, [screenshotPngBase64, showScreenshotStatus])

  const handleScreenshotSaveToDesktop = useCallback(async () => {
    if (!screenshotPngBase64) {
      showScreenshotStatus('Capture an area first')
      return
    }
    try {
      const savedPath = await window.api.screenshotSaveDesktop({ pngBase64: screenshotPngBase64 })
      console.log('Screenshot saved to desktop:', savedPath)
      showScreenshotStatus('Saved to Desktop')
    } catch (error) {
      console.error('Failed to save screenshot to desktop:', error)
      showScreenshotStatus('Save failed')
    }
  }, [screenshotPngBase64, showScreenshotStatus])

  const handleScreenshotSaveToNote = useCallback(async () => {
    if (!screenshotPngBase64) {
      showScreenshotStatus('Capture an area first')
      return
    }
    try {
      const savedPath = await window.api.screenshotSaveToNote({ pngBase64: screenshotPngBase64 })
      console.log('Screenshot saved to notes:', savedPath)
      onFilesystemChange?.()
      showScreenshotStatus('Saved to Note')
    } catch (error) {
      console.error('Failed to save screenshot to note:', error)
      showScreenshotStatus('Save failed')
    }
  }, [onFilesystemChange, screenshotPngBase64, showScreenshotStatus])

  const handleAddHighlight = useCallback((pageNumber: number, rects: HighlightRect[]) => {
    const groupId = addHighlights(pageNumber, rects)
    if (groupId) {
      setSelectedHighlightId(groupId)
      syncHighlightPanel(groupId)
      setSelectedAnnotationId(null)
    }
    return groupId
  }, [addHighlights, syncHighlightPanel])

  const handleCreateTextAnnotation = useCallback((pageNumber: number, point: Point) => {
    const textBox: TextBoxAnnotation = {
      x: point.x,
      y: point.y,
      width: TEXT_BOX_DEFAULT_WIDTH,
      height: TEXT_BOX_DEFAULT_HEIGHT,
      text: '',
      style: {
        backgroundColor: textBackgroundColor,
        textColor: textColor,
        fontFamily: textFontFamily,
        fontSize: textFontSize,
        rounded: textRounded,
        framed: textFramed
      }
    }
    const annotationId = addTextAnnotation(pageNumber, textBox)
    if (annotationId) {
      setSelectedAnnotationId(annotationId)
      setSelectedHighlightId(null)
      setSelectedCommentId(null)
    }
    return annotationId
  }, [
    addTextAnnotation,
    textBackgroundColor,
    textColor,
    textFontFamily,
    textFontSize,
    textRounded,
    textFramed
  ])

  const handleUpdateSelectedTextStyle = useCallback(
    (styleUpdates: Partial<TextBoxAnnotation['style']>) => {
      if (!selectedAnnotationId) return
      const target = selectedAnnotation
      if (!target || target.type !== 'text' || !target.textBox) return
      updateTextAnnotation(selectedAnnotationId, { style: styleUpdates })
    },
    [selectedAnnotation, selectedAnnotationId, updateTextAnnotation]
  )

  const handleDeleteSelectedAnnotation = useCallback(() => {
    if (!selectedAnnotationId) return
    deleteAnnotation(selectedAnnotationId)
    setSelectedAnnotationId(null)
  }, [deleteAnnotation, selectedAnnotationId])

  const handleExplain = useCallback(() => {
    console.log('Explain:', selectedText)
    alert('Explain feature coming soon!')
  }, [selectedText])

  const handleAskAI = useCallback(() => {
    console.log('Ask AI:', selectedText)
    alert('Ask AI feature coming soon!')
  }, [selectedText])

  const handleComment = useCallback(() => {
    const selection = window.getSelection()
    if (!selection || selection.isCollapsed) return
    const pageContainers = document.querySelectorAll<HTMLElement>('.page-container[data-page-number]')
    const pageAnchors: Array<{ pageNumber: number; rects: HighlightRect[] }> = []
    for (const container of pageContainers) {
      const pageNumber = parseInt(container.dataset.pageNumber || '0', 10)
      if (pageNumber <= 0) continue
      const pageRect = container.getBoundingClientRect()
      const rects = getHighlightRectsFromSelection(selection, pageRect, pdfScale, cssScale)
      if (rects.length > 0) {
        pageAnchors.push({ pageNumber, rects })
      }
    }
    if (pageAnchors.length === 0) return
    const now = Date.now()
    const createdIds: string[] = []
    pageAnchors.forEach(({ pageNumber, rects }) => {
      const id = generateId()
      addComment({
        id,
        pageNumber,
        rects,
        annotationStyle: {
          color: COMMENT_DEFAULT_COLOR,
          opacity: COMMENT_DEFAULT_OPACITY,
          thickness: COMMENT_DEFAULT_THICKNESS,
          style: COMMENT_DEFAULT_STYLE
        },
        text: '',
        selectedText,
        snapshot: null,
        createdAt: now,
        updatedAt: now
      })
      createdIds.push(id)
    })
    window.getSelection()?.removeAllRanges()
    clearSelection()
    const nextId = createdIds[0] ?? null
    setActiveCommentId(nextId)
    setCommentMode(nextId ? 'edit' : 'view')
    setTool('select')
    setSelectedCommentId(null)
    setSelectedAnnotationId(null)
  }, [addComment, selectedText, pdfScale, cssScale, clearSelection, setTool])

  const handleOpenComment = useCallback((commentId: string, options?: { mode?: 'view' | 'edit' }) => {
    setActiveCommentId(commentId)
    setCommentMode(options?.mode ?? 'view')
    setSelectedHighlightId(null)
    setSelectedCommentId(null)
    setSelectedAnnotationId(null)
  }, [])

  const handleOpenCommentStyle = useCallback((commentId: string) => {
    setSelectedHighlightId(null)
    setSelectedCommentId(commentId)
    setSelectedAnnotationId(null)
    syncCommentPanel(commentId)
  }, [syncCommentPanel])

  const handleCloseComment = useCallback(() => {
    setActiveCommentId(null)
    setCommentMode('view')
    setTool('select')
  }, [setTool])

  const handleCommentSnapshotChange = useCallback((commentId: string, snapshot: unknown | null, text: string) => {
    updateComment(commentId, { snapshot, text })
  }, [updateComment])

  const handleCommentModeChange = useCallback((mode: 'view' | 'edit') => {
    setCommentMode(mode)
  }, [])

  useLayoutEffect(() => {
    const updateCardWidth = () => {
      if (cardRef.current) {
        setCardWidth(cardRef.current.clientWidth)
      }
    }
    updateCardWidth()
    const obs = new ResizeObserver(updateCardWidth)
    if (cardRef.current) obs.observe(cardRef.current)
    return () => obs.disconnect()
  }, [])

  const fitToWidthScale = useMemo(() => {
    if (!pageDimensions || cardWidth === 0) return DEFAULT_SCALE
    const available = Math.max(0, cardWidth - 2)
    return Math.min(Math.max(available / pageDimensions.width, MIN_SCALE), MAX_SCALE)
  }, [cardWidth, pageDimensions])

  useEffect(() => {
    if (autoFit && pdfDocument && pageDimensions && cardWidth > 0) {
      setScale(fitToWidthScale)
    }
  }, [autoFit, pdfDocument, pageDimensions, cardWidth, fitToWidthScale, setScale])

  useLayoutEffect(() => {
    const container = containerRef.current
    if (!container) return
    let raf: number | null = null

    const applySize = (width: number, height: number, immediate = false) => {
      if (width <= 0 || height <= 0) return
      const next = { width: Math.round(width), height: Math.round(height) }
      const prev = containerSizeRef.current
      if (prev.width === next.width && prev.height === next.height) return
      if (!immediate && isResizingRef.current) {
        pendingContainerSizeRef.current = next
        return
      }
      containerSizeRef.current = next
      setContainerSize(next)
    }

    const updateSize = () => {
      if (raf != null) cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        const rect = container.getBoundingClientRect()
        const isInitial = containerSizeRef.current.width === 0 || containerSizeRef.current.height === 0
        isResizingRef.current = true
        setIsResizing(true)
        if (resizeTimeoutRef.current) {
          clearTimeout(resizeTimeoutRef.current)
        }
        resizeTimeoutRef.current = setTimeout(() => {
          isResizingRef.current = false
          setIsResizing(false)
          if (pendingContainerSizeRef.current) {
            const pending = pendingContainerSizeRef.current
            pendingContainerSizeRef.current = null
            applySize(pending.width, pending.height, true)
          }
        }, 180)
        applySize(rect.width, rect.height, isInitial)
      })
    }

    updateSize()
    const resizeObserver = new ResizeObserver(updateSize)
    resizeObserver.observe(container)
    return () => {
      resizeObserver.disconnect()
      if (raf != null) cancelAnimationFrame(raf)
      if (resizeTimeoutRef.current) {
        clearTimeout(resizeTimeoutRef.current)
        resizeTimeoutRef.current = null
      }
    }
  }, [])

  const commentPopoverMaxWidth = useMemo(
    () => Math.round(Math.max(220, containerSize.width * 0.8)),
    [containerSize.width]
  )
  const commentPopoverMaxHeight = useMemo(
    () => Math.round(Math.max(120, containerSize.height * 0.8)),
    [containerSize.height]
  )
  useEffect(() => {
    if (!zoomDebugEnabled) {
      wheelDebugRef.current = null
      return
    }
    const handler = (event: Event) => {
      const detail = (event as CustomEvent).detail as {
        deltaY?: number
        deltaMode?: number
        wheelGapMs?: number
        ctrlKey?: boolean
        metaKey?: boolean
        accumulated?: number
        nextVisual?: number
      }
      if (!detail || typeof detail !== 'object') return
      wheelDebugRef.current = {
        deltaY: Number(detail.deltaY) || 0,
        deltaMode: Number(detail.deltaMode) || 0,
        wheelGapMs: Number(detail.wheelGapMs) || 0,
        ctrlKey: Boolean(detail.ctrlKey),
        metaKey: Boolean(detail.metaKey),
        accumulated: Number(detail.accumulated) || 0,
        nextVisual: Number(detail.nextVisual) || 0
      }
    }
    window.addEventListener('pdfviewer:zoom-wheel-debug', handler as EventListener)
    return () => {
      window.removeEventListener('pdfviewer:zoom-wheel-debug', handler as EventListener)
    }
  }, [zoomDebugEnabled])
  useEffect(() => {
    if (!(zoomInputDebugEnabled || zoomMetricsEnabled) || typeof window === 'undefined') {
      setZoomInputDebugLog([])
      zoomInputDebugRef.current = null
      return
    }
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<ZoomInputDebugPayload>).detail
      if (!detail) return
      zoomInputDebugRef.current = detail
      if (!zoomInputDebugEnabled) return
      const line = [
        detail.channel,
        detail.allowed === false ? 'blocked' : detail.allowed === true ? 'allowed' : 'info',
        detail.interactionId != null ? `id=${Number(detail.interactionId)}` : '',
        detail.absTsMs != null ? `abs=${Math.round(Number(detail.absTsMs))}` : '',
        detail.elapsedMs != null ? `t=${Math.round(Number(detail.elapsedMs))}ms` : '',
        detail.wheelPacketCount != null || detail.gesturePacketCount != null
          ? `pkt=${Number(detail.wheelPacketCount ?? 0)}/${Number(detail.gesturePacketCount ?? 0)}`
          : '',
        detail.gapMsFromPrevAcceptedWheel != null
          ? `gap=${Math.round(Number(detail.gapMsFromPrevAcceptedWheel))}ms`
          : '',
        detail.latchedContinuation ? 'latched=1' : '',
        detail.latchWindowRemainingMs != null
          ? `latch=${Math.round(Number(detail.latchWindowRemainingMs))}ms`
          : '',
        detail.commitQueuedAt != null ? `cq=${Math.round(Number(detail.commitQueuedAt))}` : '',
        detail.commitAppliedAt != null ? `ca=${Math.round(Number(detail.commitAppliedAt))}` : '',
        `ctrl=${detail.ctrlKey ? 1 : 0}`,
        `meta=${detail.metaKey ? 1 : 0}`,
        `metaDown=${detail.metaPhysicalDown ? 1 : 0}`,
        detail.wheelMode ? `mode=${detail.wheelMode}` : '',
        detail.gain != null ? `gain=${Number(detail.gain).toFixed(2)}` : '',
        detail.onsetBoost != null && Number(detail.onsetBoost) > 1
          ? `onset=${Number(detail.onsetBoost).toFixed(2)}`
          : '',
        detail.deltaY != null ? `dy=${Number(detail.deltaY).toFixed(2)}` : '',
        detail.effectiveDelta != null ? `eff=${Number(detail.effectiveDelta).toFixed(2)}` : '',
        detail.scale != null ? `scale=${Number(detail.scale).toFixed(4)}` : '',
        detail.authority ? `auth=${detail.authority}` : '',
        detail.interactionRestartCause ? `restart=${detail.interactionRestartCause}` : '',
        detail.reason ? `reason=${detail.reason}` : ''
      ]
        .filter(Boolean)
        .join(' ')
      setZoomInputDebugLog((prev) => {
        const next = [...prev, line]
        return next.length > 18 ? next.slice(next.length - 18) : next
      })
    }
    window.addEventListener('pdfviewer:zoom-input-debug', handler as EventListener)
    return () => {
      window.removeEventListener('pdfviewer:zoom-input-debug', handler as EventListener)
    }
  }, [zoomInputDebugEnabled, zoomMetricsEnabled])
  const loadZoomTrace = useCallback((name: string): ZoomTrace | null => {
    if (typeof window === 'undefined') return null
    try {
      const raw = window.localStorage.getItem(`${ZOOM_TRACE_STORAGE_PREFIX}${name}`)
      if (!raw) return null
      const parsed = JSON.parse(raw) as ZoomTrace
      if (!parsed || !Array.isArray(parsed.events)) return null
      return parsed
    } catch {
      return null
    }
  }, [])
  const persistZoomTrace = useCallback((trace: ZoomTrace) => {
    if (typeof window === 'undefined') return
    try {
      const payload = JSON.stringify(trace)
      window.localStorage.setItem(`${ZOOM_TRACE_STORAGE_PREFIX}${trace.name}`, payload)
      window.localStorage.setItem(`${ZOOM_TRACE_STORAGE_PREFIX}last`, payload)
    } catch {
      // Ignore storage errors.
    }
  }, [])
  const startZoomCapture = useCallback(() => {
    if (!zoomCaptureEnabled) return
    zoomCaptureRef.current = {
      name: zoomCaptureName,
      startedAt: performance.now(),
      events: []
    }
    captureMetaKeyDownRef.current = false
    setZoomCaptureCount(0)
    setZoomCaptureLastEvent('')
    setZoomCaptureActive(true)
  }, [zoomCaptureEnabled, zoomCaptureName])
  const stopZoomCapture = useCallback(() => {
    const current = zoomCaptureRef.current
    if (!current) {
      setZoomCaptureActive(false)
      return
    }
    const trace: ZoomTrace = {
      name: current.name,
      createdAt: Date.now(),
      events: current.events
    }
    persistZoomTrace(trace)
    setZoomCaptureCount(current.events.length)
    const last = current.events[current.events.length - 1]
    if (last) {
      setZoomCaptureLastEvent(
        `${last.source ? `${last.source}:` : ''}${last.type} ctrl=${last.ctrlKey ? 1 : 0} meta=${last.metaKey ? 1 : 0} metaDown=${last.metaPhysicalDown ? 1 : 0}`
      )
    }
    zoomCaptureRef.current = null
    setZoomCaptureActive(false)
  }, [persistZoomTrace])
  const clearZoomTrace = useCallback((name: string) => {
    if (typeof window === 'undefined') return
    try {
      window.localStorage.removeItem(`${ZOOM_TRACE_STORAGE_PREFIX}${name}`)
    } catch {
      // Ignore storage errors.
    }
  }, [])
  const exportZoomTrace = useCallback((name: string) => {
    const trace = loadZoomTrace(name)
    if (!trace) return
    const blob = new Blob([JSON.stringify(trace, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `zoom-trace-${trace.name}.json`
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
  }, [loadZoomTrace])
  const stopZoomReplay = useCallback(() => {
    zoomReplayRef.current.active = false
    for (const timeoutId of zoomReplayRef.current.timeouts) {
      clearTimeout(timeoutId)
    }
    zoomReplayRef.current.timeouts = []
    setZoomReplayActive(false)
  }, [])
  const startZoomReplay = useCallback((trace: ZoomTrace) => {
    const outer = outerRef.current
    if (!outer) return
    stopZoomReplay()
    zoomReplayRef.current.active = true
    setZoomReplayActive(true)
    const rect = outer.getBoundingClientRect()
    const fallbackX = rect.left + rect.width / 2
    const fallbackY = rect.top + rect.height / 2
    let maxTs = 0
    for (const entry of trace.events) {
      const delay = Math.max(0, entry.ts)
      maxTs = Math.max(maxTs, delay)
      const timeoutId = window.setTimeout(() => {
        if (!zoomReplayRef.current.active) return
        const target = outerRef.current ?? outer
        if (!target) return
        if (entry.type === 'input-debug') {
          return
        }
        const clientX = Number.isFinite(entry.clientX) ? (entry.clientX as number) : fallbackX
        const clientY = Number.isFinite(entry.clientY) ? (entry.clientY as number) : fallbackY
        if (entry.type === 'wheel') {
          const wheelEvent = new WheelEvent('wheel', {
            bubbles: true,
            cancelable: true,
            deltaY: entry.deltaY ?? 0,
            deltaMode: entry.deltaMode ?? 0,
            clientX,
            clientY,
            ctrlKey: entry.ctrlKey ?? false,
            metaKey: entry.metaKey ?? false
          })
          target.dispatchEvent(wheelEvent)
          return
        }
        if (entry.source === 'pinch') {
          const detail: PinchDetail = {
            type: entry.type === 'gesturestart' ? 'begin' : entry.type === 'gestureend' ? 'end' : 'update',
            scale: entry.scale ?? 1,
            x: clientX,
            y: clientY
          }
          window.dispatchEvent(new CustomEvent('pdfviewer:pinch', { detail }))
          return
        }
        const gestureEvent = new Event(entry.type, { bubbles: true, cancelable: true }) as Event & {
          scale?: number
          clientX?: number
          clientY?: number
        }
        gestureEvent.scale = entry.scale ?? 1
        gestureEvent.clientX = clientX
        gestureEvent.clientY = clientY
        target.dispatchEvent(gestureEvent)
      }, delay)
      zoomReplayRef.current.timeouts.push(timeoutId)
    }
    const stopTimeout = window.setTimeout(() => {
      stopZoomReplay()
    }, Math.max(0, maxTs + 200))
    zoomReplayRef.current.timeouts.push(stopTimeout)
  }, [stopZoomReplay])
  useEffect(() => {
    if (!zoomCaptureEnabled) {
      setZoomCaptureActive(false)
      zoomCaptureRef.current = null
      captureMetaKeyDownRef.current = false
      return
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Meta') captureMetaKeyDownRef.current = true
    }
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === 'Meta') captureMetaKeyDownRef.current = false
    }
    const onBlur = () => {
      captureMetaKeyDownRef.current = false
    }
    const recordEvent = (event: Event) => {
      const current = zoomCaptureRef.current
      if (!current) return
      const now = performance.now()
      const ts = now - current.startedAt
      const metaPhysicalDown = captureMetaKeyDownRef.current
      const nativeTimeStamp = Number(event.timeStamp)
      const isTrusted = !!event.isTrusted
      let logged: ZoomTraceEvent | null = null
      if (event.type === 'wheel') {
        const wheel = event as WheelEvent
        logged = {
          type: 'wheel',
          ts,
          deltaY: wheel.deltaY,
          deltaMode: wheel.deltaMode,
          clientX: wheel.clientX,
          clientY: wheel.clientY,
          ctrlKey: wheel.ctrlKey,
          metaKey: wheel.metaKey,
          metaPhysicalDown,
          nativeTimeStamp: Number.isFinite(nativeTimeStamp) ? nativeTimeStamp : undefined,
          isTrusted,
          note: wheel.metaKey && !wheel.ctrlKey && metaPhysicalDown
            ? 'physical-meta-wheel'
            : wheel.metaKey && !wheel.ctrlKey
              ? 'synthetic-meta-wheel'
              : wheel.ctrlKey
                ? 'ctrl-wheel'
                : 'plain-wheel'
        }
      } else if (event.type === 'pdfviewer:wheel') {
        const detail = (event as CustomEvent<{
          deltaY?: number
          deltaMode?: number
          ctrlKey?: boolean
          metaKey?: boolean
          x?: number | null
          y?: number | null
        }>).detail
        if (!detail) return
        const ctrlKey = detail.ctrlKey !== false
        const metaKey = !!detail.metaKey
        logged = {
          type: 'wheel',
          source: 'pinch',
          ts,
          deltaY: typeof detail.deltaY === 'number' ? detail.deltaY : 0,
          deltaMode: typeof detail.deltaMode === 'number' ? detail.deltaMode : 0,
          clientX: typeof detail.x === 'number' ? detail.x : undefined,
          clientY: typeof detail.y === 'number' ? detail.y : undefined,
          ctrlKey,
          metaKey,
          metaPhysicalDown,
          nativeTimeStamp: Number.isFinite(nativeTimeStamp) ? nativeTimeStamp : undefined,
          isTrusted,
          note: ctrlKey ? 'ctrl-wheel-debug' : metaKey ? 'meta-wheel-debug' : 'wheel-debug'
        }
      } else if (event.type === 'pdfviewer:zoom-input-debug') {
        const detail = (event as CustomEvent<ZoomInputDebugPayload>).detail
        if (!detail) return
        logged = {
          type: 'input-debug',
          source: 'input-debug',
          ts,
          ctrlKey: detail.ctrlKey,
          metaKey: detail.metaKey,
          metaPhysicalDown,
          isTrusted,
          nativeTimeStamp: Number.isFinite(nativeTimeStamp) ? nativeTimeStamp : undefined,
          absTsMs: detail.absTsMs,
          note: detail.reason ? `${detail.channel}:${detail.reason}` : detail.channel,
          inputChannel: detail.channel,
          inputAllowed: detail.allowed,
          inputReason: detail.reason,
          inputAuthority: detail.authority,
          inputWheelMode: detail.wheelMode,
          inputInteractionId: detail.interactionId,
          inputElapsedMs: detail.elapsedMs,
          inputWheelPacketCount: detail.wheelPacketCount,
          inputGesturePacketCount: detail.gesturePacketCount,
          latchedContinuation: detail.latchedContinuation,
          gapMsFromPrevAcceptedWheel: detail.gapMsFromPrevAcceptedWheel,
          latchWindowRemainingMs: detail.latchWindowRemainingMs,
          interactionRestartCause: detail.interactionRestartCause
        }
      } else if (event.type === 'pdfviewer:pinch') {
        const detail = (event as CustomEvent<PinchDetail>).detail
        if (!detail) return
        const mappedType: ZoomTraceEventType =
          detail.type === 'begin'
            ? 'gesturestart'
            : detail.type === 'end'
              ? 'gestureend'
              : 'gesturechange'
        logged = {
          type: mappedType,
          source: 'pinch',
          ts,
          scale: detail.scale,
          clientX: typeof detail.x === 'number' ? detail.x : undefined,
          clientY: typeof detail.y === 'number' ? detail.y : undefined,
          metaPhysicalDown,
          nativeTimeStamp: Number.isFinite(nativeTimeStamp) ? nativeTimeStamp : undefined,
          isTrusted,
          note: `pinch-${detail.type}`
        }
      } else if (event.type === 'gesturestart' || event.type === 'gesturechange' || event.type === 'gestureend') {
        const gesture = event as Event & { scale?: number; clientX?: number; clientY?: number }
        logged = {
          type: event.type as ZoomTraceEventType,
          ts,
          scale: gesture.scale,
          clientX: gesture.clientX,
          clientY: gesture.clientY,
          metaPhysicalDown,
          nativeTimeStamp: Number.isFinite(nativeTimeStamp) ? nativeTimeStamp : undefined,
          isTrusted,
          note: 'dom-gesture'
        }
      }
      if (!logged) return
      current.events.push(logged)
      if (current.events.length <= 4 || current.events.length % 6 === 0) {
        const summary = [
          `${logged.source ? `${logged.source}:` : ''}${logged.type}`,
          `ctrl=${logged.ctrlKey ? 1 : 0}`,
          `meta=${logged.metaKey ? 1 : 0}`,
          `metaDown=${logged.metaPhysicalDown ? 1 : 0}`,
          logged.note ? `note=${logged.note}` : ''
        ]
          .filter(Boolean)
          .join(' ')
        setZoomCaptureLastEvent(summary)
      }
      const length = current.events.length
      if (length % 12 === 0) {
        setZoomCaptureCount(length)
      }
    }
    window.addEventListener('keydown', onKeyDown, { passive: true, capture: true })
    window.addEventListener('keyup', onKeyUp, { passive: true, capture: true })
    window.addEventListener('blur', onBlur)
    window.addEventListener('wheel', recordEvent, { passive: true, capture: true })
    window.addEventListener('gesturestart', recordEvent, { passive: true, capture: true })
    window.addEventListener('gesturechange', recordEvent, { passive: true, capture: true })
    window.addEventListener('gestureend', recordEvent, { passive: true, capture: true })
    window.addEventListener('pdfviewer:pinch', recordEvent as EventListener, { passive: true, capture: true })
    window.addEventListener('pdfviewer:wheel', recordEvent as EventListener, { passive: true, capture: true })
    window.addEventListener('pdfviewer:zoom-input-debug', recordEvent as EventListener, { passive: true, capture: true })
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('keyup', onKeyUp, true)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('wheel', recordEvent, true)
      window.removeEventListener('gesturestart', recordEvent, true)
      window.removeEventListener('gesturechange', recordEvent, true)
      window.removeEventListener('gestureend', recordEvent, true)
      window.removeEventListener('pdfviewer:pinch', recordEvent as EventListener, true)
      window.removeEventListener('pdfviewer:wheel', recordEvent as EventListener, true)
      window.removeEventListener('pdfviewer:zoom-input-debug', recordEvent as EventListener, true)
    }
  }, [zoomCaptureEnabled])
  useEffect(() => {
    if (!zoomReplayName) return
    let cancelled = false
    const tryStart = () => {
      if (cancelled) return
      if (!pdfDocument) {
        requestAnimationFrame(tryStart)
        return
      }
      const trace = loadZoomTrace(zoomReplayName)
      if (!trace) return
      if (!outerRef.current) {
        requestAnimationFrame(tryStart)
        return
      }
      startZoomReplay(trace)
    }
    tryStart()
    return () => {
      cancelled = true
      stopZoomReplay()
    }
  }, [loadZoomTrace, pdfDocument, startZoomReplay, stopZoomReplay, zoomReplayName])
  useEffect(() => {
    if (!zoomDebugEnabled) {
      setZoomDebugFrame(null)
      setZoomDebugLastActiveFrame(null)
      setZoomDebugLastActiveAt(0)
      return
    }
    let raf: number | null = null
    let lastEmitTs = 0
    const tick = () => {
      raf = null
      const outer = outerRef.current
      const inner = innerRef.current
      const content = containerRef.current
      const transformEl = transformRef.current
      if (!outer || !inner || !content) {
        raf = requestAnimationFrame(tick)
        return
      }
      const viewport = outer.getBoundingClientRect()
      const viewportCenterY = viewport.top + viewport.height / 2
      const viewportCenterX = viewport.left + viewport.width / 2
      const pages = Array.from(content.querySelectorAll<HTMLElement>('.page-container[data-page-number]'))
      let centerNode: HTMLElement | null = null
      let bestDistance = Number.POSITIVE_INFINITY
      for (const node of pages) {
        const rect = node.getBoundingClientRect()
        if (rect.bottom < viewport.top || rect.top > viewport.bottom) continue
        const dist = Math.abs(rect.top + rect.height / 2 - viewportCenterY)
        if (dist < bestDistance) {
          bestDistance = dist
          centerNode = node
        }
      }
      const centerRect = centerNode?.getBoundingClientRect() ?? null
      const centerDriftPx = centerRect ? centerRect.left + centerRect.width / 2 - viewportCenterX : 0
      const centerWidthPx = centerRect?.width ?? 0
      const centerPageNumber = centerNode
        ? Number.parseInt(centerNode.dataset.pageNumber ?? '', 10) || null
        : null
      const now = performance.now()
      if (now - lastEmitTs >= 66) {
        lastEmitTs = now
        const styleMinWidth = Number.parseFloat(inner.style.minWidth || '0')
        const computedMinWidth = Number.parseFloat(getComputedStyle(inner).minWidth || '0')
        const ratioValue = transformEl?.style.getPropertyValue('--zoom-scale').trim() ?? ''
        const ratioParsed = Number.parseFloat(ratioValue)
        const visualRatio = Number.isFinite(ratioParsed) && ratioParsed > 0 ? ratioParsed : 1
        const visualScale = pdfScale * visualRatio
        const wheelDebug = wheelDebugRef.current
        const tileCoordinatorStats = TileCoordinator.getStats()
        const tileCacheStats = TileCache.getStats()
        const canvasPoolStats = CanvasPool.getStats()
        const centerTiles = centerNode
          ? Array.from(centerNode.querySelectorAll<HTMLCanvasElement>('.tile-grid canvas[data-tile-scale]'))
          : []
        const centerTileCanvasCount = centerTiles.length
        const centerScaleDist = new Map<number, number>()
        for (const canvas of centerTiles) {
          const raw = canvas.dataset.tileScale ?? ''
          const parsed = Number.parseFloat(raw)
          if (!Number.isFinite(parsed)) continue
          const key = Math.round(parsed * 100) / 100
          centerScaleDist.set(key, (centerScaleDist.get(key) || 0) + 1)
        }
        const centerScaleEntries = Array.from(centerScaleDist.entries()).sort((a, b) => b[1] - a[1])
        const centerTileScaleCount = centerScaleEntries.length
        const centerTileScaleMin = centerTileScaleCount > 0
          ? Math.min(...centerScaleEntries.map(([scale]) => scale))
          : 0
        const centerTileScaleMax = centerTileScaleCount > 0
          ? Math.max(...centerScaleEntries.map(([scale]) => scale))
          : 0
        const centerTileScaleSummary = centerTileScaleCount > 0
          ? centerScaleEntries
            .slice(0, 6)
            .map(([scale, count]) => `${scale.toFixed(2)}:${count}`)
            .join(' ')
          : 'none'
        const centerTilesComplete = centerNode?.dataset.tilesComplete === 'true'
        const centerTilesCenterReady = centerNode?.dataset.tilesCenterReady === 'true'
        const pageTileRenderScale = Number.parseFloat(centerNode?.dataset.tileRenderScale ?? '0') || 0
        const pagePreviewReady = centerNode?.dataset.previewReady === 'true'
        const scaleEntries = Array.from(tileCacheStats.scaleDistribution.entries())
        const sortedScaleEntries = scaleEntries.sort((a, b) => b[1] - a[1])
        const tileScaleCount = sortedScaleEntries.length
        const tileScaleMin = tileScaleCount > 0
          ? Math.min(...sortedScaleEntries.map(([scale]) => scale))
          : 0
        const tileScaleMax = tileScaleCount > 0
          ? Math.max(...sortedScaleEntries.map(([scale]) => scale))
          : 0
        const tileScaleSummary = tileScaleCount > 0
          ? sortedScaleEntries
            .slice(0, 6)
            .map(([scale, count]) => `${scale.toFixed(2)}:${count}`)
            .join(' ')
          : 'none'
        const queueByPriority = tileCoordinatorStats.byPriority
        const nextFrame: ZoomDebugFrame = {
          pageNumber: centerPageNumber,
          centerDriftPx,
          centerWidthPx,
          scrollLeft: outer.scrollLeft,
          scrollWidth: outer.scrollWidth,
          clientWidth: outer.clientWidth,
          innerStyleMinWidthPx: Number.isFinite(styleMinWidth) ? styleMinWidth : 0,
          innerComputedMinWidthPx: Number.isFinite(computedMinWidth) ? computedMinWidth : 0,
          visualRatio,
          visualScale,
          gestureZooming: content.getAttribute('data-gesture-zooming') === 'true',
          visualTransform: content.getAttribute('data-visual-transform') === 'true',
          postCommitPan: content.getAttribute('data-post-commit-pan') === 'true',
          gestureSnapshotActive: content.getAttribute('data-gesture-snapshot') === 'true',
          gestureSnapshotPadding: gestureSnapshotPaddingRef.current,
          gestureSnapshotRatio: gestureSnapshotLastRatioRef.current,
          gestureSnapshotBaseRatio: gestureSnapshotBaseRatioRef.current,
          gestureSnapshotReleasing: content.getAttribute('data-gesture-snapshot-releasing') === 'true',
          gestureSnapshotReleaseActive: gestureSnapshotReleaseActiveRef.current,
          gestureSnapshotScrollAbort: gestureSnapshotScrollAbortRef.current,
          gestureOriginLocal: lastGestureOriginLocalRef.current,
          gestureOriginScreen: lastGestureOriginScreenRef.current,
          lastWheelDelta: wheelDebug?.deltaY ?? 0,
          lastWheelDeltaMode: wheelDebug?.deltaMode ?? 0,
          lastWheelGapMs: wheelDebug?.wheelGapMs ?? 0,
          lastWheelCtrl: wheelDebug?.ctrlKey ?? false,
          lastWheelMeta: wheelDebug?.metaKey ?? false,
          lastWheelAccumulated: wheelDebug?.accumulated ?? 0,
          lastWheelNextVisual: wheelDebug?.nextVisual ?? 0,
          tileQueueLength: tileCoordinatorStats.queueLength,
          tileActiveJobs: tileCoordinatorStats.activeJobs,
          tileVisibleQueued: queueByPriority[TilePriority.VISIBLE] ?? 0,
          tileAdjacentQueued: queueByPriority[TilePriority.ADJACENT] ?? 0,
          tilePreloadQueued: queueByPriority[TilePriority.PRELOAD] ?? 0,
          tileBackgroundQueued: queueByPriority[TilePriority.BACKGROUND] ?? 0,
          tileCacheCount: tileCacheStats.tileCount,
          tileCacheUsagePercent: tileCacheStats.usagePercent,
          tileScaleSummary,
          tileScaleCount,
          tileScaleMin,
          tileScaleMax,
          centerTileCanvasCount,
          centerTileScaleSummary,
          centerTileScaleCount,
          centerTileScaleMin,
          centerTileScaleMax,
          centerTilesComplete,
          centerTilesCenterReady,
          pageTileRenderScale,
          pagePreviewReady,
          canvasPoolInUse: canvasPoolStats.inUse,
          canvasPoolTotal: canvasPoolStats.total,
          canvasPoolHardMax: canvasPoolStats.hardMax,
          timestampMs: now
        }
        setZoomDebugFrame(nextFrame)
        const activeNow =
          nextFrame.gestureZooming ||
          nextFrame.visualTransform ||
          Math.abs(nextFrame.visualRatio - 1) > 0.001
        if (activeNow) {
          setZoomDebugLastActiveFrame(nextFrame)
          setZoomDebugLastActiveAt(now)
        }
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => {
      if (raf != null) cancelAnimationFrame(raf)
    }
  }, [pdfScale, zoomDebugEnabled])

  useEffect(() => {
    if (!zoomMetricsEnabled || typeof window === 'undefined') return
    let raf: number | null = null
    let lastSignature = ''
    const emitMetrics = () => {
      const transformEl = transformRef.current
      const contentEl = containerRef.current
      const ratioValue = transformEl?.style.getPropertyValue('--zoom-scale').trim() ?? ''
      const ratioParsed = Number.parseFloat(ratioValue)
      const ratio = Number.isFinite(ratioParsed) && ratioParsed > 0 ? ratioParsed : 1
      const inputDebug = zoomInputDebugRef.current
      const payload: ZoomMetricsPayload = {
        timestamp: Date.now(),
        pdfScale,
        visualScale: pdfScale * ratio,
        isZooming,
        source: zoomMetricsSourceRef.current,
        interactionId: zoomMetricsInteractionIdRef.current,
        inputChannel: inputDebug?.channel,
        inputAllowed: inputDebug?.allowed,
        inputReason: inputDebug?.reason,
        inputAuthority: inputDebug?.authority,
        inputWheelMode: inputDebug?.wheelMode,
        inputInteractionId: inputDebug?.interactionId,
        inputElapsedMs: inputDebug?.elapsedMs,
        inputWheelPacketCount: inputDebug?.wheelPacketCount,
        inputGesturePacketCount: inputDebug?.gesturePacketCount,
        inputAbsTsMs: inputDebug?.absTsMs,
        inputGapMsFromPrevAcceptedWheel: inputDebug?.gapMsFromPrevAcceptedWheel,
        inputLatchedContinuation: inputDebug?.latchedContinuation,
        inputLatchWindowRemainingMs: inputDebug?.latchWindowRemainingMs,
        inputInteractionRestartCause: inputDebug?.interactionRestartCause,
        inputCommitQueuedAt: inputDebug?.commitQueuedAt,
        inputCommitAppliedAt: inputDebug?.commitAppliedAt,
        gestureZoomingAttr: contentEl?.getAttribute('data-gesture-zooming') === 'true',
        visualTransformAttr: contentEl?.getAttribute('data-visual-transform') === 'true'
      }
      const signature = [
        payload.pdfScale.toFixed(6),
        payload.visualScale.toFixed(6),
        payload.isZooming ? '1' : '0',
        payload.source,
        String(payload.interactionId),
        payload.inputChannel ?? '',
        payload.inputAllowed == null ? '' : (payload.inputAllowed ? '1' : '0'),
        payload.inputReason ?? '',
        payload.inputAuthority ?? '',
        payload.inputWheelMode ?? '',
        payload.inputInteractionId == null ? '' : String(payload.inputInteractionId),
        payload.inputElapsedMs == null ? '' : String(Math.round(payload.inputElapsedMs)),
        payload.inputWheelPacketCount == null ? '' : String(payload.inputWheelPacketCount),
        payload.inputGesturePacketCount == null ? '' : String(payload.inputGesturePacketCount),
        payload.inputAbsTsMs == null ? '' : String(Math.round(payload.inputAbsTsMs)),
        payload.inputGapMsFromPrevAcceptedWheel == null
          ? ''
          : String(Math.round(payload.inputGapMsFromPrevAcceptedWheel)),
        payload.inputLatchedContinuation == null
          ? ''
          : (payload.inputLatchedContinuation ? '1' : '0'),
        payload.inputLatchWindowRemainingMs == null
          ? ''
          : String(Math.round(payload.inputLatchWindowRemainingMs)),
        payload.inputInteractionRestartCause ?? '',
        payload.inputCommitQueuedAt == null ? '' : String(Math.round(payload.inputCommitQueuedAt)),
        payload.inputCommitAppliedAt == null ? '' : String(Math.round(payload.inputCommitAppliedAt)),
        payload.gestureZoomingAttr ? '1' : '0',
        payload.visualTransformAttr ? '1' : '0'
      ].join(':')
      if (signature !== lastSignature) {
        lastSignature = signature
        window.dispatchEvent(new CustomEvent('pdfviewer:zoom-metrics', { detail: payload }))
      }
    }

    emitMetrics()

    if (isZooming) {
      const tick = () => {
        emitMetrics()
        raf = requestAnimationFrame(tick)
      }
      raf = requestAnimationFrame(tick)
    }

    return () => {
      if (raf != null) cancelAnimationFrame(raf)
    }
  }, [isZooming, pdfScale, zoomMetricsEnabled])

  const handleOpenFile = useCallback(async () => {
    try {
      const path = await window.api.openFile()
      if (!path) return
      let targetPath = path
      try {
        targetPath = await window.api.localfolderCopyFile(path)
      } catch (error) {
        console.error('Failed to copy PDF into localfolder:', error)
      }
      await loadPDF(targetPath)
      onFilesystemChange?.()
    } catch (err) {
      console.error('Failed to open file:', err)
    }
  }, [loadPDF, onFilesystemChange])

  useEffect(() => {
    if (!buttonZoomTimeoutRef.current) {
      targetScaleRef.current = pdfScale
    }
  }, [pdfScale])

  const clampNumber = useCallback((value: number, min: number, max: number) => {
    return Math.min(max, Math.max(min, value))
  }, [])

  const paddingForRatio = useCallback((ratio: number) => {
    if (!Number.isFinite(ratio) || ratio <= 0) return SNAPSHOT_PADDING_BASE
    if (ratio >= 1) return SNAPSHOT_PADDING_BASE
    const needed = (1 / ratio - 1) / 2
    return clampNumber(needed + SNAPSHOT_PADDING_EXTRA, SNAPSHOT_PADDING_BASE, SNAPSHOT_PADDING_MAX)
  }, [clampNumber])

  const resolveGestureOrigin = useCallback((originX?: number, originY?: number) => {
    const outer = outerRef.current
    const fallbackX = outer ? outer.clientWidth / 2 : 0
    const fallbackY = outer ? outer.clientHeight / 2 : 0
    if (Number.isFinite(originX) && Number.isFinite(originY)) {
      return { x: originX as number, y: originY as number }
    }
    const transformEl = transformRef.current
    const rawX = transformEl?.style.getPropertyValue('--zoom-ox').trim() ?? ''
    const rawY = transformEl?.style.getPropertyValue('--zoom-oy').trim() ?? ''
    const parsedX = Number.parseFloat(rawX)
    const parsedY = Number.parseFloat(rawY)
    return {
      x: Number.isFinite(parsedX) ? parsedX : fallbackX,
      y: Number.isFinite(parsedY) ? parsedY : fallbackY
    }
  }, [])

  const applySnapshotOrigin = useCallback((padding: number, ratio: number, originX?: number, originY?: number) => {
    const overlay = containerRef.current
    const snapshotCanvas = snapshotCanvasRef.current
    const transformEl = transformRef.current
    if (!overlay || !snapshotCanvas || !transformEl) return
    const overlayRect = overlay.getBoundingClientRect()
    const origin = resolveGestureOrigin(originX, originY)
    const paddingOffsetX = overlayRect.width * padding
    const paddingOffsetY = overlayRect.height * padding
    const rawScreenX = transformEl.style.getPropertyValue('--zoom-ox-screen').trim()
    const rawScreenY = transformEl.style.getPropertyValue('--zoom-oy-screen').trim()
    const parsedScreenX = Number.parseFloat(rawScreenX)
    const parsedScreenY = Number.parseFloat(rawScreenY)
    let originScreenX = Number.NaN
    let originScreenY = Number.NaN
    if (Number.isFinite(parsedScreenX) && Number.isFinite(parsedScreenY)) {
      originScreenX = parsedScreenX
      originScreenY = parsedScreenY
    } else {
      const safeRatio = Number.isFinite(ratio) && ratio > 0 ? ratio : 1
      const transformRect = transformEl.getBoundingClientRect()
      originScreenX = transformRect.left + origin.x * safeRatio
      originScreenY = transformRect.top + origin.y * safeRatio
    }
    const originOverlayX = originScreenX - overlayRect.left + paddingOffsetX
    const originOverlayY = originScreenY - overlayRect.top + paddingOffsetY
    snapshotCanvas.style.transformOrigin = `${originOverlayX}px ${originOverlayY}px`
    lastGestureOriginLocalRef.current = origin
    lastGestureOriginScreenRef.current = { x: originScreenX, y: originScreenY }
  }, [resolveGestureOrigin])

  const captureZoomSnapshot = useCallback((paddingOverride?: number): boolean => {
    const snapshotCanvas = snapshotCanvasRef.current
    const scratchCanvas = snapshotScratchCanvasRef.current
    const overlay = containerRef.current
    if (!snapshotCanvas || !scratchCanvas || !overlay) return false

    const root = containerRef.current ?? document
    const pageNodes = root.querySelectorAll<HTMLElement>('.page-container[data-page-number]')
    if (pageNodes.length === 0) return false

    const outerRect = overlay.getBoundingClientRect()
    const dpr = window.devicePixelRatio || 1
    const padding = (
      typeof paddingOverride === 'number' && Number.isFinite(paddingOverride)
        ? Math.max(0, paddingOverride)
        : SNAPSHOT_PADDING_BASE
    )

    // Calculate snapshot dimensions with padding
    const paddedWidth = outerRect.width * (1 + padding * 2)
    const paddedHeight = outerRect.height * (1 + padding * 2)

    scratchCanvas.width = Math.round(paddedWidth * dpr)
    scratchCanvas.height = Math.round(paddedHeight * dpr)
    scratchCanvas.style.width = `${paddedWidth}px`
    scratchCanvas.style.height = `${paddedHeight}px`

    const ctx = scratchCanvas.getContext('2d')
    if (!ctx) return false

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, paddedWidth, paddedHeight)

    // The offset to account for the padding area
    const paddingOffsetX = outerRect.width * padding
    const paddingOffsetY = outerRect.height * padding
    const captureLeft = outerRect.left - paddingOffsetX
    const captureRight = outerRect.right + paddingOffsetX
    const captureTop = outerRect.top - paddingOffsetY
    const captureBottom = outerRect.bottom + paddingOffsetY

    let didDrawAny = false

    // Draw a shadow behind a page rect to match CSS box-shadow: 0 2px 10px rgba(0,0,0,0.3)
    const drawPageShadow = (pageRect: DOMRect) => {
      const drawX = pageRect.left - outerRect.left + paddingOffsetX
      const drawY = pageRect.top - outerRect.top + paddingOffsetY
      ctx.save()
      ctx.shadowOffsetX = 0
      ctx.shadowOffsetY = 2
      ctx.shadowBlur = 10
      ctx.shadowColor = 'rgba(0, 0, 0, 0.3)'
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(drawX, drawY, pageRect.width, pageRect.height)
      ctx.restore()
    }

    const drawCanvas = (canvas: HTMLCanvasElement): boolean => {
      if (canvas.width === 0 || canvas.height === 0) return false
      const rect = canvas.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return false

      const drawX = rect.left - outerRect.left + paddingOffsetX
      const drawY = rect.top - outerRect.top + paddingOffsetY

      try {
        ctx.drawImage(canvas, drawX, drawY, rect.width, rect.height)
        didDrawAny = true
        return true
      } catch {
        // Skip tainted canvases
        return false
      }
    }

    const drawRoundedRect = (x: number, y: number, width: number, height: number, radius: number) => {
      const r = Math.max(0, Math.min(radius, width / 2, height / 2))
      if (r <= 0.5) {
        ctx.fillRect(x, y, width, height)
        return
      }
      ctx.beginPath()
      ctx.moveTo(x + r, y)
      ctx.lineTo(x + width - r, y)
      ctx.quadraticCurveTo(x + width, y, x + width, y + r)
      ctx.lineTo(x + width, y + height - r)
      ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height)
      ctx.lineTo(x + r, y + height)
      ctx.quadraticCurveTo(x, y + height, x, y + height - r)
      ctx.lineTo(x, y + r)
      ctx.quadraticCurveTo(x, y, x + r, y)
      ctx.closePath()
      ctx.fill()
    }

    const drawCommentUnderline = (node: HTMLElement) => {
      const rect = node.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return
      const drawX = rect.left - outerRect.left + paddingOffsetX
      const drawY = rect.top - outerRect.top + paddingOffsetY
      const styles = getComputedStyle(node)
      const opacity = Number.parseFloat(styles.opacity || '1')
      if (opacity <= 0.01) return
      const radius = Number.parseFloat(styles.borderRadius || '0') || 0
      const fill = styles.backgroundColor || 'rgba(37, 99, 235, 0.9)'
      ctx.save()
      ctx.globalAlpha = Math.max(0, Math.min(1, opacity))
      ctx.fillStyle = fill
      drawRoundedRect(drawX, drawY, rect.width, rect.height, radius)
      ctx.restore()
      didDrawAny = true
    }

    // Composite all visible page canvases onto snapshot
    for (const pageNode of pageNodes) {
      const pageRect = pageNode.getBoundingClientRect()

      // Check if page is visible (with some margin)
      const isVisible = (
        pageRect.bottom > captureTop &&
        pageRect.top < captureBottom &&
        pageRect.right > captureLeft &&
        pageRect.left < captureRight
      )

      if (!isVisible) continue

      // Draw page shadow to match CSS box-shadow (not captured from canvas)
      drawPageShadow(pageRect)

      // Prefer tile renderer if present (multiple canvases), but fall back to
      // backup/pdf canvas when tile nodes exist yet are not drawable.
      const tileGrid = pageNode.querySelector<HTMLElement>('.tile-grid')
      const tileCanvases = tileGrid?.querySelectorAll<HTMLCanvasElement>('canvas') ?? null
      let pageBitmapDrawn = false
      if (tileCanvases && tileCanvases.length > 0) {
        tileCanvases.forEach((canvas) => {
          if (drawCanvas(canvas)) pageBitmapDrawn = true
        })
      }
      if (!pageBitmapDrawn) {
        // Single-canvas fallback: prefer the active backup canvas to avoid
        // capturing hidden buffers.
        const activeBackup =
          pageNode.querySelector<HTMLCanvasElement>('.page-backup-canvas[data-backup-active="true"]') ||
          (() => {
            const backups = Array.from(pageNode.querySelectorAll<HTMLCanvasElement>('.page-backup-canvas'))
            if (backups.length === 0) return null
            let best: HTMLCanvasElement | null = null
            let bestOpacity = 0
            for (const backup of backups) {
              const opacity = Number.parseFloat(getComputedStyle(backup).opacity || '0')
              if (opacity > bestOpacity) {
                bestOpacity = opacity
                best = backup
              }
            }
            return bestOpacity > 0.01 ? best : null
          })()
        const pdfCanvas = pageNode.querySelector<HTMLCanvasElement>('.react-pdf__Page__canvas')
        if (activeBackup) {
          pageBitmapDrawn = drawCanvas(activeBackup)
        } else if (pdfCanvas) {
          pageBitmapDrawn = drawCanvas(pdfCanvas)
        }
        if (!pageBitmapDrawn) {
          const previewCanvas = pageNode.querySelector<HTMLCanvasElement>('.page-preview-canvas')
          if (previewCanvas) {
            pageBitmapDrawn = drawCanvas(previewCanvas)
          }
        }
      }

      // Overlay annotations on top (if present).
      const annotationCanvas = pageNode.querySelector<HTMLCanvasElement>('canvas.annotation-canvas')
      if (annotationCanvas) {
        drawCanvas(annotationCanvas)
      }

      // Keep comment underlines visible during snapshot zoom.
      const commentUnderlines = pageNode.querySelectorAll<HTMLElement>('.comment-underline')
      commentUnderlines.forEach(drawCommentUnderline)
    }

    if (!didDrawAny) {
      const backupCanvas = snapshotBackupCanvasRef.current
      if (
        snapshotBackupValidRef.current &&
        backupCanvas &&
        backupCanvas.width > 0 &&
        backupCanvas.height > 0
      ) {
        try {
          ctx.clearRect(0, 0, paddedWidth, paddedHeight)
          ctx.drawImage(backupCanvas, 0, 0, paddedWidth, paddedHeight)
          didDrawAny = true
        } catch {
          // Keep didDrawAny false and let caller skip stale layer capture.
        }
      }
    }

    if (didDrawAny) {
      snapshotCanvas.width = scratchCanvas.width
      snapshotCanvas.height = scratchCanvas.height
      snapshotCanvas.style.width = scratchCanvas.style.width
      snapshotCanvas.style.height = scratchCanvas.style.height
      const swapCtx = snapshotCanvas.getContext('2d')
      if (swapCtx) {
        swapCtx.setTransform(1, 0, 0, 1, 0, 0)
        swapCtx.clearRect(0, 0, snapshotCanvas.width, snapshotCanvas.height)
        swapCtx.drawImage(scratchCanvas, 0, 0)
      }

      const backupCanvas = snapshotBackupCanvasRef.current
      if (backupCanvas) {
        backupCanvas.width = scratchCanvas.width
        backupCanvas.height = scratchCanvas.height
        const backupCtx = backupCanvas.getContext('2d')
        if (backupCtx) {
          backupCtx.setTransform(1, 0, 0, 1, 0, 0)
          backupCtx.clearRect(0, 0, backupCanvas.width, backupCanvas.height)
          backupCtx.drawImage(scratchCanvas, 0, 0)
          snapshotBackupValidRef.current = true
        }
      }
    }

    // Position the snapshot canvas with negative offset to account for padding
    snapshotCanvas.style.left = `${-paddingOffsetX}px`
    snapshotCanvas.style.top = `${-paddingOffsetY}px`
    return didDrawAny
  }, [])


  const startGestureSnapshot = useCallback((originX?: number, originY?: number, ratio: number = 1) => {
    const contentEl = containerRef.current
    const snapshotCanvas = snapshotCanvasRef.current
    const snapshotOverlay = contentEl?.querySelector('.zoom-snapshot-overlay') as HTMLElement | null
    if (!contentEl || !snapshotCanvas || !snapshotOverlay) return false

    if (gestureSnapshotCleanupRef.current) {
      clearTimeout(gestureSnapshotCleanupRef.current)
      gestureSnapshotCleanupRef.current = null
    }
    if (gestureSnapshotReleaseRafRef.current != null) {
      cancelAnimationFrame(gestureSnapshotReleaseRafRef.current)
      gestureSnapshotReleaseRafRef.current = null
    }

    const padding = paddingForRatio(ratio)
    const captured = captureZoomSnapshot(padding)
    if (!captured) return false

    const baseRatio = Number.isFinite(ratio) && ratio > 0 ? ratio : 1
    gestureSnapshotEpochRef.current += 1
    gestureSnapshotActiveRef.current = true
    gestureSnapshotPaddingRef.current = padding
    gestureSnapshotCapturedAtRef.current = performance.now()
    gestureSnapshotLastRatioRef.current = ratio
    gestureSnapshotBaseRatioRef.current = baseRatio

    resetSnapshotOverlayLayout(snapshotOverlay)
    snapshotOverlay.setAttribute('data-overlay-mode', 'gesture')
    snapshotOverlay.setAttribute('data-active', 'true')
    snapshotOverlay.style.opacity = ''
    snapshotOverlay.style.transition = ''
    contentEl.removeAttribute('data-gesture-snapshot-releasing')
    contentEl.setAttribute('data-gesture-snapshot', 'true')

    applySnapshotOrigin(padding, ratio, originX, originY)
    snapshotCanvas.style.transition = 'none'
    snapshotCanvas.style.transform = `scale(${ratio / baseRatio})`
    return true
  }, [
    applySnapshotOrigin,
    captureZoomSnapshot,
    paddingForRatio,
    resetSnapshotOverlayLayout
  ])

  const updateGestureSnapshot = useCallback((ratio: number, originX?: number, originY?: number) => {
    if (!gestureSnapshotActiveRef.current) return
    gestureSnapshotLastRatioRef.current = ratio
    applySnapshotOrigin(gestureSnapshotPaddingRef.current, ratio, originX, originY)
    const snapshotCanvas = snapshotCanvasRef.current
    if (snapshotCanvas) {
      const baseRatio = gestureSnapshotBaseRatioRef.current || 1
      snapshotCanvas.style.transition = 'none'
      snapshotCanvas.style.transform = `scale(${ratio / baseRatio})`
    }
  }, [applySnapshotOrigin])

  const maybeRecaptureGestureSnapshot = useCallback((ratio: number, originX?: number, originY?: number) => {
    if (!gestureSnapshotActiveRef.current) return
    const paddingNeeded = paddingForRatio(ratio)
    const ratioDrop = gestureSnapshotLastRatioRef.current - ratio
    const fastDrop = ratioDrop >= 0.08
    if (!fastDrop && paddingNeeded < gestureSnapshotPaddingRef.current + SNAPSHOT_RECAPTURE_THRESHOLD) return
    const now = performance.now()
    if (now - gestureSnapshotCapturedAtRef.current < SNAPSHOT_RECAPTURE_MIN_MS) return
    const captured = captureZoomSnapshot(paddingNeeded)
    if (!captured) return
    const baseRatio = Number.isFinite(ratio) && ratio > 0 ? ratio : 1
    gestureSnapshotPaddingRef.current = paddingNeeded
    gestureSnapshotCapturedAtRef.current = now
    gestureSnapshotLastRatioRef.current = ratio
    gestureSnapshotBaseRatioRef.current = baseRatio
    applySnapshotOrigin(paddingNeeded, ratio, originX, originY)
    const snapshotCanvas = snapshotCanvasRef.current
    if (snapshotCanvas) {
      snapshotCanvas.style.transition = 'none'
      snapshotCanvas.style.transform = `scale(${ratio / baseRatio})`
    }
  }, [applySnapshotOrigin, captureZoomSnapshot, paddingForRatio])

  const releaseGestureSnapshot = useCallback((expectedScale?: number) => {
    if (!gestureSnapshotActiveRef.current) return
    const contentEl = containerRef.current
    const snapshotOverlay = contentEl?.querySelector('.zoom-snapshot-overlay') as HTMLElement | null
    const snapshotCanvas = snapshotCanvasRef.current
    if (!contentEl || !snapshotOverlay) {
      gestureSnapshotActiveRef.current = false
      return
    }
    gestureSnapshotReleaseActiveRef.current = true
    gestureSnapshotScrollAbortRef.current = false
    if (gestureSnapshotReleaseRafRef.current != null) {
      cancelAnimationFrame(gestureSnapshotReleaseRafRef.current)
      gestureSnapshotReleaseRafRef.current = null
    }
    const epoch = gestureSnapshotEpochRef.current
    const startedAt = performance.now()
    const crispWaitMs = ZOOM_HANDOFF.snapshotReleaseCrispWaitMs
    const maxWaitMs = Math.max(ZOOM_HANDOFF.snapshotReleaseMaxWaitMs, SNAPSHOT_FADE_MS + 80)

    const finalize = () => {
      snapshotOverlay.setAttribute('data-overlay-mode', 'gesture')
      snapshotOverlay.style.transition = `opacity ${SNAPSHOT_FADE_MS}ms ease-out`
      snapshotOverlay.style.opacity = '0'
      contentEl.setAttribute('data-gesture-snapshot-releasing', 'true')
      if (gestureSnapshotCleanupRef.current) {
        clearTimeout(gestureSnapshotCleanupRef.current)
      }
      gestureSnapshotCleanupRef.current = setTimeout(() => {
        if (gestureSnapshotEpochRef.current !== epoch) return
        gestureSnapshotActiveRef.current = false
        gestureSnapshotReleaseActiveRef.current = false
        gestureSnapshotScrollAbortRef.current = false
        gestureSnapshotBaseRatioRef.current = 1
        contentEl.removeAttribute('data-gesture-snapshot')
        contentEl.removeAttribute('data-gesture-snapshot-releasing')
        snapshotOverlay.removeAttribute('data-active')
        snapshotOverlay.removeAttribute('data-overlay-mode')
        snapshotOverlay.style.opacity = ''
        snapshotOverlay.style.transition = ''
        resetSnapshotOverlayLayout(snapshotOverlay)
        if (snapshotCanvas) {
          snapshotCanvas.style.transform = ''
          snapshotCanvas.style.transition = ''
        }
      }, SNAPSHOT_FADE_MS)
    }

    const check = () => {
      if (gestureSnapshotScrollAbortRef.current) {
        gestureSnapshotReleaseRafRef.current = null
        finalize()
        return
      }
      const elapsed = performance.now() - startedAt
      const readiness = getHandoffReadiness(expectedScale)
      const visualReady =
        readiness.allVisibleReady ||
        (elapsed >= crispWaitMs && readiness.centerFallbackReady)
      const geometryMismatch = readiness.geometryMismatch?.maxMismatch ?? 0
      const releaseReady = (
        visualReady &&
        readiness.horizontalStable &&
        readiness.layoutSettled &&
        geometryMismatch <= ZOOM_HANDOFF.revealGateGeometryThresholdPx &&
        readiness.rightDriftPx <= ZOOM_HANDOFF.revealGateRightDriftThresholdPx
      )
      const timedOut = elapsed >= maxWaitMs
      if (releaseReady || timedOut) {
        gestureSnapshotReleaseRafRef.current = null
        finalize()
        return
      }
      gestureSnapshotReleaseRafRef.current = requestAnimationFrame(check)
    }

    gestureSnapshotReleaseRafRef.current = requestAnimationFrame(check)
  }, [getHandoffReadiness, resetSnapshotOverlayLayout])

  const handleSmoothZoom = useCallback((direction: number) => {
    if (!listRef.current || !outerRef.current || !transformRef.current) return
    setAutoFit(false)
    const outer = outerRef.current
    const overlay = containerRef.current
    const snapshotCanvas = snapshotCanvasRef.current
    const transformEl = transformRef.current
    const outerRect = outer.getBoundingClientRect()
    const width = outerRect.width
    const height = outerRect.height
    const viewportCenterX = width / 2
    const viewportCenterY = height / 2

    clearPostCommitPanGuard()
    clearStaleLayer()
    lockZoomWidthForCommit()

    const lockZoomCenter = () => {
      const innerOffsetY = innerRef.current?.offsetTop ?? 0
      const fallbackInnerWidth = innerRef.current?.scrollWidth ?? outer.scrollWidth
      const inferredBaseContentWidth = fallbackInnerWidth / Math.max(pdfScale, 0.0001)
      const baseContentWidth = maxNativePageWidth > 0 ? maxNativePageWidth : inferredBaseContentWidth
      zoomBaseContentWidthRef.current = baseContentWidth
      const currentContentWidth = baseContentWidth * pdfScale
      const currentCenteringOffset = currentContentWidth > width ? 0 : (width - currentContentWidth) / 2
      const contentCenterX = outer.scrollLeft + viewportCenterX - currentCenteringOffset
      const contentCenterY = outer.scrollTop + viewportCenterY - innerOffsetY
      zoomCenterRef.current = {
        x: contentCenterX / Math.max(pdfScale, 0.0001),
        y: contentCenterY / Math.max(pdfScale, 0.0001)
      }
    }

    // Detect first click in rapid sequence - lock zoom center and base scale
    const isFirstClick = !zoomLockActiveRef.current
    if (isFirstClick) {
      zoomLockActiveRef.current = true
      toolbarZoomBaseScaleRef.current = pdfScale

      // Lock zoom center - only calculate ONCE
      lockZoomCenter()

      if (overlay && transformEl) {
        const overlayRect = overlay.getBoundingClientRect()
        const centerScreenX = overlayRect.left + overlayRect.width / 2
        const centerScreenY = overlayRect.top + overlayRect.height / 2
        transformEl.style.setProperty('--zoom-ox-screen', `${centerScreenX}px`)
        transformEl.style.setProperty('--zoom-oy-screen', `${centerScreenY}px`)
      }

      startGestureSnapshot(undefined, undefined, 1)
    } else if (!zoomCenterRef.current) {
      // Guard against race windows where a prior commit cleared the lock.
      lockZoomCenter()
    }

    const nextTotal = direction > 0
      ? getNextZoomLevel(targetScaleRef.current)
      : getPrevZoomLevel(targetScaleRef.current)
    targetScaleRef.current = nextTotal
    const baseScale = toolbarZoomBaseScaleRef.current > 0 ? toolbarZoomBaseScaleRef.current : pdfScale
    const ratio = nextTotal / baseScale

    // Animate the gesture snapshot overlay (same path as pinch).
    if (snapshotCanvas && gestureSnapshotActiveRef.current) {
      const baseRatio = gestureSnapshotBaseRatioRef.current || 1
      snapshotCanvas.style.transition = 'transform 0.15s cubic-bezier(0.25, 0.46, 0.45, 0.94)'
      requestAnimationFrame(() => {
        snapshotCanvas.style.transform = `scale(${ratio / baseRatio})`
      })
    }

    // Commit the new scale after a short delay (lets rapid clicks batch).
    if (buttonZoomTimeoutRef.current) clearTimeout(buttonZoomTimeoutRef.current)
    buttonZoomTimeoutRef.current = setTimeout(() => {
      const locked = zoomCenterRef.current ?? (() => {
        const innerOffsetY = innerRef.current?.offsetTop ?? 0
        const fallbackInnerWidth = innerRef.current?.scrollWidth ?? outer.scrollWidth
        const inferredBaseContentWidth = fallbackInnerWidth / Math.max(pdfScale, 0.0001)
        const baseContentWidth = maxNativePageWidth > 0 ? maxNativePageWidth : inferredBaseContentWidth
        const currentContentWidth = baseContentWidth * pdfScale
        const currentCenteringOffset = currentContentWidth > width ? 0 : (width - currentContentWidth) / 2
        const contentCenterX = outer.scrollLeft + viewportCenterX - currentCenteringOffset
        const contentCenterY = outer.scrollTop + viewportCenterY - innerOffsetY
        return {
          x: contentCenterX / Math.max(pdfScale, 0.0001),
          y: contentCenterY / Math.max(pdfScale, 0.0001)
        }
      })()
      const fallbackInnerWidth = innerRef.current?.scrollWidth ?? outer.scrollWidth
      const inferredBaseContentWidth = fallbackInnerWidth / Math.max(pdfScale, 0.0001)
      const baseContentWidth = zoomBaseContentWidthRef.current > 0
        ? zoomBaseContentWidthRef.current
        : (maxNativePageWidth > 0 ? maxNativePageWidth : inferredBaseContentWidth)
      const currentContentWidth = baseContentWidth * pdfScale
      const currentCenteringOffset = currentContentWidth > width ? 0 : (width - currentContentWidth) / 2
      const newContentWidth = baseContentWidth * nextTotal
      const newCenteringOffset = newContentWidth > width ? 0 : (width - newContentWidth) / 2
      const newAbsCenterY = locked.y * nextTotal
      const newAbsCenterX = locked.x * nextTotal + newCenteringOffset
      const newScrollTop = Math.max(0, newAbsCenterY - height / 2)
      const newScrollLeft = Math.max(0, newAbsCenterX - width / 2)
      const lockAnchor = newContentWidth > width + 0.5
      const anchorLockMs = lockAnchor ? ZOOM_HANDOFF.anchorLockWideMs : 0
      const expectedNarrowCommit = !lockAnchor
      advanceZoomHandoff({
        pendingScroll: {
          left: newScrollLeft,
          top: newScrollTop,
          lockAnchor,
          anchorLockMs,
          expectedNarrowCommit,
          targetLeftForReveal: newScrollLeft,
          currentCenteringOffset,
          nextCenteringOffset: newCenteringOffset
        },
        lastCommitPreserveNarrow: !lockAnchor,
        lastCommitExpectedNarrow: expectedNarrowCommit,
        lastCommitEstimatedContentWidth: newContentWidth,
        lastCommitViewportWidth: width,
        lastCommitTargetLeftForReveal: newScrollLeft,
        lastCommitCurrentCenteringOffset: currentCenteringOffset,
        lastCommitNextCenteringOffset: newCenteringOffset
      })
      if (lockAnchor) {
        setPostCommitAnchorTarget(newScrollLeft, anchorLockMs)
      } else {
        setPostCommitAnchorTarget(null)
      }
      expectedCenterIndexRef.current = null
      setScale(nextTotal)
      buttonZoomTimeoutRef.current = null
    }, 16)

    // Keep snapshot across rapid clicks, but release quickly once the user pauses.
    if (buttonZoomReleaseRef.current) clearTimeout(buttonZoomReleaseRef.current)
    buttonZoomReleaseRef.current = setTimeout(() => {
      zoomCenterRef.current = null
      zoomBaseContentWidthRef.current = 0
      toolbarZoomBaseScaleRef.current = 1
      zoomLockActiveRef.current = false
      releaseGestureSnapshot(targetScaleRef.current)
      buttonZoomReleaseRef.current = null
    }, 100)
  }, [
    advanceZoomHandoff,
    clearPostCommitPanGuard,
    clearStaleLayer,
    lockZoomWidthForCommit,
    maxNativePageWidth,
    pdfScale,
    releaseGestureSnapshot,
    setScale,
    setPostCommitAnchorTarget,
    startGestureSnapshot
  ])

  const handleZoomIn = useCallback(() => handleSmoothZoom(1), [handleSmoothZoom])
  const handleZoomOut = useCallback(() => handleSmoothZoom(-1), [handleSmoothZoom])

  useEffect(() => {
    if (typeof window === 'undefined' || window.__PDFVIEWER_DEBUG__ !== true) return
    const onDebugZoomReset = () => {
      setScale(DEFAULT_SCALE)
      targetScaleRef.current = DEFAULT_SCALE
      syncInnerMinWidthForScale(DEFAULT_SCALE)
    }
    window.addEventListener('pdfviewer:debug-zoom-reset', onDebugZoomReset as EventListener)
    return () => {
      window.removeEventListener('pdfviewer:debug-zoom-reset', onDebugZoomReset as EventListener)
    }
  }, [setScale, syncInnerMinWidthForScale])

  const handleJumpToPage = useCallback((page: number) => {
    if (!listRef.current || !pdfDocument) return
    const targetPage = Math.min(Math.max(page, 1), numPages)
    listRef.current.scrollToItem(targetPage - 1, 'start')
    setCurrentPage(targetPage)
  }, [numPages, pdfDocument])

  useEffect(() => {
    const handleNavigateToPage = (event: Event) => {
      const detail = (event as CustomEvent<{ page?: number; path?: string }>).detail
      if (!detail || typeof detail.page !== 'number') return
      if (detail.path && filePath && detail.path !== filePath) return
      handleJumpToPage(detail.page)
    }

    window.addEventListener('pdfviewer:navigate-to-page', handleNavigateToPage as EventListener)
    return () => {
      window.removeEventListener('pdfviewer:navigate-to-page', handleNavigateToPage as EventListener)
    }
  }, [filePath, handleJumpToPage])

  useEffect(() => {
    if (!pdfDocument || !filePath) return
    window.dispatchEvent(
      new CustomEvent('pdfviewer:page-changed', {
        detail: { page: currentPage, path: filePath }
      })
    )
  }, [currentPage, filePath, pdfDocument])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key === 'o') {
        event.preventDefault()
        handleOpenFile()
      }
      if ((event.metaKey || event.ctrlKey) && event.key === 'z') {
        event.preventDefault()
        undo()
      }
      if ((event.metaKey || event.ctrlKey) && event.key === '0') {
        event.preventDefault()
        resetZoom()
      }
      if ((event.metaKey || event.ctrlKey) && event.key === '=') {
        event.preventDefault()
        handleZoomIn()
      }
      if ((event.metaKey || event.ctrlKey) && event.key === '-') {
        event.preventDefault()
        handleZoomOut()
      }
      if (isViewOnly) return
      if (event.key === 'v') setTool('select')
      if (event.key === 'p') setTool('pen')
      if (event.key === 'h') setTool('highlighter')
      if (event.key === 't') setTool('text')
      if (event.key === 's') setTool('screenshot')
      if ((event.key === 'Backspace' || event.key === 'Delete') && selectedAnnotationId) {
        const activeTag = (document.activeElement as HTMLElement | null)?.tagName
        if (activeTag !== 'INPUT' && activeTag !== 'TEXTAREA') {
          event.preventDefault()
          deleteAnnotation(selectedAnnotationId)
          setSelectedAnnotationId(null)
        }
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [
    deleteAnnotation,
    handleOpenFile,
    handleZoomIn,
    handleZoomOut,
    isViewOnly,
    resetZoom,
    selectedAnnotationId,
    setTool,
    undo
  ])

  const handleToolChange = useCallback((nextTool: Tool) => {
    if (isViewOnly) {
      setIsViewOnly(false)
    }
    if (nextTool === 'screenshot') {
      clearSelection()
    } else {
      clearScreenshotState()
    }
    setTool(nextTool)
    setActiveCommentId(null)
    setCommentMode('view')
    setSelectedHighlightId(null)
    setSelectedCommentId(null)
    if (nextTool !== 'select' && nextTool !== 'text') {
      setSelectedAnnotationId(null)
    }
  }, [clearScreenshotState, clearSelection, isViewOnly, setTool])

  const handleToggleViewOnly = useCallback((next: boolean) => {
    setIsViewOnly(next)
    setTool('select')
    clearScreenshotState()
    if (next) {
      setSelectedHighlightId(null)
      setSelectedCommentId(null)
      setSelectedAnnotationId(null)
      setActiveCommentId(null)
      setCommentMode('view')
    }
  }, [clearScreenshotState, setTool])

  const handleSelectAnnotation = useCallback((annotationId: string | null) => {
    setSelectedAnnotationId(annotationId)
    if (annotationId) {
      setSelectedHighlightId(null)
      setSelectedCommentId(null)
    }
  }, [])

  const content = (
    <>
      <div
        className="pdf-viewer-content"
        ref={containerRef}
        data-gesture-zooming="false"
        data-gesture-snapshot="false"
        data-gesture-snapshot-releasing="false"
        data-visual-transform="false"
        data-post-commit-pan="false"
      >
        <div className="zoom-snapshot-overlay">
          <canvas ref={snapshotCanvasRef} className="zoom-snapshot-canvas" />
        </div>
        {isLoading && (
          <div className="loading-overlay">
            <div className="loading-spinner" />
            Loading PDF...
          </div>
        )}
        {pdfDocument ? (
          <ZoomContainer cssScale={cssScale} isZooming={isZooming} innerRef={transformRef}>
            <VirtualizedList
              numPages={numPages}
              pdfDocument={pdfDocument}
              pdfScale={pdfScale}
              cssScale={cssScale}
              interactionScale={interactionScale}
              containerWidth={containerSize.width}
              containerHeight={containerSize.height}
              pageRegistry={pageRegistry ?? []}
              highlights={highlights}
              annotations={annotations}
              comments={comments}
              activeStroke={activeStroke}
              tool={isViewOnly ? 'select' : tool}
              isZooming={isZooming}
              isResizing={isResizing}
              onStartStroke={startStroke}
              onContinueStroke={continueStroke}
              onEndStroke={endStroke}
              onEraseAt={eraseAt}
              onAddHighlight={handleAddHighlight}
              onOpenComment={handleOpenComment}
              onOpenCommentStyle={handleOpenCommentStyle}
              activeCommentId={activeCommentId}
              commentMode={commentMode}
              commentPopoverMaxWidth={commentPopoverMaxWidth}
              commentPopoverMaxHeight={commentPopoverMaxHeight}
              onCloseComment={handleCloseComment}
              onUpdateCommentSnapshot={handleCommentSnapshotChange}
              onCommentModeChange={handleCommentModeChange}
              selectedAnnotationId={selectedAnnotationId}
              viewOnly={isViewOnly}
              onCreateTextAnnotation={handleCreateTextAnnotation}
              onSelectAnnotation={handleSelectAnnotation}
              onMoveAnnotation={moveAnnotation}
              onUpdateTextAnnotation={updateTextAnnotation}
              listRef={listRef}
              outerRef={outerRefCallback}
              innerRef={innerRef}
              onItemsRendered={(visibleStartIndex, visibleStopIndex) => {
                setCurrentPage(visibleStartIndex + 1)
                visibleRangeRef.current = { start: visibleStartIndex, stop: visibleStopIndex }
              }}
            />
          </ZoomContainer>
        ) : (
          <div className="pdf-viewer-empty">
            <p>Open a PDF file to get started</p>
            <button className="open-file-button" onClick={handleOpenFile}>Open PDF</button>
            {error && <p style={{ color: '#ff6b6b', marginTop: 16 }}>{error.message}</p>}
          </div>
        )}
        {!isViewOnly && tool === 'screenshot' && (
          <ScreenshotOverlay
            active={true}
            statusText={screenshotStatus}
            onCancel={handleCancelScreenshot}
            onSelectionConfirmed={handleCaptureScreenshotSelection}
            onAskAI={handleScreenshotAskAI}
            onSaveToNote={handleScreenshotSaveToNote}
            onSaveToDesktop={handleScreenshotSaveToDesktop}
          />
        )}
      </div>
    </>
  )

  return (
    <div className="pdf-card" ref={cardRef} onMouseDown={handleCardPointerDown}>
        <div
          className={`style-window pen-style-window ${!isViewOnly && tool === 'pen' ? 'open' : ''}`}
        >
          <div className="highlight-panel-header">
            <span>Pen Style</span>
          </div>
          <div className="highlight-panel-row">
            <label htmlFor="pen-color">Ink</label>
            <div className="highlight-color-inputs">
              <input
                id="pen-color"
                type="color"
                value={penColor}
                onChange={(event) => setPenColor(event.target.value)}
                aria-label="Pen color"
              />
              <input
                type="text"
                value={penColor}
                onChange={(event) => setPenColor(normalizeHexColor(event.target.value, penColor))}
                className="highlight-hex"
                aria-label="Pen hex color"
              />
            </div>
          </div>
          <div className="highlight-swatch-row">
            {PEN_SWATCHES.map((swatch) => (
              <button
                key={swatch}
                type="button"
                className={`highlight-swatch ${penColor === swatch ? 'active' : ''}`}
                style={{ backgroundColor: swatch }}
                onClick={() => setPenColor(swatch)}
                aria-label={`Pen color ${swatch}`}
              />
            ))}
          </div>
          <div className="highlight-panel-row">
            <label htmlFor="pen-width">Size</label>
            <div className="highlight-slider">
              <input
                id="pen-width"
                type="range"
                min="1"
                max="12"
                step="1"
                value={penWidth}
                onChange={(event) => setPenWidth(Math.min(Math.max(Number(event.target.value), 1), 12))}
              />
              <span>{Math.round(penWidth)}px</span>
            </div>
          </div>
        </div>

        <div
          className={`style-window annotation-style-window ${!isViewOnly && selectedAnnotation && selectedAnnotation.type !== 'text' && tool === 'select' ? 'open' : ''}`}
        >
          <div className="highlight-panel-header">
            <span>Annotation</span>
          </div>
          <div className="highlight-panel-row">
            <label>Move</label>
            <span className="style-tip">Drag the stroke directly on the page to reposition it.</span>
          </div>
          <button
            type="button"
            className="highlight-delete-btn"
            onClick={handleDeleteSelectedAnnotation}
          >
            Delete
          </button>
        </div>

        <div
          className={`style-window text-style-window ${!isViewOnly && selectedAnnotation?.type === 'text' ? 'open' : ''}`}
        >
          <div className="highlight-panel-header">
            <span>Text Box Style</span>
            <button
              type="button"
              className="highlight-delete-btn"
              onClick={handleDeleteSelectedAnnotation}
            >
              Delete
            </button>
          </div>
          <div className="highlight-panel-row">
            <label htmlFor="text-bg">Background</label>
            <div className="highlight-color-inputs">
              <input
                id="text-bg"
                type="color"
                value={textBackgroundColor}
                onChange={(event) => {
                  const value = event.target.value
                  setTextBackgroundColor(value)
                  handleUpdateSelectedTextStyle({ backgroundColor: value })
                }}
                aria-label="Text box background color"
              />
              <input
                type="text"
                value={textBackgroundColor}
                className="highlight-hex"
                onChange={(event) => {
                  const value = normalizeHexColor(event.target.value, textBackgroundColor)
                  setTextBackgroundColor(value)
                  handleUpdateSelectedTextStyle({ backgroundColor: value })
                }}
                aria-label="Text box background hex color"
              />
            </div>
          </div>
          <div className="highlight-swatch-row">
            {TEXT_BG_SWATCHES.map((swatch) => (
              <button
                key={swatch}
                type="button"
                className={`highlight-swatch ${textBackgroundColor === swatch ? 'active' : ''}`}
                style={{ backgroundColor: swatch }}
                onClick={() => {
                  setTextBackgroundColor(swatch)
                  handleUpdateSelectedTextStyle({ backgroundColor: swatch })
                }}
                aria-label={`Text background ${swatch}`}
              />
            ))}
          </div>
          <div className="highlight-panel-row">
            <label htmlFor="text-color">Text</label>
            <div className="highlight-color-inputs">
              <input
                id="text-color"
                type="color"
                value={textColor}
                onChange={(event) => {
                  const value = event.target.value
                  setTextColor(value)
                  handleUpdateSelectedTextStyle({ textColor: value })
                }}
                aria-label="Text color"
              />
              <input
                type="text"
                value={textColor}
                className="highlight-hex"
                onChange={(event) => {
                  const value = normalizeHexColor(event.target.value, textColor)
                  setTextColor(value)
                  handleUpdateSelectedTextStyle({ textColor: value })
                }}
                aria-label="Text color hex"
              />
            </div>
          </div>
          <div className="highlight-panel-row">
            <label htmlFor="text-font">Font</label>
            <select
              id="text-font"
              className="style-select"
              value={textFontFamily}
              onChange={(event) => {
                const value = event.target.value
                setTextFontFamily(value)
                handleUpdateSelectedTextStyle({ fontFamily: value })
              }}
            >
              {TEXT_FONT_CHOICES.map((font) => (
                <option key={font} value={font}>{font}</option>
              ))}
            </select>
          </div>
          <div className="highlight-panel-row">
            <label htmlFor="text-size">Size</label>
            <div className="highlight-slider">
              <input
                id="text-size"
                type="range"
                min="12"
                max="42"
                step="1"
                value={textFontSize}
                onChange={(event) => {
                  const value = Math.min(Math.max(Number(event.target.value), 12), 42)
                  setTextFontSize(value)
                  handleUpdateSelectedTextStyle({ fontSize: value })
                }}
              />
              <span>{Math.round(textFontSize)}px</span>
            </div>
          </div>
          <div className="text-style-toggle-row">
            <button
              type="button"
              className={`highlight-style-btn ${textRounded ? 'active' : ''}`}
              onClick={() => {
                const next = !textRounded
                setTextRounded(next)
                handleUpdateSelectedTextStyle({ rounded: next })
              }}
            >
              Rounded
            </button>
            <button
              type="button"
              className={`highlight-style-btn ${textFramed ? 'active' : ''}`}
              onClick={() => {
                const next = !textFramed
                setTextFramed(next)
                handleUpdateSelectedTextStyle({ framed: next })
              }}
            >
              Frame
            </button>
          </div>
        </div>

        <div
          className={`style-window highlight-settings-panel ${selectedHighlightId && !isViewOnly ? 'open' : ''}`}
          ref={highlightPanelRef}
        >
          <div className="highlight-panel-header">
            <span>Annotation</span>
            <button
              type="button"
              className="highlight-delete-btn"
              onClick={handleDeleteHighlight}
            >
              Delete
            </button>
          </div>

          <div className="highlight-panel-row">
            <label>Style</label>
            <div className="highlight-style-toggle">
              <button
                type="button"
                className={`highlight-style-btn ${highlightStyle === 'highlight' ? 'active' : ''}`}
                onClick={() => handleHighlightStyleChange('highlight')}
              >
                Highlight
              </button>
              <button
                type="button"
                className={`highlight-style-btn ${highlightStyle === 'underline' ? 'active' : ''}`}
                onClick={() => handleHighlightStyleChange('underline')}
              >
                Underline
              </button>
              <button
                type="button"
                className={`highlight-style-btn ${highlightStyle === 'strikethrough' ? 'active' : ''}`}
                onClick={() => handleHighlightStyleChange('strikethrough')}
              >
                Strike
              </button>
            </div>
          </div>

          <div className="highlight-panel-row">
            <label htmlFor="highlight-color">Color</label>
            <div className="highlight-color-inputs">
              <input
                id="highlight-color"
                type="color"
                value={highlightColor}
                onChange={(event) => {
                  const value = event.target.value
                  setHighlightColor(value)
                  if (selectedHighlightId) {
                    updateHighlightGroup(selectedHighlightId, { color: value })
                  }
                }}
                aria-label="Highlight color"
              />
              <input
                type="text"
                value={highlightColor}
                onChange={(event) => handleHighlightColorInput(event.target.value)}
                className="highlight-hex"
                aria-label="Highlight hex color"
              />
            </div>
          </div>

          <div className="highlight-swatch-row">
            {HIGHLIGHT_SWATCHES.map((swatch) => (
              <button
                key={swatch}
                type="button"
                className={`highlight-swatch ${highlightColor === swatch ? 'active' : ''}`}
                style={{ backgroundColor: swatch }}
                onClick={() => {
                  setHighlightColor(swatch)
                  if (selectedHighlightId) {
                    updateHighlightGroup(selectedHighlightId, { color: swatch })
                  }
                }}
                aria-label={`Highlight color ${swatch}`}
              />
            ))}
          </div>

          <div className="highlight-panel-row">
            <label htmlFor="highlight-opacity">Opacity</label>
            <div className="highlight-slider">
              <input
                id="highlight-opacity"
                type="range"
                min="0.1"
                max="1"
                step="0.05"
                value={highlightOpacity}
                onChange={(event) => handleHighlightOpacityChange(event.target.value)}
              />
              <span>{Math.round(highlightOpacity * 100)}%</span>
            </div>
          </div>

          <div className="highlight-panel-row">
            <label htmlFor="highlight-width">Thickness</label>
            <div className="highlight-slider">
              <input
                id="highlight-width"
                type="range"
                min={highlightThicknessMin}
                max={highlightThicknessMax}
                step={highlightStyle === 'highlight' ? 2 : 1}
                value={highlightWidth}
                onChange={(event) => handleHighlightWidthChange(event.target.value)}
              />
              <span>{Math.round(highlightWidth)}px</span>
            </div>
          </div>

          <div className="highlight-preview">
            <span>Preview</span>
            <div
              className="highlight-preview-bar"
              style={{
                backgroundColor: highlightColor,
                opacity: highlightOpacity,
                height: `${Math.max(6, highlightWidth * 0.6)}px`
              }}
            />
          </div>
        </div>

        <div
          className={`style-window comment-settings-panel ${selectedCommentId && !isViewOnly ? 'open' : ''}`}
          ref={commentPanelRef}
        >
          <div className="highlight-panel-header">
            <span>Comment Style</span>
            <button
              type="button"
              className="highlight-delete-btn"
              onClick={handleDeleteComment}
            >
              Delete
            </button>
          </div>

          <div className="highlight-panel-row">
            <label>Style</label>
            <div className="highlight-style-toggle comment-style-toggle">
              <button
                type="button"
                className={`highlight-style-btn ${commentStyle === 'underline' ? 'active' : ''}`}
                onClick={() => handleCommentStyleChange('underline')}
              >
                Underline
              </button>
              <button
                type="button"
                className={`highlight-style-btn ${commentStyle === 'strikethrough' ? 'active' : ''}`}
                onClick={() => handleCommentStyleChange('strikethrough')}
              >
                Strike
              </button>
            </div>
          </div>

          <div className="highlight-panel-row">
            <label htmlFor="comment-color">Color</label>
            <div className="highlight-color-inputs">
              <input
                id="comment-color"
                type="color"
                value={commentColor}
                onChange={(event) => {
                  const value = event.target.value
                  setCommentColor(value)
                  persistCommentStyle({ color: value })
                }}
                aria-label="Comment color"
              />
              <input
                type="text"
                value={commentColor}
                onChange={(event) => handleCommentColorInput(event.target.value)}
                className="highlight-hex"
                aria-label="Comment hex color"
              />
            </div>
          </div>

          <div className="highlight-swatch-row">
            {HIGHLIGHT_SWATCHES.map((swatch) => (
              <button
                key={swatch}
                type="button"
                className={`highlight-swatch ${commentColor === swatch ? 'active' : ''}`}
                style={{ backgroundColor: swatch }}
                onClick={() => {
                  setCommentColor(swatch)
                  persistCommentStyle({ color: swatch })
                }}
                aria-label={`Comment color ${swatch}`}
              />
            ))}
          </div>

          <div className="highlight-panel-row">
            <label htmlFor="comment-opacity">Opacity</label>
            <div className="highlight-slider">
              <input
                id="comment-opacity"
                type="range"
                min="0.1"
                max="1"
                step="0.05"
                value={commentOpacity}
                onChange={(event) => handleCommentOpacityChange(event.target.value)}
              />
              <span>{Math.round(commentOpacity * 100)}%</span>
            </div>
          </div>

          <div className="highlight-panel-row">
            <label htmlFor="comment-thickness">Thickness</label>
            <div className="highlight-slider">
              <input
                id="comment-thickness"
                type="range"
                min="1"
                max="12"
                step="1"
                value={commentThickness}
                onChange={(event) => handleCommentThicknessChange(event.target.value)}
              />
              <span>{Math.round(commentThickness)}px</span>
            </div>
          </div>

          <div className="highlight-preview">
            <span>Preview</span>
            <div
              className="highlight-preview-bar"
              style={{
                backgroundColor: commentColor,
                opacity: commentOpacity,
                height: `${Math.max(2, commentThickness)}px`
              }}
            />
          </div>
        </div>

        <div className="pdf-viewer">
          <FloatingToolbar
            visible={true}
            tool={isViewOnly ? 'select' : tool}
            viewOnly={isViewOnly}
            zoomLevel={pdfScale}
            onToolChange={handleToolChange}
            onZoomIn={handleZoomIn}
            onZoomOut={handleZoomOut}
            onResetZoom={resetZoom}
            onToggleViewOnly={handleToggleViewOnly}
          />
          {content}
        </div>

        <div
          ref={scrollbarTrackRef}
          className="pdf-scrollbar"
          onMouseDown={handleScrollbarTrackMouseDown}
          style={{
            position: scrollbarFrame.visible ? 'fixed' : 'absolute',
            top: scrollbarFrame.visible ? `${scrollbarFrame.top}px` : undefined,
            left: scrollbarFrame.visible ? `${scrollbarFrame.left}px` : undefined,
            height: scrollbarFrame.visible ? `${scrollbarFrame.height}px` : undefined
          }}
        >
          <div
            className="pdf-scrollbar-thumb"
            style={{
              height: `${scrollbarState.thumbHeight}px`,
              transform: `translateY(${scrollbarState.thumbTop}px)`
            }}
            onMouseDown={handleScrollbarThumbMouseDown}
          />
        </div>

        {pdfDocument && (
          <PageNumberPill current={currentPage} total={numPages} onJumpToPage={handleJumpToPage} />
        )}

        <SelectionToolbar
          visible={!isViewOnly && !!textSelection && tool === 'select'}
          position={toolbarPosition}
          selectedText={selectedText}
          onExplain={handleExplain}
          onAskAI={handleAskAI}
          onComment={handleComment}
          onCopy={handleCopyFromToolbar}
          onHighlight={handleHighlightFromToolbar}
        />
        {(zoomCaptureEnabled || zoomReplayName) && (
          <div
            className="zoom-capture-overlay"
            style={{
              position: 'fixed',
              top: 12,
              right: 12,
              zIndex: 300,
              background: 'rgba(15, 23, 42, 0.92)',
              color: '#F8FAFC',
              padding: '10px 12px',
              borderRadius: 8,
              fontSize: 12,
              lineHeight: 1.4,
              minWidth: 220,
              boxShadow: '0 8px 24px rgba(0,0,0,0.25)'
            }}
          >
            <div>{`capture: ${zoomCaptureActive ? 'on' : 'off'} (${zoomCaptureName})`}</div>
            <div>{`events: ${zoomCaptureCount}`}</div>
            {zoomCaptureLastEvent && <div>{`last: ${zoomCaptureLastEvent}`}</div>}
            <div>{`replay: ${zoomReplayActive ? 'on' : 'off'}${zoomReplayName ? ` (${zoomReplayName})` : ''}`}</div>
            <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
              <button onClick={zoomCaptureActive ? stopZoomCapture : startZoomCapture}>
                {zoomCaptureActive ? 'Stop Capture' : 'Start Capture'}
              </button>
              <button onClick={() => exportZoomTrace(zoomCaptureName)}>
                Export
              </button>
              <button onClick={() => clearZoomTrace(zoomCaptureName)}>
                Clear
              </button>
              {zoomReplayName && (
                <button onClick={() => {
                  const trace = loadZoomTrace(zoomReplayName)
                  if (trace) startZoomReplay(trace)
                }}>
                  Replay
                </button>
              )}
              {zoomReplayActive && (
                <button onClick={stopZoomReplay}>Stop</button>
              )}
            </div>
            {zoomInputDebugEnabled && zoomInputDebugLog.length > 0 && (
              <div
                style={{
                  marginTop: 8,
                  paddingTop: 8,
                  borderTop: '1px solid rgba(148, 163, 184, 0.35)',
                  maxHeight: 160,
                  overflow: 'auto',
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                  fontSize: 11
                }}
              >
                {zoomInputDebugLog.map((line, idx) => (
                  <div key={`zoom-input-debug-${idx}`}>{line}</div>
                ))}
              </div>
            )}
          </div>
        )}
        {zoomDebugEnabled && zoomDebugFrame && (
          <div
            className="zoom-debug-overlay"
            style={{
              position: 'fixed',
              left: 12,
              bottom: 12,
              zIndex: 300,
              background: 'rgba(15, 23, 42, 0.92)',
              color: '#F8FAFC',
              padding: '10px 12px',
              borderRadius: 8,
              fontSize: 12,
              lineHeight: 1.4,
              minWidth: 260,
              maxWidth: 520,
              boxShadow: '0 8px 24px rgba(0,0,0,0.25)',
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace'
            }}
          >
            <div>{`page: ${zoomDebugFrame.pageNumber ?? '-'}`}</div>
            <div>{`driftX: ${zoomDebugFrame.centerDriftPx.toFixed(1)}px`}</div>
            <div>{`pageW/viewW: ${zoomDebugFrame.centerWidthPx.toFixed(1)} / ${zoomDebugFrame.clientWidth.toFixed(1)}`}</div>
            <div>{`scrollLeft: ${zoomDebugFrame.scrollLeft.toFixed(1)} (max ${(Math.max(0, zoomDebugFrame.scrollWidth - zoomDebugFrame.clientWidth)).toFixed(1)})`}</div>
            <div>{`innerMin(style/computed): ${zoomDebugFrame.innerStyleMinWidthPx.toFixed(1)} / ${zoomDebugFrame.innerComputedMinWidthPx.toFixed(1)}`}</div>
            <div>{`scale pdf=${pdfScale.toFixed(3)} ratio=${zoomDebugFrame.visualRatio.toFixed(3)} visual=${zoomDebugFrame.visualScale.toFixed(3)} tile=${zoomDebugFrame.pageTileRenderScale.toFixed(3)} preview=${zoomDebugFrame.pagePreviewReady ? 1 : 0}`}</div>
            <div>{`active now: ${zoomDebugFrame.gestureZooming || zoomDebugFrame.visualTransform ? 1 : 0}`}</div>
            {zoomDebugLastActiveFrame && (
              <div>{`last active ${Math.max(0, zoomDebugFrame.timestampMs - zoomDebugLastActiveAt).toFixed(0)}ms ago: ratio=${zoomDebugLastActiveFrame.visualRatio.toFixed(3)} visual=${zoomDebugLastActiveFrame.visualScale.toFixed(3)} tiles=${zoomDebugLastActiveFrame.centerTileCanvasCount}`}</div>
            )}
            <div>{`center tiles: ${zoomDebugFrame.centerTileCanvasCount} scales (${zoomDebugFrame.centerTileScaleCount}, ${zoomDebugFrame.centerTileScaleMin.toFixed(2)}-${zoomDebugFrame.centerTileScaleMax.toFixed(2)}): ${zoomDebugFrame.centerTileScaleSummary}`}</div>
            <div>{`center ready: ${zoomDebugFrame.centerTilesCenterReady ? 1 : 0} complete: ${zoomDebugFrame.centerTilesComplete ? 1 : 0}`}</div>
            <div>{`tile scales (${zoomDebugFrame.tileScaleCount}, ${zoomDebugFrame.tileScaleMin.toFixed(2)}-${zoomDebugFrame.tileScaleMax.toFixed(2)}): ${zoomDebugFrame.tileScaleSummary}`}</div>
            <div>{`flags g/v/p: ${zoomDebugFrame.gestureZooming ? 1 : 0}/${zoomDebugFrame.visualTransform ? 1 : 0}/${zoomDebugFrame.postCommitPan ? 1 : 0}`}</div>
            <div>{`gesture snap: ${zoomDebugFrame.gestureSnapshotActive ? 1 : 0} release=${zoomDebugFrame.gestureSnapshotReleasing ? 1 : 0} active=${zoomDebugFrame.gestureSnapshotReleaseActive ? 1 : 0} abort=${zoomDebugFrame.gestureSnapshotScrollAbort ? 1 : 0} pad=${zoomDebugFrame.gestureSnapshotPadding.toFixed(2)} ratio=${zoomDebugFrame.gestureSnapshotRatio.toFixed(3)} base=${zoomDebugFrame.gestureSnapshotBaseRatio.toFixed(3)}`}</div>
            {zoomDebugFrame.gestureOriginLocal && zoomDebugFrame.gestureOriginScreen && (
              <div>{`origin local=${zoomDebugFrame.gestureOriginLocal.x.toFixed(1)},${zoomDebugFrame.gestureOriginLocal.y.toFixed(1)} screen=${zoomDebugFrame.gestureOriginScreen.x.toFixed(1)},${zoomDebugFrame.gestureOriginScreen.y.toFixed(1)}`}</div>
            )}
            <div>{`wheel d=${zoomDebugFrame.lastWheelDelta.toFixed(2)} m=${zoomDebugFrame.lastWheelDeltaMode} gap=${zoomDebugFrame.lastWheelGapMs.toFixed(0)}ms ctrl=${zoomDebugFrame.lastWheelCtrl ? 1 : 0} meta=${zoomDebugFrame.lastWheelMeta ? 1 : 0}`}</div>
            <div>{`wheel acc=${zoomDebugFrame.lastWheelAccumulated.toFixed(2)} next=${zoomDebugFrame.lastWheelNextVisual.toFixed(4)}`}</div>
            <div>{`tiles queue=${zoomDebugFrame.tileQueueLength} active=${zoomDebugFrame.tileActiveJobs} v/a/p/bg=${zoomDebugFrame.tileVisibleQueued}/${zoomDebugFrame.tileAdjacentQueued}/${zoomDebugFrame.tilePreloadQueued}/${zoomDebugFrame.tileBackgroundQueued}`}</div>
            <div>{`tiles cache=${zoomDebugFrame.tileCacheCount} usage=${zoomDebugFrame.tileCacheUsagePercent.toFixed(1)}%`}</div>
            <div>{`canvas pool inUse/total/hard=${zoomDebugFrame.canvasPoolInUse}/${zoomDebugFrame.canvasPoolTotal}/${zoomDebugFrame.canvasPoolHardMax}`}</div>
          </div>
        )}
    </div>
  )
}
