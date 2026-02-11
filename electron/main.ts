import { app, shell, BrowserWindow, ipcMain, type IpcMainEvent } from 'electron'
import { join } from 'path'
import {
  registerFilesystemHandlers,
  registerPdfStorageHandlers,
  registerNotebookHandlers,
  registerDrawingHandlers,
  registerOnlyOfficeHandlers,
  registerPresentationHandlers
} from './handlers'
import { createDebugState, attachWindowDebug, attachMainDebug, startDebugServer } from './debug'

const debugEnabled =
  process.env.PDFVIEWER_DEBUG === '1' || typeof process.env.PDFVIEWER_DEBUG_PORT !== 'undefined'
let sharedDebugState: ReturnType<typeof createDebugState> | null = null
let debugServerStarted = false
let debugListenersRegistered = false

const onDebugRendererError = (_event: IpcMainEvent, payload: unknown) => {
  if (!sharedDebugState) return
  const message = typeof payload === 'object' && payload ? payload : { message: String(payload) }
  sharedDebugState.renderer.events.push({
    type: 'renderer-error',
    message: JSON.stringify(message),
    timestamp: Date.now()
  })
  if (sharedDebugState.renderer.events.length > 200) {
    sharedDebugState.renderer.events.splice(0, sharedDebugState.renderer.events.length - 200)
  }
}

const onDebugZoomMetrics = (_event: IpcMainEvent, payload: unknown) => {
  if (!sharedDebugState) return
  const data = (payload && typeof payload === 'object'
    ? payload
    : {}) as {
    timestamp?: unknown
    pdfScale?: unknown
    visualScale?: unknown
    isZooming?: unknown
    source?: unknown
    interactionId?: unknown
    inputChannel?: unknown
    inputAllowed?: unknown
    inputReason?: unknown
    inputAuthority?: unknown
    inputWheelMode?: unknown
    inputInteractionId?: unknown
    inputElapsedMs?: unknown
    inputWheelPacketCount?: unknown
    inputGesturePacketCount?: unknown
    inputAbsTsMs?: unknown
    inputGapMsFromPrevAcceptedWheel?: unknown
    inputLatchedContinuation?: unknown
    inputLatchWindowRemainingMs?: unknown
    inputInteractionRestartCause?: unknown
    inputCommitQueuedAt?: unknown
    inputCommitAppliedAt?: unknown
    releaseStartedAt?: unknown
    releaseCompletedAt?: unknown
    snapshotActive?: unknown
    staleLayerActive?: unknown
    gestureZoomingAttr?: unknown
    visualTransformAttr?: unknown
  }
  const source =
    data.source === 'programmatic' || data.source === 'wheel' || data.source === 'gesture'
      ? data.source
      : 'unknown'
  const entry = {
    timestamp: Number.isFinite(Number(data.timestamp)) ? Number(data.timestamp) : Date.now(),
    pdfScale: Number.isFinite(Number(data.pdfScale)) ? Number(data.pdfScale) : 1,
    visualScale: Number.isFinite(Number(data.visualScale)) ? Number(data.visualScale) : 1,
    isZooming: data.isZooming === true,
    source,
    interactionId: Number.isFinite(Number(data.interactionId)) ? Number(data.interactionId) : 0,
    inputChannel: typeof data.inputChannel === 'string' ? data.inputChannel : undefined,
    inputAllowed: typeof data.inputAllowed === 'boolean' ? data.inputAllowed : undefined,
    inputReason: typeof data.inputReason === 'string' ? data.inputReason : undefined,
    inputAuthority: typeof data.inputAuthority === 'string' ? data.inputAuthority : undefined,
    inputWheelMode: typeof data.inputWheelMode === 'string' ? data.inputWheelMode : undefined,
    inputInteractionId:
      Number.isFinite(Number(data.inputInteractionId)) ? Number(data.inputInteractionId) : undefined,
    inputElapsedMs: Number.isFinite(Number(data.inputElapsedMs)) ? Number(data.inputElapsedMs) : undefined,
    inputWheelPacketCount:
      Number.isFinite(Number(data.inputWheelPacketCount)) ? Number(data.inputWheelPacketCount) : undefined,
    inputGesturePacketCount:
      Number.isFinite(Number(data.inputGesturePacketCount)) ? Number(data.inputGesturePacketCount) : undefined,
    inputAbsTsMs: Number.isFinite(Number(data.inputAbsTsMs)) ? Number(data.inputAbsTsMs) : undefined,
    inputGapMsFromPrevAcceptedWheel:
      Number.isFinite(Number(data.inputGapMsFromPrevAcceptedWheel))
        ? Number(data.inputGapMsFromPrevAcceptedWheel)
        : undefined,
    inputLatchedContinuation:
      typeof data.inputLatchedContinuation === 'boolean' ? data.inputLatchedContinuation : undefined,
    inputLatchWindowRemainingMs:
      Number.isFinite(Number(data.inputLatchWindowRemainingMs))
        ? Number(data.inputLatchWindowRemainingMs)
        : undefined,
    inputInteractionRestartCause:
      typeof data.inputInteractionRestartCause === 'string' ? data.inputInteractionRestartCause : undefined,
    inputCommitQueuedAt:
      Number.isFinite(Number(data.inputCommitQueuedAt)) ? Number(data.inputCommitQueuedAt) : undefined,
    inputCommitAppliedAt:
      Number.isFinite(Number(data.inputCommitAppliedAt)) ? Number(data.inputCommitAppliedAt) : undefined,
    releaseStartedAt:
      Number.isFinite(Number(data.releaseStartedAt)) ? Number(data.releaseStartedAt) : undefined,
    releaseCompletedAt:
      Number.isFinite(Number(data.releaseCompletedAt)) ? Number(data.releaseCompletedAt) : undefined,
    snapshotActive: typeof data.snapshotActive === 'boolean' ? data.snapshotActive : undefined,
    staleLayerActive: typeof data.staleLayerActive === 'boolean' ? data.staleLayerActive : undefined,
    gestureZoomingAttr:
      typeof data.gestureZoomingAttr === 'boolean' ? data.gestureZoomingAttr : undefined,
    visualTransformAttr:
      typeof data.visualTransformAttr === 'boolean' ? data.visualTransformAttr : undefined
  }
  sharedDebugState.renderer.zoomMetrics.push(entry)
  if (sharedDebugState.renderer.zoomMetrics.length > 6000) {
    sharedDebugState.renderer.zoomMetrics.splice(0, sharedDebugState.renderer.zoomMetrics.length - 6000)
  }
}

