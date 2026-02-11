import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  DEFAULT_SCALE,
  MAX_SCALE,
  MIN_SCALE,
  ZOOM_DEBOUNCE_MS,
  getNextZoomLevel,
  getPrevZoomLevel
} from '@/utils/constants'

type ZoomScaleSource = 'programmatic' | 'wheel' | 'gesture'
type ZoomInteractionMode = 'wheel' | 'gesture'
type ZoomInputAuthority = 'idle' | 'mixed-pending' | 'wheel-active' | 'gesture-active'
type ZoomLifecycleState = 'idle' | 'gesture-active' | 'commit-pending' | 'handoff' | 'settled'
type CommitReason = 'debounce' | 'gestureend'
type WheelInputMode = 'unknown' | 'trackpad-pinch' | 'wheel-scroll'
type ResolvedWheelInputMode = Exclude<WheelInputMode, 'unknown'>

const WHEEL_TRACKPAD_CTRL_DELTA_THRESHOLD = 8
const WHEEL_TRACKPAD_CTRL_GAP_MS = 60
const WHEEL_PINCH_LATCH_MS = 35
const WHEEL_PINCH_LATCH_ABS_DELTA_MAX = 5
const WHEEL_PINCH_LATCH_JITTER_DELTA = 1.2
const WHEEL_CONTINUATION_MAX_GAP_MS = 35
const WHEEL_FRAGMENTED_HARD_IDLE_MS = 900

const resolveWheelInputMode = ({
  ctrlKey,
  metaKey,
  metaPhysicalDown,
  deltaMode,
  deltaY,
  wheelGapMs
}: {
  ctrlKey: boolean
  metaKey: boolean
  metaPhysicalDown: boolean
  deltaMode: number
  deltaY: number
  wheelGapMs: number
}): ResolvedWheelInputMode => {
  const syntheticMetaPinch = metaKey && !ctrlKey && !metaPhysicalDown
  if (syntheticMetaPinch) return 'trackpad-pinch'
  if (ctrlKey && deltaMode === 0) return 'trackpad-pinch'
  if (ctrlKey && deltaMode !== 0) {
    if (
      Math.abs(deltaY) <= WHEEL_TRACKPAD_CTRL_DELTA_THRESHOLD &&
      wheelGapMs <= WHEEL_TRACKPAD_CTRL_GAP_MS
    ) {
      return 'trackpad-pinch'
    }
    return 'wheel-scroll'
  }
  return 'wheel-scroll'
}

interface UseZoomGestureOptions {
  initialScale?: number
  minScale?: number
  maxScale?: number
  /**
   * Base content width in "scale = 1" coordinates (e.g. max PDF page width).
   * When provided, we can compute centering offsets deterministically instead of
   * inferring from scrollWidth (which is >= clientWidth).
   */
  baseContentWidth?: number
  onScaleChange?: (oldScale: number, newScale: number, source: ZoomScaleSource) => void
  onCommitScroll?: (
    left: number,
    top: number,
    meta?: {
      preserveNarrowHorizontalScroll?: boolean
      expectedNarrowCommit?: boolean
      estimatedContentWidth?: number
      viewportWidth?: number
      targetLeftForReveal?: number
      currentCenteringOffset?: number
      nextCenteringOffset?: number
    }
  ) => void
  onZoomStart?: (originX: number, originY: number) => boolean | void
  onZoomVisual?: (ratio: number, originX: number, originY: number) => void
  onZoomCommit?: () => void
  onCommitTransform?: (
    ratio: number,
    source: ZoomScaleSource,
    originX?: number,
    originY?: number
  ) => void
  onInteractionStateChange?: (active: boolean, mode: ZoomInteractionMode) => void
  onLifecycleStateChange?: (state: ZoomLifecycleState, mode: ZoomInteractionMode | null) => void
  shouldCommitInteraction?: (context: {
    mode: ZoomInteractionMode
    reason: CommitReason
    elapsedMs: number
  }) => boolean
  commitMaxWaitMs?: number
  shouldResetTransform?: (source: ZoomScaleSource) => boolean
  /**
   * When false, zoom lifecycle callbacks are ignored (prevents snapshot overlays).
   */
  enableZoomCallbacks?: boolean
  getScrollContainer?: () => HTMLElement | null | undefined
  targetRef?: React.RefObject<HTMLElement>
  transformRef?: React.RefObject<HTMLElement>
  contentRef?: React.RefObject<HTMLElement>
}

interface UseZoomGestureReturn {
  pdfScale: number
  cssScale: number
  isZooming: boolean
  zoomIn: () => void
  zoomOut: () => void
  resetZoom: () => void
  setScale: (scale: number) => void
  freezeZoom: (scale?: number) => void
  thawZoom: () => void
  /** Callback ref for attaching non-passive wheel listener - use this on the scroll container */
  wheelListenerRef: (node: HTMLElement | null) => void
}

type ZoomListenerTarget = HTMLElement & {
  __wheelHandler?: EventListener
  __gestureStartHandler?: EventListener
  __gestureChangeHandler?: EventListener
  __gestureEndHandler?: EventListener
}

type GestureLikeEvent = Event & {
  scale?: number
  clientX?: number
  clientY?: number
  __pdfZoomScaleMode?: GestureScaleMode
}

type ZoomHandledEvent = Event & {
  __pdfZoomHandled?: boolean
}

type GestureScaleMode = 'absolute' | 'incremental'

type PinchDetail = {
  type: 'begin' | 'update' | 'end'
  scale?: number
  x?: number | null
  y?: number | null
}

type WheelDetail = {
  deltaY?: number
  deltaMode?: number
  ctrlKey?: boolean
  metaKey?: boolean
  x?: number | null
  y?: number | null
}

