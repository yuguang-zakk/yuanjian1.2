export interface PendingZoomScroll {
  left: number
  top: number
  lockAnchor: boolean
  anchorLockMs: number
  expectedNarrowCommit?: boolean
  targetLeftForReveal?: number
  currentCenteringOffset?: number
  nextCenteringOffset?: number
}

export type ZoomHandoffPhase =
  | 'idle'
  | 'gesture-active'
  | 'gesture-cleanup'
  | 'snapshot-release'
  | 'post-commit-pan'

export interface ZoomHandoffState {
  phase: ZoomHandoffPhase
  pendingScroll: PendingZoomScroll | null
  anchorLeft: number | null
  anchorLockUntilMs: number
  lastCommitPreserveNarrow: boolean | null
  lastCommitExpectedNarrow: boolean | null
  lastCommitEstimatedContentWidth: number
  lastCommitViewportWidth: number
  lastCommitTargetLeftForReveal: number | null
  lastCommitCurrentCenteringOffset: number
  lastCommitNextCenteringOffset: number
  revealEdgeTs: number
  firstExposedDriftPx: number | null
  lastStableDriftTs: number
  widthLockPx: number | null
  staleLayerActive: boolean
  deferredTransformReset: boolean
  cleanupStartedAtMs: number
  snapshotReleaseStartedAtMs: number
}

export const ZOOM_HANDOFF = {
  anchorLockWideMs: 220,
  postCommitGuardLaggingMs: 300,
  postCommitGuardReadyMs: 120,
  postCommitGuardScrollRefreshMs: 220,
  cleanupDelayWithStaleMs: 56,
  cleanupDelayDefaultMs: 96,
  cleanupMaxWaitMs: 420,
  cleanupHardMaxWaitMs: 900,
  forceRevealDelayWithStaleMs: 760,
  forceRevealDelayDefaultMs: 860,
  widthUnlockLaggingMs: 200,
  widthUnlockReadyMs: 140,
  revealGateStableFrames: 3,
  revealGateMaxExtraWaitMs: 260,
  revealGateGeometryThresholdPx: 2,
  revealGateRightDriftThresholdPx: 2,
  acceptanceGeometryThresholdPx: 6,
  acceptanceRightDriftThresholdPx: 16,
  revealEdgePreWindowMs: 80,
  revealEdgePostWindowMs: 500,
  revealEdgeSettleFrames: 3,
  revealEdgeTransformScaleThreshold: 0.01,
  revealEdgeTransformTranslateThresholdPx: 0.75,
  snapbackDriftDeltaThresholdPx: 4,
  snapbackFirstExposedDriftThresholdPx: 8,
  snapbackCorrectionAmplitudeThresholdPx: 6,
  snapbackCorrectionSettleMs: 180,
  snapbackTransformSettleMs: 140,
  snapshotReleaseCrispWaitMs: 60,
  snapshotReleaseMaxWaitMs: 220,
} as const

export function createInitialZoomHandoffState(): ZoomHandoffState {
  return {
    phase: 'idle',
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
    snapshotReleaseStartedAtMs: 0
  }
}

export function patchZoomHandoffState(
  current: ZoomHandoffState,
  patch: Partial<ZoomHandoffState>
): ZoomHandoffState {
  return {
    ...current,
    ...patch
  }
}