function ensureDebugSetup(mainWindow: BrowserWindow): void {
  if (!debugEnabled) return
  if (!sharedDebugState) {
    sharedDebugState = createDebugState(mainWindow)
    attachMainDebug(sharedDebugState)
  }
  attachWindowDebug(sharedDebugState, mainWindow)
  if (!debugListenersRegistered) {
    ipcMain.on('debug:renderer:error', onDebugRendererError)
    ipcMain.on('debug:zoom-metrics', onDebugZoomMetrics)
    debugListenersRegistered = true
  }
  if (!debugServerStarted) {
    startDebugServer(sharedDebugState)
    debugServerStarted = true
  }
}

function createWindow(): void {
  const isDev = process.env.NODE_ENV === 'development'
  const mainWindow = new BrowserWindow({
    width: 1200,
    height: 900,
    show: false,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : undefined,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      // Dev-only: relax webSecurity to help diagnose local file/CORS issues.
      // Never ship with webSecurity disabled in production.
      webSecurity: !isDev
    }
  })

  ensureDebugSetup(mainWindow)

  // Disable Electron's built-in pinch-to-zoom so trackpad gestures pass through
  // as ctrl+wheel events to our custom zoom handler in useZoomGesture.
  mainWindow.webContents.on('did-finish-load', () => {
    mainWindow.webContents.setZoomFactor(1)
    mainWindow.webContents.setZoomLevel(0)
    mainWindow.webContents.setVisualZoomLevelLimits(1, 1)
  })
  // Lock browser/page zoom at 100% so pinch/ctrl+wheel cannot cause 1% webContents
  // zoom drift that fights the custom PDF zoom pipeline.
  mainWindow.webContents.on('zoom-changed', () => {
    mainWindow.webContents.setZoomFactor(1)
    mainWindow.webContents.setZoomLevel(0)
  })

  // Forward native pinch gestures with per-event scale so renderer can
  // apply a smooth, continuous zoom independent of Chromium's zoom pipeline.
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (
      input.type !== 'gesturePinchBegin' &&
      input.type !== 'gesturePinchUpdate' &&
      input.type !== 'gesturePinchEnd'
    ) {
      return
    }

    event.preventDefault()

    const payload = {
      type:
        input.type === 'gesturePinchBegin'
          ? 'begin'
          : input.type === 'gesturePinchEnd'
            ? 'end'
            : 'update',
      scale: typeof (input as { scale?: number }).scale === 'number'
        ? (input as { scale?: number }).scale
        : 1,
      x: typeof input.x === 'number' ? input.x : null,
      y: typeof input.y === 'number' ? input.y : null,
      timestamp: Date.now()
    }

    mainWindow.webContents.send('pdfviewer:pinch', payload)
  })

  // Show window when content is ready to avoid macOS CATransaction warnings
  mainWindow.webContents.once('did-finish-load', () => {
    if (!mainWindow.isVisible()) mainWindow.show()
  })
  // Fallback for dev server reloads
  mainWindow.on('ready-to-show', () => {
    if (!mainWindow.isVisible()) mainWindow.show()
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  // HMR for renderer based on environment
  if (process.env.NODE_ENV === 'development') {
    const rendererUrl = process.env['ELECTRON_RENDERER_URL']
    if (rendererUrl) {
      mainWindow.loadURL(rendererUrl)
    } else {
      mainWindow.loadURL('http://localhost:5173')
    }
    // Open devtools in development
    mainWindow.webContents.openDevTools()
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

// Register all IPC handlers
registerFilesystemHandlers()
registerPdfStorageHandlers()
registerNotebookHandlers()
registerDrawingHandlers()
registerOnlyOfficeHandlers()
registerPresentationHandlers()

app.whenReady().then(() => {
  createWindow()

  app.on('activate', function () {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('before-quit', () => {
  if (debugListenersRegistered) {
    ipcMain.off('debug:renderer:error', onDebugRendererError)
    ipcMain.off('debug:zoom-metrics', onDebugZoomMetrics)
    debugListenersRegistered = false
  }
})