export function useZoomGesture(options: UseZoomGestureOptions = {}): UseZoomGestureReturn {
  const {
    initialScale = DEFAULT_SCALE,
    minScale = MIN_SCALE,
    maxScale = MAX_SCALE,
    baseContentWidth,
    onScaleChange,
    onCommitScroll,
    onZoomStart,
    onZoomVisual,
    onZoomCommit,
    onCommitTransform,
    onInteractionStateChange,
    onLifecycleStateChange,
    shouldCommitInteraction,
    commitMaxWaitMs = 320,
    shouldResetTransform,
    enableZoomCallbacks = true,
    getScrollContainer,
    targetRef,
    transformRef,
    contentRef
  } = options

  const [pdfScale, setPdfScale] = useState<number>(initialScale)
  const [cssScale] = useState<number>(1)
  const [isZooming, setIsZooming] = useState<boolean>(false)
  const getScrollContainerRef = useRef(getScrollContainer)
  // Use ref for isZooming to avoid handleWheel recreation on state change
  const isZoomingRef = useRef<boolean>(false)
  const lastScaleRef = useRef<number>(initialScale)
  const renderedScaleRef = useRef<number>(initialScale)
  const visualScaleRef = useRef<number>(initialScale)
  const lastCommitSourceRef = useRef<ZoomScaleSource>('programmatic')
  const wheelTimeoutRef = useRef<NodeJS.Timeout | null>(null)
  const hardCommitTimeoutRef = useRef<NodeJS.Timeout | null>(null)
  const transformResetFallbackTimeoutRef = useRef<NodeJS.Timeout | null>(null)
  const anchorRef = useRef<{ x: number; y: number; cursorX: number; cursorY: number } | null>(null)
  const gestureOriginRef = useRef<{ x: number; y: number } | null>(null)
  const gestureStartScaleRef = useRef<number>(initialScale)
  const interactionModeRef = useRef<ZoomInteractionMode | null>(null)
  const wheelAccumulatedDeltaRef = useRef<number>(0)
  const snapshotActiveRef = useRef<boolean>(false)
  const skipZoomCallbacksRef = useRef<boolean>(false)
  const skipCommitTransformRef = useRef<boolean>(false)
  const commitOriginRef = useRef<{ x: number; y: number } | null>(null)
  const wheelGestureTrackpadLikeRef = useRef(false)
  const lifecycleStateRef = useRef<ZoomLifecycleState>('idle')
  const commitPendingSinceRef = useRef<number | null>(null)
  const commitRetryRafRef = useRef<number | null>(null)
  const lastInputAtRef = useRef<number>(performance.now())
  const pendingCommitReasonRef = useRef<CommitReason>('debounce')
  const inputAuthorityRef = useRef<ZoomInputAuthority>('idle')
  const interactionStartedAtRef = useRef<number | null>(null)
  const interactionStartScaleRef = useRef<number>(initialScale)
  const lastWheelInputAtRef = useRef<number>(0)
  const lastGestureInputAtRef = useRef<number>(0)
  const interactionIdRef = useRef<number>(0)
  const pinchActiveRef = useRef(false)
  const metaKeyPressedRef = useRef(false)
  const wheelEvidenceCountRef = useRef<number>(0)
  const gestureEvidenceCountRef = useRef<number>(0)
  const wheelPacketCountRef = useRef<number>(0)
  const gesturePacketCountRef = useRef<number>(0)
  const gestureLastScaleRef = useRef<number>(1)
  const gestureScaleModeRef = useRef<GestureScaleMode | null>(null)
  const wheelInputModeRef = useRef<WheelInputMode>('unknown')
  const wheelLastEffectiveDeltaRef = useRef<number>(0)
  const wheelLastGainRef = useRef<number>(1)
  const wheelSparseTrackpadRef = useRef(false)
  const wheelSparseCommitDelayRef = useRef<number>(150)
  const wheelSparseHardIdleRef = useRef<number>(900)
  const lastPinchInputAtRef = useRef<number>(0)
  const wheelPinchLatchUntilRef = useRef<number>(0)
  const wheelLastAcceptedAtRef = useRef<number>(0)
  const wheelLastAcceptedSignRef = useRef<number>(0)
  const lastInteractionEndedAtRef = useRef<number>(0)
  const lastInteractionEndReasonRef = useRef<CommitReason | 'none'>('none')
  const interactionRestartCauseRef = useRef<string | null>(null)
  const commitQueuedAtRef = useRef<number | null>(null)
  const commitAppliedAtRef = useRef<number | null>(null)
  // Track attached element for wheel listener cleanup
  const attachedTargetRef = useRef<HTMLElement | null>(null)
  const SCALE_COMMIT_PRECISION = 10000 // 0.0001 step — finer precision avoids micro-jumps on commit
  const WHEEL_PIXEL_SENSITIVITY = 0.0065
  const WHEEL_TRACKPAD_PINCH_SENSITIVITY = 0.0062
  const WHEEL_DEADZONE = 0 // No deadzone — respond to even tiny trackpad gestures like Preview
  const WHEEL_EASING = 1.0 // Trackpad pinch easing; mouse wheel remains 1.0
  const WHEEL_SPARSE_GAP_MS = 160
  const WHEEL_SPARSE_MIN_DELTA = 4
  const WHEEL_TRACKPAD_DEBOUNCE_MS = 90
  const WHEEL_REVERSAL_GAP_MS = 34
  const WHEEL_REVERSAL_DEADBAND = 1.9
  const WHEEL_NOISE_FLOOR = 0.35
  const WHEEL_MIN_EFFECTIVE_DELTA = 0.9
  const WHEEL_MAX_BOOST = 1.35
  const WHEEL_TRACKPAD_ONSET_BOOST = 1.05
  const MIXED_ARBITRATION_WINDOW_MS = 180
  const GESTURE_PROMOTION_WINDOW_MS = 220
  const GESTURE_CONFIDENCE_DELTA = 0.002
  const WHEEL_PROMOTION_PACKETS = 2
  const GESTURE_SCALE_DAMPING = 1.0
  const GESTURE_EASING = 1.0
  const TRACKPAD_MAX_RATIO_STEP = 1.0
  const GESTURE_MAX_RATIO_STEP = 1.0
  const GESTURE_MODE_DELTA_THRESHOLD = 0.0015
  const GESTURE_NEAR_ONE_LIMIT = 0.08

  const setLifecycleState = useCallback((next: ZoomLifecycleState, mode?: ZoomInteractionMode | null) => {
    if (lifecycleStateRef.current === next) return
    lifecycleStateRef.current = next
    onLifecycleStateChange?.(next, mode ?? interactionModeRef.current)
  }, [onLifecycleStateChange])

  useEffect(() => {
    getScrollContainerRef.current = getScrollContainer
  }, [getScrollContainer])

  const resolveScrollContainer = useCallback(() => {
    return getScrollContainerRef.current?.() ?? targetRef?.current ?? null
  }, [targetRef])

  const emitWheelDebugEvent = useCallback((detail: Record<string, unknown>) => {
    if (typeof window === 'undefined') return
    try {
      const params = new URLSearchParams(window.location.search)
      const enabled =
        params.get('zoomDebug') === '1' ||
        window.localStorage.getItem('pdfviewer.zoomDebug') === '1'
      if (!enabled) return
    } catch {
      return
    }
    window.dispatchEvent(new CustomEvent('pdfviewer:zoom-wheel-debug', { detail }))
  }, [])

  const emitInputDebugEvent = useCallback((detail: Record<string, unknown>) => {
    if (typeof window === 'undefined') return
    try {
      const params = new URLSearchParams(window.location.search)
      const enabled =
        params.get('zoomInputDebug') === '1' ||
        window.localStorage.getItem('pdfviewer.zoomInputDebug') === '1' ||
        params.get('zoomMetrics') === '1' ||
        window.localStorage.getItem('pdfviewer.zoomMetrics') === '1' ||
        window.__PDFVIEWER_DEBUG__ === true
      if (!enabled) return
    } catch {
      return
    }
    const now = performance.now()
    const startedAt = interactionStartedAtRef.current
    const payload = {
      ts: now,
      absTsMs: Date.now(),
      interactionId: interactionIdRef.current,
      elapsedMs: startedAt != null ? Math.max(0, now - startedAt) : undefined,
      wheelPacketCount: wheelPacketCountRef.current,
      gesturePacketCount: gesturePacketCountRef.current,
      interactionRestartCause: interactionRestartCauseRef.current ?? undefined,
      commitQueuedAt: commitQueuedAtRef.current ?? undefined,
      commitAppliedAt: commitAppliedAtRef.current ?? undefined,
      ...detail
    }
    window.dispatchEvent(new CustomEvent('pdfviewer:zoom-input-debug', { detail: payload }))
  }, [])

  const setInputAuthority = useCallback((next: ZoomInputAuthority) => {
    const prev = inputAuthorityRef.current
    if (prev === next) return
    inputAuthorityRef.current = next
    if (next === 'wheel-active') {
      interactionModeRef.current = 'wheel'
      return
    }
    if (next === 'gesture-active') {
      interactionModeRef.current = 'gesture'
    }
  }, [])

  const cancelCommitRetryLoop = useCallback(() => {
    if (commitRetryRafRef.current != null) {
      cancelAnimationFrame(commitRetryRafRef.current)
      commitRetryRafRef.current = null
    }
  }, [])

  const clearHardCommitTimeout = useCallback(() => {
    if (hardCommitTimeoutRef.current) {
      clearTimeout(hardCommitTimeoutRef.current)
      hardCommitTimeoutRef.current = null
    }
  }, [])

  const clearTransformResetFallback = useCallback(() => {
    if (transformResetFallbackTimeoutRef.current) {
      clearTimeout(transformResetFallbackTimeoutRef.current)
      transformResetFallbackTimeoutRef.current = null
    }
  }, [])

  const armTransformResetFallback = useCallback(() => {
    clearTransformResetFallback()
    const delayMs = Math.max(commitMaxWaitMs + 300, 900)
    transformResetFallbackTimeoutRef.current = setTimeout(() => {
      transformResetFallbackTimeoutRef.current = null
      if (isZoomingRef.current) return
      const transformEl = transformRef?.current
      if (!transformEl) return
      const scaleVar = transformEl.style.getPropertyValue('--zoom-scale').trim()
      const txVar = transformEl.style.getPropertyValue('--zoom-tx').trim()
      const tyVar = transformEl.style.getPropertyValue('--zoom-ty').trim()
      const scale = Number.parseFloat(scaleVar)
      const tx = Number.parseFloat(txVar)
      const ty = Number.parseFloat(tyVar)
      const scaleActive =
        scaleVar !== '' && Number.isFinite(scale) && Math.abs(scale - 1) > 0.0001
      const translateActive =
        (txVar !== '' && Number.isFinite(tx) && Math.abs(tx) > 0.0001) ||
        (tyVar !== '' && Number.isFinite(ty) && Math.abs(ty) > 0.0001)
      if (!scaleActive && !translateActive) return
      transformEl.style.setProperty('--zoom-scale', '1')
      transformEl.style.setProperty('--zoom-ox', '0px')
      transformEl.style.setProperty('--zoom-oy', '0px')
      transformEl.style.setProperty('--zoom-tx', '0px')
      transformEl.style.setProperty('--zoom-ty', '0px')
    }, delayMs)
  }, [clearTransformResetFallback, commitMaxWaitMs, transformRef])

  const commitScale = useCallback((next: number, source: ZoomScaleSource = 'programmatic') => {
    const clamped = Math.min(Math.max(next, minScale), maxScale)
    const normalized = Math.round(clamped * SCALE_COMMIT_PRECISION) / SCALE_COMMIT_PRECISION
    const prev = lastScaleRef.current
    if (normalized === prev) return

    lastScaleRef.current = normalized
    lastCommitSourceRef.current = source
    setPdfScale(normalized)

    onScaleChange?.(prev, normalized, source)
  }, [minScale, maxScale, onScaleChange])

  const setScale = useCallback((scale: number) => {
    commitScale(scale, 'programmatic')
  }, [commitScale])

  useLayoutEffect(() => {
    const prevRenderedScale = renderedScaleRef.current
    renderedScaleRef.current = pdfScale
    if (prevRenderedScale !== pdfScale) {
      const transformEl = transformRef?.current
      if (transformEl) {
        const source = lastCommitSourceRef.current ?? 'programmatic'
        const shouldReset = shouldResetTransform ? shouldResetTransform(source) : true
        if (!shouldReset) {
          return
        }
        // Reset transform in the same layout pass as the new React scale commit.
        transformEl.style.setProperty('--zoom-scale', '1')
        transformEl.style.setProperty('--zoom-ox', '0px')
        transformEl.style.setProperty('--zoom-oy', '0px')
      }
    }
  }, [pdfScale, shouldResetTransform, transformRef])

  const zoomIn = useCallback(() => {
    commitScale(getNextZoomLevel(lastScaleRef.current), 'programmatic')
  }, [commitScale])

  const zoomOut = useCallback(() => {
    commitScale(getPrevZoomLevel(lastScaleRef.current), 'programmatic')
  }, [commitScale])

  const resetZoom = useCallback(() => {
    commitScale(DEFAULT_SCALE, 'programmatic')
  }, [commitScale])

  const updateTransform = useCallback((ratio: number, originX: number, originY: number) => {
    const transformEl = transformRef?.current
    if (!transformEl) return
    if (enableZoomCallbacks && snapshotActiveRef.current && onZoomVisual) {
      onZoomVisual(ratio, originX, originY)
      return
    }
    transformEl.style.transition = 'none'
    transformEl.style.setProperty('--zoom-ox', `${originX}px`)
    transformEl.style.setProperty('--zoom-oy', `${originY}px`)
    transformEl.style.setProperty('--zoom-scale', String(ratio))
    transformEl.style.setProperty('--zoom-tx', '0px')
    transformEl.style.setProperty('--zoom-ty', '0px')
  }, [enableZoomCallbacks, onZoomVisual, transformRef])

  const updateAnchorFromPointer = useCallback((clientX: number, clientY: number, outer: HTMLElement, currentRatio: number) => {
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return
    const outerRect = outer.getBoundingClientRect()
    const cursorX = (clientX - outerRect.left) / currentRatio
    const cursorY = (clientY - outerRect.top) / currentRatio

    const contentEl = contentRef?.current ?? (outer.firstElementChild as HTMLElement | null)
    const contentOffsetY = contentEl?.offsetTop ?? 0

    // Horizontal centering offset: when content width is narrower than viewport,
    // the page is centered (via CSS margin: auto) so "content x=0" starts after the offset.
    const viewportWidth = outer.clientWidth
    const contentWidth = typeof baseContentWidth === 'number' && baseContentWidth > 0
      ? baseContentWidth * renderedScaleRef.current
      : (contentEl?.scrollWidth ?? outer.scrollWidth)
    const centeringOffset = contentWidth > viewportWidth ? 0 : (viewportWidth - contentWidth) / 2

    const cursorInContentX = cursorX + outer.scrollLeft - centeringOffset
    const cursorInContentY = cursorY + outer.scrollTop - contentOffsetY
    const clampedContentX = Math.max(cursorInContentX, 0)
    const clampedContentY = Math.max(cursorInContentY, 0)

    anchorRef.current = {
      x: clampedContentX / renderedScaleRef.current,
      y: clampedContentY / renderedScaleRef.current,
      cursorX,
      cursorY
    }
  }, [baseContentWidth, contentRef])

  const updateCommitOrigin = useCallback((clientX: number, clientY: number, outer: HTMLElement) => {
    const outerRect = outer.getBoundingClientRect()
    const clampedX = Math.min(Math.max(clientX - outerRect.left, 0), outer.clientWidth)
    const clampedY = Math.min(Math.max(clientY - outerRect.top, 0), outer.clientHeight)
    commitOriginRef.current = { x: clampedX, y: clampedY }
  }, [])

  const commitGesture = useCallback((reason: CommitReason = 'debounce') => {
    cancelCommitRetryLoop()
    clearHardCommitTimeout()
    setLifecycleState('handoff')
    const rawNextScale = visualScaleRef.current
    const clampedNextScale = Math.min(Math.max(rawNextScale, minScale), maxScale)
    const nextScale = Math.round(clampedNextScale * SCALE_COMMIT_PRECISION) / SCALE_COMMIT_PRECISION
    const prevScale = lastScaleRef.current
    const authority = inputAuthorityRef.current
    const mode = interactionModeRef.current ?? 'wheel'
    const endedAt = performance.now()
    commitAppliedAtRef.current = endedAt
    lastInteractionEndedAtRef.current = endedAt
    lastInteractionEndReasonRef.current = reason
    interactionRestartCauseRef.current = null
    isZoomingRef.current = false
    setIsZooming(false)
    interactionModeRef.current = null
    wheelAccumulatedDeltaRef.current = 0
    wheelGestureTrackpadLikeRef.current = false
    commitPendingSinceRef.current = null
    interactionStartedAtRef.current = null
    lastWheelInputAtRef.current = 0
    lastGestureInputAtRef.current = 0
    pinchActiveRef.current = false
    wheelEvidenceCountRef.current = 0
    gestureEvidenceCountRef.current = 0
    wheelPacketCountRef.current = 0
    gesturePacketCountRef.current = 0
    wheelSparseTrackpadRef.current = false
    wheelSparseCommitDelayRef.current = WHEEL_TRACKPAD_DEBOUNCE_MS
    wheelSparseHardIdleRef.current = WHEEL_FRAGMENTED_HARD_IDLE_MS
    lastPinchInputAtRef.current = 0
    wheelPinchLatchUntilRef.current = 0
    gestureScaleModeRef.current = null
    gestureLastScaleRef.current = 1
    wheelInputModeRef.current = 'unknown'
    wheelLastEffectiveDeltaRef.current = 0
    wheelLastGainRef.current = 1

    snapshotActiveRef.current = false

    if (nextScale === prevScale) {
      const transformEl = transformRef?.current
      if (transformEl) {
        transformEl.style.setProperty('--zoom-scale', '1')
        transformEl.style.setProperty('--zoom-ox', '0px')
        transformEl.style.setProperty('--zoom-oy', '0px')
      }
      if (enableZoomCallbacks && !skipZoomCallbacksRef.current) {
        onZoomCommit?.()
      }
      skipZoomCallbacksRef.current = false
      skipCommitTransformRef.current = false
      onInteractionStateChange?.(false, mode)
      commitOriginRef.current = null
      setLifecycleState('settled', mode)
      requestAnimationFrame(() => {
        if (!isZoomingRef.current) {
          setLifecycleState('idle', mode)
        }
      })
      armTransformResetFallback()
      setInputAuthority('idle')
      return
    }

    const anchor = anchorRef.current
    const outer = resolveScrollContainer()
    if (anchor && outer) {
      // anchor.x/y are in document coordinates (scale-1)
      // Recalculate centering offset at new scale
      const viewportWidth = outer.clientWidth
      const inferredBaseContentWidth = (() => {
        if (typeof baseContentWidth === 'number' && baseContentWidth > 0) return baseContentWidth
        const contentEl = contentRef?.current ?? (outer.firstElementChild as HTMLElement | null)
        const prevContentWidth = contentEl?.scrollWidth ?? outer.scrollWidth
        return prevScale > 0 ? prevContentWidth / prevScale : prevContentWidth
      })()
      const estimatedCurrentContentWidth = Math.max(0, inferredBaseContentWidth * prevScale)
      const estimatedNewContentWidth = Math.max(0, inferredBaseContentWidth * nextScale)
      const currentCenteringOffset =
        estimatedCurrentContentWidth > viewportWidth ? 0 : (viewportWidth - estimatedCurrentContentWidth) / 2

      const newCenteringOffset =
        estimatedNewContentWidth > viewportWidth ? 0 : (viewportWidth - estimatedNewContentWidth) / 2
      const maxLeft = Math.max(0, estimatedNewContentWidth - viewportWidth)

      // Chrome-like continuity: compute the reveal target deterministically at commit
      // time so handoff does not depend on transient scroll positions.
      const desiredLeft = anchor.x * nextScale + newCenteringOffset - anchor.cursorX
      const preserveNarrowHorizontalScroll = estimatedNewContentWidth <= viewportWidth + 0.5
      const expectedNarrowCommit = preserveNarrowHorizontalScroll
      const targetLeftForReveal = Math.min(maxLeft, Math.max(0, desiredLeft))
      const left = targetLeftForReveal
      const top = Math.max(0, anchor.y * nextScale - anchor.cursorY)
      onCommitScroll?.(left, top, {
        preserveNarrowHorizontalScroll,
        expectedNarrowCommit,
        estimatedContentWidth: estimatedNewContentWidth,
        viewportWidth,
        targetLeftForReveal,
        currentCenteringOffset,
        nextCenteringOffset: newCenteringOffset
      })
    }

    const source: ZoomScaleSource =
      authority === 'gesture-active' || mode === 'gesture'
        ? 'gesture'
        : 'wheel'
    if (onCommitTransform && !skipCommitTransformRef.current) {
      const commitRatio = visualScaleRef.current / nextScale
      if (Number.isFinite(commitRatio) && commitRatio > 0) {
        const origin = commitOriginRef.current
        onCommitTransform(commitRatio, source, origin?.x, origin?.y)
      }
    }
    commitScale(nextScale, source)
    if (enableZoomCallbacks && !skipZoomCallbacksRef.current) {
      onZoomCommit?.()
    }
    onInteractionStateChange?.(false, mode)
    skipZoomCallbacksRef.current = false
    skipCommitTransformRef.current = false
    commitOriginRef.current = null
    setLifecycleState('settled', mode)
    requestAnimationFrame(() => {
      if (!isZoomingRef.current) {
        setLifecycleState('idle', mode)
      }
    })
    armTransformResetFallback()
    setInputAuthority('idle')
  }, [armTransformResetFallback, baseContentWidth, cancelCommitRetryLoop, clearHardCommitTimeout, commitScale, contentRef, enableZoomCallbacks, maxScale, minScale, onCommitScroll, onCommitTransform, onInteractionStateChange, onZoomCommit, resolveScrollContainer, setInputAuthority, setLifecycleState, transformRef])

  const attemptCommit = useCallback((reason: CommitReason) => {
    if (!isZoomingRef.current) {
      commitPendingSinceRef.current = null
      cancelCommitRetryLoop()
      setInputAuthority('idle')
      setLifecycleState('idle', interactionModeRef.current)
      return
    }

    const mode = interactionModeRef.current ?? 'wheel'
    const now = performance.now()
    const commitStartedAt = commitPendingSinceRef.current ?? now
    commitPendingSinceRef.current = commitStartedAt
    const elapsedMs = now - commitStartedAt
    const quietMs = now - lastInputAtRef.current
    const baseQuietMs = mode === 'wheel' ? 80 : 60
    const minQuietMs =
      mode === 'wheel' && wheelGestureTrackpadLikeRef.current
        ? Math.max(baseQuietMs, 90)
        : baseQuietMs

    if (quietMs < minQuietMs) {
      cancelCommitRetryLoop()
      commitRetryRafRef.current = requestAnimationFrame(() => attemptCommit(reason))
      return
    }

    const readinessOk = shouldCommitInteraction
      ? shouldCommitInteraction({ mode, reason, elapsedMs })
      : true
    if (!readinessOk && elapsedMs < commitMaxWaitMs) {
      cancelCommitRetryLoop()
      commitRetryRafRef.current = requestAnimationFrame(() => attemptCommit(reason))
      return
    }

    cancelCommitRetryLoop()
    commitGesture(reason)
    wheelTimeoutRef.current = null
    gestureOriginRef.current = null
    interactionModeRef.current = null
    pendingCommitReasonRef.current = 'debounce'
  }, [cancelCommitRetryLoop, commitGesture, commitMaxWaitMs, setInputAuthority, setLifecycleState, shouldCommitInteraction])

  const scheduleGestureCommit = useCallback((delayMs: number = ZOOM_DEBOUNCE_MS) => {
    if (!isZoomingRef.current) return
    if (wheelTimeoutRef.current) clearTimeout(wheelTimeoutRef.current)
    cancelCommitRetryLoop()
    if (commitPendingSinceRef.current == null) {
      commitPendingSinceRef.current = performance.now()
    }
    commitQueuedAtRef.current = performance.now()
    pendingCommitReasonRef.current = 'debounce'
    setLifecycleState('commit-pending', interactionModeRef.current)
    wheelTimeoutRef.current = setTimeout(() => {
      wheelTimeoutRef.current = null
      attemptCommit(pendingCommitReasonRef.current)
    }, delayMs)
  }, [attemptCommit, cancelCommitRetryLoop, setLifecycleState])

  const armHardCommitTimeout = useCallback(() => {
    if (!isZoomingRef.current) return
    clearHardCommitTimeout()
    const baseHardIdleMs = Math.max(commitMaxWaitMs + 260, 700)
    const hardIdleMs =
      interactionModeRef.current === 'wheel' && wheelGestureTrackpadLikeRef.current
        ? (
            wheelSparseTrackpadRef.current
              ? Math.max(baseHardIdleMs, wheelSparseHardIdleRef.current)
              : baseHardIdleMs
          )
        : baseHardIdleMs
    hardCommitTimeoutRef.current = setTimeout(() => {
      hardCommitTimeoutRef.current = null
      if (!isZoomingRef.current) return
      pendingCommitReasonRef.current = 'debounce'
      // Ensure fallback commit can pass readiness max-wait immediately.
      commitPendingSinceRef.current = performance.now() - commitMaxWaitMs - 1
      setLifecycleState('commit-pending', interactionModeRef.current)
      attemptCommit('debounce')
    }, hardIdleMs)
  }, [attemptCommit, clearHardCommitTimeout, commitMaxWaitMs, setLifecycleState])

  const startZoomInteraction = useCallback((
    mode: ZoomInteractionMode,
    clientX: number,
    clientY: number,
    outer: HTMLElement,
    transformRect: DOMRect,
    opts?: {
      skipZoomCallbacks?: boolean
      skipCommitTransform?: boolean
    }
  ) => {
    clearTransformResetFallback()
    const startedAt = performance.now()
    // Use ref to avoid callback recreation when isZooming state changes
    if (!isZoomingRef.current) {
      visualScaleRef.current = lastScaleRef.current
      const gapSinceEnd =
        lastInteractionEndedAtRef.current > 0
          ? startedAt - lastInteractionEndedAtRef.current
          : Number.POSITIVE_INFINITY
      if (mode === 'wheel' && Number.isFinite(gapSinceEnd) && gapSinceEnd <= 250) {
        interactionRestartCauseRef.current = `recent-end-${lastInteractionEndReasonRef.current}`
      } else {
        interactionRestartCauseRef.current = null
      }
      interactionIdRef.current += 1
      interactionStartedAtRef.current = startedAt
      commitQueuedAtRef.current = null
      commitAppliedAtRef.current = null
      interactionStartScaleRef.current = visualScaleRef.current
      wheelEvidenceCountRef.current = 0
      gestureEvidenceCountRef.current = 0
      wheelPacketCountRef.current = 0
      gesturePacketCountRef.current = 0
      lastWheelInputAtRef.current = 0
      lastGestureInputAtRef.current = 0
      if (mode !== 'wheel') {
        wheelPinchLatchUntilRef.current = 0
      }
      isZoomingRef.current = true
      setIsZooming(true)
      onInteractionStateChange?.(true, mode)
      snapshotActiveRef.current = false
      commitPendingSinceRef.current = null
      pendingCommitReasonRef.current = 'debounce'
    } else if (interactionStartedAtRef.current == null) {
      interactionStartedAtRef.current = startedAt
    }
    interactionModeRef.current = mode
    setLifecycleState('gesture-active', mode)
    setInputAuthority('mixed-pending')

    const currentRatio = visualScaleRef.current / renderedScaleRef.current || 1
    gestureStartScaleRef.current = visualScaleRef.current
    if (mode === 'gesture') {
      gestureLastScaleRef.current = 1
      gestureScaleModeRef.current = null
    } else {
      wheelAccumulatedDeltaRef.current = 0
      wheelInputModeRef.current = 'unknown'
      wheelLastEffectiveDeltaRef.current = 0
      wheelLastGainRef.current = 1
      wheelSparseTrackpadRef.current = false
      wheelSparseCommitDelayRef.current = WHEEL_TRACKPAD_DEBOUNCE_MS
      wheelSparseHardIdleRef.current = WHEEL_FRAGMENTED_HARD_IDLE_MS
    }
    gestureOriginRef.current = {
      x: (clientX - transformRect.left) / currentRatio,
      y: (clientY - transformRect.top) / currentRatio
    }
    updateCommitOrigin(clientX, clientY, outer)

    const skipCallbacks = !!opts?.skipZoomCallbacks
    skipZoomCallbacksRef.current = skipCallbacks
    skipCommitTransformRef.current = !!opts?.skipCommitTransform

    if (enableZoomCallbacks && !skipCallbacks) {
      let snapshotOk = false
      const startOrigin = gestureOriginRef.current
      if (startOrigin) {
        const result = onZoomStart?.(startOrigin.x, startOrigin.y)
        snapshotOk = result !== false
      }
      snapshotActiveRef.current = snapshotOk
    } else {
      snapshotActiveRef.current = false
    }

    updateAnchorFromPointer(clientX, clientY, outer, currentRatio)
    armHardCommitTimeout()
  }, [armHardCommitTimeout, clearTransformResetFallback, enableZoomCallbacks, onInteractionStateChange, onZoomStart, setInputAuthority, setLifecycleState, updateAnchorFromPointer, updateCommitOrigin])

  const promoteGestureAuthority = useCallback((
    pointerX: number,
    pointerY: number,
    outer: HTMLElement,
    transformRect: DOMRect
  ) => {
    const currentRatio = visualScaleRef.current / renderedScaleRef.current || 1
    gestureOriginRef.current = {
      x: (pointerX - transformRect.left) / currentRatio,
      y: (pointerY - transformRect.top) / currentRatio
    }
    gestureStartScaleRef.current = visualScaleRef.current
    gestureLastScaleRef.current = 1
    gestureScaleModeRef.current = null
    wheelAccumulatedDeltaRef.current = 0
    interactionModeRef.current = 'gesture'
    setLifecycleState('gesture-active', 'gesture')
    updateCommitOrigin(pointerX, pointerY, outer)
    updateAnchorFromPointer(pointerX, pointerY, outer, currentRatio)
    setInputAuthority('gesture-active')
  }, [setInputAuthority, setLifecycleState, updateAnchorFromPointer, updateCommitOrigin])

  const handleWheel = useCallback((event: WheelEvent) => {
    const zoomEvent = event as ZoomHandledEvent
    if (zoomEvent.__pdfZoomHandled) return
    zoomEvent.__pdfZoomHandled = true

    const now = performance.now()
    const recentPinchGap = lastPinchInputAtRef.current > 0
      ? now - lastPinchInputAtRef.current
      : Number.POSITIVE_INFINITY
    if (recentPinchGap <= 250) {
      emitInputDebugEvent({
        channel: 'wheel',
        allowed: false,
        reason: 'pinch-priority',
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        metaPhysicalDown: metaKeyPressedRef.current,
        deltaY: event.deltaY,
        authority: inputAuthorityRef.current
      })
      return
    }
    const lastWheelAt = lastWheelInputAtRef.current
    const wheelGapMs = lastWheelAt > 0 ? now - lastWheelAt : 0
    const syntheticMetaPinch = event.metaKey && !event.ctrlKey && !metaKeyPressedRef.current
    const zoomModifierIntent = event.ctrlKey || syntheticMetaPinch
    const latchWindowRemainingMs = Math.max(0, wheelPinchLatchUntilRef.current - now)
    const lastAcceptedSign = wheelLastAcceptedSignRef.current
    const deltaSign = Math.sign(event.deltaY)
    const signCompatible =
      lastAcceptedSign === 0 ||
      deltaSign === 0 ||
      deltaSign === lastAcceptedSign
    const latchedContinuation =
      !zoomModifierIntent &&
      isZoomingRef.current &&
      interactionModeRef.current === 'wheel' &&
      inputAuthorityRef.current !== 'gesture-active' &&
      latchWindowRemainingMs > 0 &&
      wheelGapMs <= WHEEL_CONTINUATION_MAX_GAP_MS &&
      event.deltaMode === 0 &&
      Math.abs(event.deltaY) <= WHEEL_PINCH_LATCH_ABS_DELTA_MAX &&
      (signCompatible || Math.abs(event.deltaY) <= WHEEL_PINCH_LATCH_JITTER_DELTA)
    const shouldHandleZoomWheel = zoomModifierIntent || latchedContinuation
    const gapMsFromPrevAcceptedWheel =
      wheelLastAcceptedAtRef.current > 0 ? now - wheelLastAcceptedAtRef.current : undefined
    if (!shouldHandleZoomWheel) {
      emitInputDebugEvent({
        channel: 'wheel',
        allowed: false,
        reason: 'not-zoom-wheel',
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        metaPhysicalDown: metaKeyPressedRef.current,
        deltaY: event.deltaY,
        authority: inputAuthorityRef.current,
        latchedContinuation: false,
        gapMsFromPrevAcceptedWheel,
        latchWindowRemainingMs
      })
      return
    }

    const transformEl = transformRef?.current
    if (!transformEl) return

    const outer = resolveScrollContainer()
    if (!outer) return

    event.preventDefault()
    event.stopPropagation()

    if (pinchActiveRef.current) {
      emitInputDebugEvent({
        channel: 'wheel',
        allowed: false,
        reason: 'pinch-active',
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        metaPhysicalDown: metaKeyPressedRef.current,
        deltaY: event.deltaY,
        authority: inputAuthorityRef.current,
        latchedContinuation,
        gapMsFromPrevAcceptedWheel,
        latchWindowRemainingMs: Math.max(0, wheelPinchLatchUntilRef.current - now)
      })
      return
    }

    if (isZoomingRef.current && inputAuthorityRef.current === 'gesture-active') {
      emitInputDebugEvent({
        channel: 'wheel',
        allowed: false,
        reason: 'gesture-authoritative',
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        metaPhysicalDown: metaKeyPressedRef.current,
        deltaY: event.deltaY,
        authority: inputAuthorityRef.current,
        latchedContinuation,
        gapMsFromPrevAcceptedWheel,
        latchWindowRemainingMs: Math.max(0, wheelPinchLatchUntilRef.current - now)
      })
      return
    }
    const wheelMode = latchedContinuation
      ? 'trackpad-pinch'
      : resolveWheelInputMode({
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      metaPhysicalDown: metaKeyPressedRef.current,
      deltaMode: event.deltaMode,
      deltaY: event.deltaY,
      wheelGapMs
    })
    if (wheelMode === 'trackpad-pinch' && zoomModifierIntent) {
      wheelPinchLatchUntilRef.current = now + WHEEL_PINCH_LATCH_MS
    }
    lastInputAtRef.current = now
    lastWheelInputAtRef.current = now

    const transformRect = transformEl.getBoundingClientRect()
    const pointerX = event.clientX
    const pointerY = event.clientY
    updateCommitOrigin(pointerX, pointerY, outer)

    wheelInputModeRef.current = wheelMode
    wheelGestureTrackpadLikeRef.current = wheelMode === 'trackpad-pinch'
    const isNewWheelInteraction = !isZoomingRef.current || interactionModeRef.current !== 'wheel'
    if (isNewWheelInteraction) {
      wheelLastEffectiveDeltaRef.current = 0
      wheelLastGainRef.current = 1
      startZoomInteraction('wheel', pointerX, pointerY, outer, transformRect)
    }
    wheelPacketCountRef.current += 1

    if (latchedContinuation) {
      emitInputDebugEvent({
        channel: 'wheel',
        allowed: true,
        reason: 'latched-continuation',
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        metaPhysicalDown: metaKeyPressedRef.current,
        deltaY: event.deltaY,
        deltaMode: event.deltaMode,
        wheelMode,
        authority: inputAuthorityRef.current,
        latchedContinuation: true,
        gapMsFromPrevAcceptedWheel,
        latchWindowRemainingMs: Math.max(0, wheelPinchLatchUntilRef.current - now)
      })
    }

    if (inputAuthorityRef.current === 'mixed-pending') {
      wheelEvidenceCountRef.current += 1
      const startedAt = interactionStartedAtRef.current ?? now
      const elapsed = now - startedAt
      const shouldPromoteWheel =
        wheelMode === 'trackpad-pinch'
          ? wheelEvidenceCountRef.current >= 1
          : (
              wheelEvidenceCountRef.current >= WHEEL_PROMOTION_PACKETS ||
              elapsed >= MIXED_ARBITRATION_WINDOW_MS
            )
      if (
        gestureEvidenceCountRef.current === 0 &&
        shouldPromoteWheel
      ) {
        setInputAuthority('wheel-active')
        emitInputDebugEvent({
          channel: 'wheel',
          allowed: true,
          reason: 'promote-wheel',
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          metaPhysicalDown: metaKeyPressedRef.current,
          deltaY: event.deltaY,
          wheelMode: wheelMode,
          authority: 'wheel-active',
          latchedContinuation,
          gapMsFromPrevAcceptedWheel,
          latchWindowRemainingMs: Math.max(0, wheelPinchLatchUntilRef.current - now)
        })
      }
    }

    const lockedOrigin = gestureOriginRef.current
    if (!lockedOrigin) return
    const originX = lockedOrigin.x
    const originY = lockedOrigin.y

    let delta = event.deltaY
    if (event.deltaMode === 1) delta *= 40
    if (event.deltaMode === 2) delta *= 800
    if (
      event.deltaMode === 0 &&
      lastWheelAt > 0 &&
      wheelGapMs > WHEEL_SPARSE_GAP_MS &&
      Math.abs(delta) < WHEEL_SPARSE_MIN_DELTA
    ) {
      delta = Math.sign(delta || 1) * WHEEL_SPARSE_MIN_DELTA
    }
    const wheelInputMode = wheelMode
    let effectiveDelta = delta
    let gain = 1
    let onsetBoost = 1
    if (wheelInputMode === 'trackpad-pinch') {
      if (Math.abs(effectiveDelta) < WHEEL_NOISE_FLOOR) {
        effectiveDelta = 0
      }
      const prevEffectiveDelta = wheelLastEffectiveDeltaRef.current
      if (
        effectiveDelta !== 0 &&
        prevEffectiveDelta !== 0 &&
        Math.sign(effectiveDelta) !== Math.sign(prevEffectiveDelta) &&
        Math.abs(effectiveDelta) < WHEEL_REVERSAL_DEADBAND &&
        wheelGapMs <= WHEEL_REVERSAL_GAP_MS
      ) {
        effectiveDelta = 0
      }
      if (effectiveDelta !== 0) {
        const absDelta = Math.abs(effectiveDelta)
        const cadenceBoost =
          wheelGapMs <= 10 ? 1.7 : wheelGapMs <= 16 ? 1.5 : wheelGapMs <= 24 ? 1.3 : wheelGapMs <= 40 ? 1.15 : 1
        const magnitudeBoost =
          absDelta >= 10 ? 1.35 : absDelta >= 6 ? 1.22 : absDelta >= 3 ? 1.12 : 1.05
        gain = Math.min(WHEEL_MAX_BOOST, cadenceBoost * magnitudeBoost)
        effectiveDelta *= gain
        if (wheelPacketCountRef.current <= 1) {
          onsetBoost = WHEEL_TRACKPAD_ONSET_BOOST
          effectiveDelta *= onsetBoost
        }
        if (Math.abs(effectiveDelta) < WHEEL_MIN_EFFECTIVE_DELTA) {
          effectiveDelta = Math.sign(effectiveDelta) * WHEEL_MIN_EFFECTIVE_DELTA
        }
      }
    }
    wheelLastEffectiveDeltaRef.current = effectiveDelta
    wheelLastGainRef.current = gain
    const boundedDelta = Math.min(Math.max(effectiveDelta, -160), 160)
    wheelAccumulatedDeltaRef.current += boundedDelta

    const accumulated = wheelAccumulatedDeltaRef.current
    const absAccumulated = Math.abs(accumulated)
    const effectiveAccumulated =
      absAccumulated <= WHEEL_DEADZONE
        ? 0
        : accumulated - Math.sign(accumulated) * WHEEL_DEADZONE

    const wheelSensitivity =
      wheelInputMode === 'trackpad-pinch' ? WHEEL_TRACKPAD_PINCH_SENSITIVITY : WHEEL_PIXEL_SENSITIVITY
    const prevVisual = visualScaleRef.current
    let nextVisual = prevVisual
    const targetFromStart =
      gestureStartScaleRef.current * Math.exp(-effectiveAccumulated * wheelSensitivity)
    const clampedTarget = Math.min(Math.max(targetFromStart, minScale), maxScale)
    const easing = wheelInputMode === 'trackpad-pinch' ? WHEEL_EASING : 1.0
    const easedNext = prevVisual + (clampedTarget - prevVisual) * easing
    nextVisual = Math.min(Math.max(easedNext, minScale), maxScale)
    if (wheelInputMode === 'trackpad-pinch') {
      const maxStep = Math.max(0.001, prevVisual * TRACKPAD_MAX_RATIO_STEP)
      const drift = nextVisual - prevVisual
      if (Math.abs(drift) > maxStep) {
        nextVisual = prevVisual + Math.sign(drift) * maxStep
      }
    }
    if (latchedContinuation) {
      const maxPostReleaseStep = Math.max(0.0015, prevVisual * 0.0025)
      const drift = nextVisual - prevVisual
      if (Math.abs(drift) > maxPostReleaseStep) {
        nextVisual = prevVisual + Math.sign(drift) * maxPostReleaseStep
      }
    }
    visualScaleRef.current = nextVisual

    emitWheelDebugEvent({
      ts: now,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      deltaY: event.deltaY,
      deltaMode: event.deltaMode,
      wheelGapMs,
      wheelInputMode,
      gain,
      effectiveDelta,
      wheelSensitivity,
      boundedDelta,
      accumulated: wheelAccumulatedDeltaRef.current,
      nextVisual
    })
    wheelLastAcceptedAtRef.current = now
    const acceptedSign = Math.sign(event.deltaY)
    if (acceptedSign !== 0) {
      wheelLastAcceptedSignRef.current = acceptedSign
    }
    emitInputDebugEvent({
      channel: 'wheel',
      allowed: true,
      reason: 'apply',
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      metaPhysicalDown: metaKeyPressedRef.current,
      deltaY: event.deltaY,
      deltaMode: event.deltaMode,
      wheelMode: wheelInputMode,
      gain,
      onsetBoost,
      effectiveDelta,
      authority: inputAuthorityRef.current,
      latchedContinuation,
      gapMsFromPrevAcceptedWheel,
      latchWindowRemainingMs: Math.max(0, wheelPinchLatchUntilRef.current - now)
    })

    updateTransform(nextVisual / renderedScaleRef.current, originX, originY)
    if (transformEl) {
      const outerRect = outer.getBoundingClientRect()
      const fallbackX = transformRect.left + transformRect.width / 2
      const fallbackY = transformRect.top + transformRect.height / 2
      const rawX = Number.isFinite(pointerX) ? pointerX : fallbackX
      const rawY = Number.isFinite(pointerY) ? pointerY : fallbackY
      const clampedX = Math.min(Math.max(rawX, outerRect.left), outerRect.right)
      const clampedY = Math.min(Math.max(rawY, outerRect.top), outerRect.bottom)
      transformEl.style.setProperty('--zoom-ox-screen', `${clampedX}px`)
      transformEl.style.setProperty('--zoom-oy-screen', `${clampedY}px`)
    }
    // Avoid forced layout reads during gesture to reduce long frames.
    const likelyTrackpad = wheelGestureTrackpadLikeRef.current
    const debounceMs = likelyTrackpad
      ? Math.max(ZOOM_DEBOUNCE_MS, WHEEL_TRACKPAD_DEBOUNCE_MS)
      : (event.deltaMode === 0 ? Math.max(ZOOM_DEBOUNCE_MS, 220) : ZOOM_DEBOUNCE_MS)
    scheduleGestureCommit(debounceMs)
    armHardCommitTimeout()
  }, [armHardCommitTimeout, emitInputDebugEvent, maxScale, minScale, resolveScrollContainer, scheduleGestureCommit, setInputAuthority, startZoomInteraction, transformRef, updateTransform, updateCommitOrigin])

  const handleGestureStart = useCallback((event: Event) => {
    const zoomEvent = event as ZoomHandledEvent
    if (zoomEvent.__pdfZoomHandled) return
    zoomEvent.__pdfZoomHandled = true

    const gestureEvent = event as GestureLikeEvent
    const transformEl = transformRef?.current
    if (!transformEl) return

    const outer = resolveScrollContainer()
    if (!outer) return

    event.preventDefault()
    event.stopPropagation()
    lastPinchInputAtRef.current = performance.now()

    const hintedScaleMode = gestureEvent.__pdfZoomScaleMode
    if (hintedScaleMode) {
      gestureScaleModeRef.current = hintedScaleMode
    }
    if (inputAuthorityRef.current === 'wheel-active') {
      emitInputDebugEvent({
        channel: 'gesturestart',
        allowed: true,
        reason: 'wheel-handoff-armed',
        scale: gestureEvent.scale,
        authority: inputAuthorityRef.current
      })
    }

    const transformRect = transformEl.getBoundingClientRect()
    const pointerX = Number.isFinite(gestureEvent.clientX)
      ? (gestureEvent.clientX as number)
      : transformRect.left + transformRect.width / 2
    const pointerY = Number.isFinite(gestureEvent.clientY)
      ? (gestureEvent.clientY as number)
      : transformRect.top + transformRect.height / 2
    updateCommitOrigin(pointerX, pointerY, outer)

    const currentRatio = visualScaleRef.current / renderedScaleRef.current || 1
    updateAnchorFromPointer(pointerX, pointerY, outer, currentRatio)

    if (!isZoomingRef.current) {
      startZoomInteraction('gesture', pointerX, pointerY, outer, transformRect)
      armHardCommitTimeout()
      return
    }

    gestureOriginRef.current = {
      x: (pointerX - transformRect.left) / currentRatio,
      y: (pointerY - transformRect.top) / currentRatio
    }
    if (!hintedScaleMode) {
      gestureScaleModeRef.current = null
    }
    gestureLastScaleRef.current = 1
    armHardCommitTimeout()
    emitInputDebugEvent({
      channel: 'gesturestart',
      allowed: true,
      reason: 'start',
      scale: gestureEvent.scale,
      authority: inputAuthorityRef.current
    })
  }, [armHardCommitTimeout, emitInputDebugEvent, resolveScrollContainer, startZoomInteraction, transformRef, updateAnchorFromPointer, updateCommitOrigin])

  const handleGestureChange = useCallback((event: Event) => {
    const zoomEvent = event as ZoomHandledEvent
    if (zoomEvent.__pdfZoomHandled) return
    zoomEvent.__pdfZoomHandled = true

    const gestureEvent = event as GestureLikeEvent
    const rawScale = Number(gestureEvent.scale)
    if (!Number.isFinite(rawScale) || rawScale <= 0) return

    const transformEl = transformRef?.current
    if (!transformEl) return

    const outer = resolveScrollContainer()
    if (!outer) return

    event.preventDefault()
    event.stopPropagation()
    const now = performance.now()
    lastPinchInputAtRef.current = now

    const transformRect = transformEl.getBoundingClientRect()
    const pointerX = Number.isFinite(gestureEvent.clientX)
      ? (gestureEvent.clientX as number)
      : transformRect.left + transformRect.width / 2
    const pointerY = Number.isFinite(gestureEvent.clientY)
      ? (gestureEvent.clientY as number)
      : transformRect.top + transformRect.height / 2

    const hintedScaleMode = gestureEvent.__pdfZoomScaleMode

    if (!isZoomingRef.current) {
      startZoomInteraction('gesture', pointerX, pointerY, outer, transformRect)
    }
    const prevRawScale = gestureLastScaleRef.current
    const gestureMovement = Math.max(
      Math.abs(rawScale - prevRawScale),
      Math.abs(rawScale - 1)
    )
    if (gestureMovement >= GESTURE_CONFIDENCE_DELTA) {
      gestureEvidenceCountRef.current += 1
    }

    if (inputAuthorityRef.current === 'wheel-active') {
      const startedAt = interactionStartedAtRef.current ?? now
      const elapsedSinceStart = now - startedAt
      const canTakeOverFromWheel =
        elapsedSinceStart <= GESTURE_PROMOTION_WINDOW_MS &&
        gestureMovement >= GESTURE_CONFIDENCE_DELTA &&
        gestureEvidenceCountRef.current >= 1 &&
        (wheelInputModeRef.current === 'unknown' || wheelInputModeRef.current === 'trackpad-pinch')
      if (!canTakeOverFromWheel) {
        emitInputDebugEvent({
          channel: 'gesturechange',
          allowed: false,
          reason: 'wheel-authoritative',
          scale: rawScale,
          authority: inputAuthorityRef.current
        })
        return
      }
      promoteGestureAuthority(pointerX, pointerY, outer, transformRect)
      wheelSparseTrackpadRef.current = false
      wheelSparseCommitDelayRef.current = WHEEL_TRACKPAD_DEBOUNCE_MS
      wheelSparseHardIdleRef.current = WHEEL_FRAGMENTED_HARD_IDLE_MS
      emitInputDebugEvent({
        channel: 'gesturechange',
        allowed: true,
        reason: 'takeover-gesture',
        scale: rawScale,
        authority: 'gesture-active'
      })
    }

    lastInputAtRef.current = now
    lastGestureInputAtRef.current = now
    pinchActiveRef.current = true
    gesturePacketCountRef.current += 1

    if (inputAuthorityRef.current === 'mixed-pending') {
      const startedAt = interactionStartedAtRef.current ?? now
      const elapsed = now - startedAt
      const confidentGesture = gestureEvidenceCountRef.current > 0 && gestureMovement >= GESTURE_CONFIDENCE_DELTA
      if (!confidentGesture && elapsed > GESTURE_PROMOTION_WINDOW_MS) {
        setInputAuthority('wheel-active')
        emitInputDebugEvent({
          channel: 'gesturechange',
          allowed: false,
          reason: 'promote-wheel-timeout',
          scale: rawScale,
          authority: 'wheel-active'
        })
        return
      }
      if (confidentGesture) {
        promoteGestureAuthority(pointerX, pointerY, outer, transformRect)
      }
    }

    if (inputAuthorityRef.current !== 'gesture-active' || !gestureOriginRef.current) {
      return
    }

    const lockedOrigin = gestureOriginRef.current
    const originX = lockedOrigin.x
    const originY = lockedOrigin.y

    const prevVisual = visualScaleRef.current

    let scaleMode = gestureScaleModeRef.current
    if (hintedScaleMode) {
      scaleMode = hintedScaleMode
      gestureScaleModeRef.current = hintedScaleMode
    }
    if (!scaleMode) {
      const deltaFromPrev = Math.abs(rawScale - prevRawScale)
      const deltaFromOne = Math.abs(rawScale - 1)
      const firstPacket = Math.abs(prevRawScale - 1) <= GESTURE_MODE_DELTA_THRESHOLD
      if (deltaFromPrev <= GESTURE_MODE_DELTA_THRESHOLD && deltaFromOne > GESTURE_MODE_DELTA_THRESHOLD) {
        scaleMode = 'incremental'
      } else if (!firstPacket && deltaFromPrev > GESTURE_MODE_DELTA_THRESHOLD) {
        scaleMode = 'absolute'
      }
      if (scaleMode) gestureScaleModeRef.current = scaleMode
    }
    if (
      scaleMode === 'absolute' &&
      Math.abs(rawScale - prevRawScale) <= GESTURE_MODE_DELTA_THRESHOLD &&
      Math.abs(rawScale - 1) >= GESTURE_MODE_DELTA_THRESHOLD &&
      Math.abs(rawScale - 1) <= GESTURE_NEAR_ONE_LIMIT
    ) {
      scaleMode = 'incremental'
      gestureScaleModeRef.current = 'incremental'
    }

    const ratioFactor = prevRawScale > 0 ? rawScale / prevRawScale : rawScale
    const fallbackFactor =
      Math.abs(ratioFactor - 1) < 0.001 && Math.abs(rawScale - 1) > 0.001 ? rawScale : ratioFactor

    let targetVisual = prevVisual
    if (scaleMode === 'absolute') {
      targetVisual = gestureStartScaleRef.current * Math.pow(rawScale, GESTURE_SCALE_DAMPING)
    } else if (scaleMode === 'incremental') {
      targetVisual = prevVisual * Math.pow(rawScale, GESTURE_SCALE_DAMPING)
    } else {
      targetVisual = prevVisual * Math.pow(fallbackFactor, GESTURE_SCALE_DAMPING)
    }

    if (!Number.isFinite(targetVisual) || targetVisual <= 0) return

    const clampedTarget = Math.min(Math.max(targetVisual, minScale), maxScale)
    let nextVisual = prevVisual + (clampedTarget - prevVisual) * GESTURE_EASING
    const maxStep = Math.max(0.001, prevVisual * GESTURE_MAX_RATIO_STEP)
    const drift = nextVisual - prevVisual
    if (Math.abs(drift) > maxStep) {
      nextVisual = prevVisual + Math.sign(drift) * maxStep
    }
    visualScaleRef.current = nextVisual
    gestureLastScaleRef.current = rawScale

    updateTransform(nextVisual / renderedScaleRef.current, originX, originY)
    if (transformEl) {
      const outerRect = outer.getBoundingClientRect()
      const fallbackX = transformRect.left + transformRect.width / 2
      const fallbackY = transformRect.top + transformRect.height / 2
      const rawX = Number.isFinite(pointerX) ? pointerX : fallbackX
      const rawY = Number.isFinite(pointerY) ? pointerY : fallbackY
      const clampedX = Math.min(Math.max(rawX, outerRect.left), outerRect.right)
      const clampedY = Math.min(Math.max(rawY, outerRect.top), outerRect.bottom)
      transformEl.style.setProperty('--zoom-ox-screen', `${clampedX}px`)
      transformEl.style.setProperty('--zoom-oy-screen', `${clampedY}px`)
    }
    // Avoid forced layout reads during gesture to reduce long frames.
    emitInputDebugEvent({
      channel: 'gesturechange',
      allowed: true,
      reason: scaleMode ?? 'fallback',
      scale: rawScale,
      authority: inputAuthorityRef.current
    })
    scheduleGestureCommit(Math.max(ZOOM_DEBOUNCE_MS, 140))
    armHardCommitTimeout()
  }, [GESTURE_MODE_DELTA_THRESHOLD, GESTURE_NEAR_ONE_LIMIT, armHardCommitTimeout, emitInputDebugEvent, maxScale, minScale, promoteGestureAuthority, resolveScrollContainer, scheduleGestureCommit, setInputAuthority, startZoomInteraction, transformRef, updateTransform])

  const handleGestureEnd = useCallback((event: Event) => {
    const zoomEvent = event as ZoomHandledEvent
    if (zoomEvent.__pdfZoomHandled) return
    zoomEvent.__pdfZoomHandled = true

    event.preventDefault()
    event.stopPropagation()

    pinchActiveRef.current = false
    const hintedScaleMode = (event as GestureLikeEvent).__pdfZoomScaleMode
    if (hintedScaleMode) {
      gestureScaleModeRef.current = hintedScaleMode
    }

    if (inputAuthorityRef.current === 'wheel-active') {
      emitInputDebugEvent({
        channel: 'gestureend',
        allowed: false,
        reason: 'wheel-authoritative',
        authority: inputAuthorityRef.current
      })
      return
    }

    if (wheelTimeoutRef.current) {
      clearTimeout(wheelTimeoutRef.current)
      wheelTimeoutRef.current = null
    }
    clearHardCommitTimeout()
    cancelCommitRetryLoop()

    wheelGestureTrackpadLikeRef.current = false
    if (!isZoomingRef.current) {
      gestureOriginRef.current = null
      interactionModeRef.current = null
      setInputAuthority('idle')
      setLifecycleState('idle', interactionModeRef.current)
      return
    }

    if (inputAuthorityRef.current === 'mixed-pending' && gestureEvidenceCountRef.current > 0) {
      setInputAuthority('gesture-active')
    }

    pendingCommitReasonRef.current = 'gestureend'
    if (commitPendingSinceRef.current == null) {
      commitPendingSinceRef.current = performance.now()
    }
    setLifecycleState('commit-pending', interactionModeRef.current)
    attemptCommit('gestureend')
    gestureOriginRef.current = null
  }, [attemptCommit, cancelCommitRetryLoop, clearHardCommitTimeout, setInputAuthority, setLifecycleState])

  // Use ref for handleWheel to avoid stale closures in the callback ref
  const handleWheelRef = useRef(handleWheel)
  useEffect(() => {
    handleWheelRef.current = handleWheel
  }, [handleWheel])

  const handleGestureStartRef = useRef(handleGestureStart)
  useEffect(() => {
    handleGestureStartRef.current = handleGestureStart
  }, [handleGestureStart])

  const handleGestureChangeRef = useRef(handleGestureChange)
  useEffect(() => {
    handleGestureChangeRef.current = handleGestureChange
  }, [handleGestureChange])

  const handleGestureEndRef = useRef(handleGestureEnd)
  useEffect(() => {
    handleGestureEndRef.current = handleGestureEnd
  }, [handleGestureEnd])

  const onInteractionStateChangeRef = useRef(onInteractionStateChange)
  useEffect(() => {
    onInteractionStateChangeRef.current = onInteractionStateChange
  }, [onInteractionStateChange])

  const setLifecycleStateRef = useRef(setLifecycleState)
  useEffect(() => {
    setLifecycleStateRef.current = setLifecycleState
  }, [setLifecycleState])

  // Global capture listeners prevent browser/page zoom from stealing pinch events
  // before they reach the scroll container, while still scoping to the viewer.
  useEffect(() => {
    if (typeof window === 'undefined') return

    const isInsideViewer = (event: Event) => {
      const outer = resolveScrollContainer()
      if (!outer) return false
      const target = event.target
      if (!(target instanceof Node)) return true
      if (target === document) return true
      return outer.contains(target)
    }

    const onWheelCapture = (event: WheelEvent) => {
      const syntheticMetaPinch = event.metaKey && !event.ctrlKey && !metaKeyPressedRef.current
      if (!event.ctrlKey && !syntheticMetaPinch) return
      if (!isInsideViewer(event)) return
      handleWheelRef.current(event)
    }

    const onGestureStartCapture = (event: Event) => {
      if (!isInsideViewer(event)) return
      handleGestureStartRef.current(event)
    }

    const onGestureChangeCapture = (event: Event) => {
      if (!isInsideViewer(event)) return
      handleGestureChangeRef.current(event)
    }

    const onGestureEndCapture = (event: Event) => {
      if (!isInsideViewer(event)) return
      handleGestureEndRef.current(event)
    }

    const onPinchCapture = (event: Event) => {
      if (!isInsideViewer(event)) return
      const detail = (event as CustomEvent<PinchDetail>).detail
      if (!detail) return
      const scale = typeof detail.scale === 'number' ? detail.scale : 1
      const clientX = typeof detail.x === 'number' ? detail.x : undefined
      const clientY = typeof detail.y === 'number' ? detail.y : undefined
      const synthetic = {
        scale,
        clientX,
        clientY,
        preventDefault: () => {},
        stopPropagation: () => {}
      } as Event & GestureLikeEvent & ZoomHandledEvent
      if (detail.type === 'begin') {
        handleGestureStartRef.current(synthetic)
      } else if (detail.type === 'end') {
        handleGestureEndRef.current(synthetic)
      } else {
        handleGestureChangeRef.current(synthetic)
      }
    }

    const onDebugWheelCapture = (event: Event) => {
      const detail = (event as CustomEvent<WheelDetail>).detail
      if (!detail) return
      const synthetic = {
        deltaY: typeof detail.deltaY === 'number' ? detail.deltaY : 0,
        deltaMode: typeof detail.deltaMode === 'number' ? detail.deltaMode : 0,
        ctrlKey: detail.ctrlKey !== false,
        metaKey: !!detail.metaKey,
        clientX: typeof detail.x === 'number' ? detail.x : undefined,
        clientY: typeof detail.y === 'number' ? detail.y : undefined,
        preventDefault: () => {},
        stopPropagation: () => {}
      } as WheelEvent & ZoomHandledEvent
      handleWheelRef.current(synthetic)
    }

    window.addEventListener('wheel', onWheelCapture, { passive: false, capture: true })
    window.addEventListener('gesturestart', onGestureStartCapture, { passive: false, capture: true })
    window.addEventListener('gesturechange', onGestureChangeCapture, { passive: false, capture: true })
    window.addEventListener('gestureend', onGestureEndCapture, { passive: false, capture: true })
    window.addEventListener('pdfviewer:pinch', onPinchCapture, { passive: true, capture: true })
    window.addEventListener('pdfviewer:wheel', onDebugWheelCapture as EventListener, { passive: true, capture: true })

    return () => {
      window.removeEventListener('wheel', onWheelCapture, true)
      window.removeEventListener('gesturestart', onGestureStartCapture, true)
      window.removeEventListener('gesturechange', onGestureChangeCapture, true)
      window.removeEventListener('gestureend', onGestureEndCapture, true)
      window.removeEventListener('pdfviewer:pinch', onPinchCapture, true)
      window.removeEventListener('pdfviewer:wheel', onDebugWheelCapture as EventListener, true)
    }
  }, [resolveScrollContainer])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Meta') metaKeyPressedRef.current = true
    }
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === 'Meta') metaKeyPressedRef.current = false
    }
    const onBlur = () => {
      metaKeyPressedRef.current = false
    }
    window.addEventListener('keydown', onKeyDown, { capture: true })
    window.addEventListener('keyup', onKeyUp, { capture: true })
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('keyup', onKeyUp, true)
      window.removeEventListener('blur', onBlur)
    }
  }, [])

  // Callback ref for attaching non-passive wheel listener
  // This fires exactly when the DOM node mounts, avoiding RAF polling brittleness
  const wheelListenerRef = useCallback((node: HTMLElement | null) => {
    // Cleanup previous listener if any
    const attached = attachedTargetRef.current as ZoomListenerTarget | null
    if (attached) {
      if (attached.__wheelHandler) {
        attached.removeEventListener('wheel', attached.__wheelHandler)
        delete attached.__wheelHandler
      }
      if (attached.__gestureStartHandler) {
        attached.removeEventListener('gesturestart', attached.__gestureStartHandler)
        delete attached.__gestureStartHandler
      }
      if (attached.__gestureChangeHandler) {
        attached.removeEventListener('gesturechange', attached.__gestureChangeHandler)
        delete attached.__gestureChangeHandler
      }
      if (attached.__gestureEndHandler) {
        attached.removeEventListener('gestureend', attached.__gestureEndHandler)
        delete attached.__gestureEndHandler
      }
      attachedTargetRef.current = null
    }

    if (node) {
      const zoomTarget = node as ZoomListenerTarget
      // Create a stable wrapper that always calls the current handler
      const wheelHandler = (event: Event) => {
        handleWheelRef.current(event as WheelEvent)
      }
      const gestureStartHandler = (event: Event) => {
        handleGestureStartRef.current(event)
      }
      const gestureChangeHandler = (event: Event) => {
        handleGestureChangeRef.current(event)
      }
      const gestureEndHandler = (event: Event) => {
        handleGestureEndRef.current(event)
      }
      // Store handlers on element for cleanup
      zoomTarget.__wheelHandler = wheelHandler
      zoomTarget.__gestureStartHandler = gestureStartHandler
      zoomTarget.__gestureChangeHandler = gestureChangeHandler
      zoomTarget.__gestureEndHandler = gestureEndHandler

      // Attach non-passive listener immediately when node mounts
      node.addEventListener('wheel', wheelHandler, { passive: false })
      node.addEventListener('gesturestart', gestureStartHandler, { passive: false })
      node.addEventListener('gesturechange', gestureChangeHandler, { passive: false })
      node.addEventListener('gestureend', gestureEndHandler, { passive: false })
      attachedTargetRef.current = node
    }
  }, [])  // Empty deps - handleWheelRef is a ref, not a dependency

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      const target = attachedTargetRef.current as ZoomListenerTarget | null
      if (wheelTimeoutRef.current) {
        clearTimeout(wheelTimeoutRef.current)
        wheelTimeoutRef.current = null
      }
      clearHardCommitTimeout()
      clearTransformResetFallback()
      cancelCommitRetryLoop()
      commitPendingSinceRef.current = null
      commitQueuedAtRef.current = null
      commitAppliedAtRef.current = null
      interactionModeRef.current = null
      wheelGestureTrackpadLikeRef.current = false
      interactionStartedAtRef.current = null
      lastWheelInputAtRef.current = 0
      lastGestureInputAtRef.current = 0
      pinchActiveRef.current = false
      wheelEvidenceCountRef.current = 0
      gestureEvidenceCountRef.current = 0
      wheelPacketCountRef.current = 0
      gesturePacketCountRef.current = 0
      wheelSparseTrackpadRef.current = false
      wheelSparseCommitDelayRef.current = WHEEL_TRACKPAD_DEBOUNCE_MS
      wheelSparseHardIdleRef.current = WHEEL_FRAGMENTED_HARD_IDLE_MS
      lastPinchInputAtRef.current = 0
      wheelPinchLatchUntilRef.current = 0
      wheelLastAcceptedAtRef.current = 0
      wheelLastAcceptedSignRef.current = 0
      lastInteractionEndedAtRef.current = 0
      lastInteractionEndReasonRef.current = 'none'
      interactionRestartCauseRef.current = null
      wheelInputModeRef.current = 'unknown'
      wheelLastEffectiveDeltaRef.current = 0
      wheelLastGainRef.current = 1
      setInputAuthority('idle')
      if (isZoomingRef.current) {
        setIsZooming(false)
        onInteractionStateChangeRef.current?.(false, 'wheel')
      }
      const transformEl = transformRef?.current
      if (transformEl) {
        transformEl.style.setProperty('--zoom-scale', '1')
        transformEl.style.setProperty('--zoom-ox', '0px')
        transformEl.style.setProperty('--zoom-oy', '0px')
        transformEl.style.setProperty('--zoom-tx', '0px')
        transformEl.style.setProperty('--zoom-ty', '0px')
      }
      setLifecycleStateRef.current('idle', null)
      if (target) {
        if (target.__wheelHandler) {
          target.removeEventListener('wheel', target.__wheelHandler)
          delete target.__wheelHandler
        }
        if (target.__gestureStartHandler) {
          target.removeEventListener('gesturestart', target.__gestureStartHandler)
          delete target.__gestureStartHandler
        }
        if (target.__gestureChangeHandler) {
          target.removeEventListener('gesturechange', target.__gestureChangeHandler)
          delete target.__gestureChangeHandler
        }
        if (target.__gestureEndHandler) {
          target.removeEventListener('gestureend', target.__gestureEndHandler)
          delete target.__gestureEndHandler
        }
        attachedTargetRef.current = null
      }
    }
  }, [cancelCommitRetryLoop, clearHardCommitTimeout, clearTransformResetFallback, setInputAuthority, transformRef])

  // No-op placeholders to match existing API where gesture path may freeze/thaw UI
  const freezeZoom = useCallback((_scale?: number) => {}, [])
  const thawZoom = useCallback(() => {}, [])

  return { pdfScale, cssScale, isZooming, zoomIn, zoomOut, resetZoom, setScale, freezeZoom, thawZoom, wheelListenerRef }
}
