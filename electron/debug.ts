import { app, BrowserWindow } from 'electron'
import http from 'http'

type ConsoleEntry = {
  level: 'info' | 'warn' | 'error'
  message: string
  source?: string
  line?: number
  timestamp: number
}

type RendererEvent = {
  type: string
  message: string
  stack?: string
  timestamp: number
  extra?: Record<string, unknown>
}

type NetworkEntry = {
  url: string
  method: string
  statusCode: number
  statusLine?: string
  resourceType?: string
  timestamp: number
}

type ZoomMetricEntry = {
  timestamp: number
  pdfScale: number
  visualScale: number
  isZooming: boolean
  source: 'programmatic' | 'wheel' | 'gesture' | 'unknown'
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
  releaseStartedAt?: number
  releaseCompletedAt?: number
  snapshotActive?: boolean
  staleLayerActive?: boolean
  gestureZoomingAttr?: boolean
  visualTransformAttr?: boolean
}

type PinchReplayEvent = {
  type: 'begin' | 'update' | 'end' | 'wheel'
  scale?: number
  x?: number
  y?: number
  deltaY?: number
  ctrlKey?: boolean
  metaKey?: boolean
  dtMs: number
}

type DebugState = {
  startedAt: number
  readyAt: number | null
  debugPort: number | null
  security: {
    webSecurity: boolean
    allowRunningInsecureContent: boolean
    contextIsolation: boolean
    sandbox: boolean
  }
  renderer: {
    console: ConsoleEntry[]
    events: RendererEvent[]
    network: NetworkEntry[]
    zoomMetrics: ZoomMetricEntry[]
  }
  main: {
    events: RendererEvent[]
  }
}

const MAX_CONSOLE = 200
const MAX_EVENTS = 200
const MAX_ZOOM_METRICS = 6000

type CaptureRect = {
  x: number
  y: number
  width: number
  height: number
}

const toLevel = (level: number): ConsoleEntry['level'] => {
  if (level >= 3) return 'error'
  if (level === 2) return 'warn'
  return 'info'
}

const pushBounded = <T>(arr: T[], item: T, max: number) => {
  arr.push(item)
  if (arr.length > max) arr.splice(0, arr.length - max)
}

const parseCaptureValue = (value: string | null, fallback: number): number => {
  if (value == null) return fallback
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

const clampCaptureRect = (
  rect: CaptureRect,
  contentBounds: { width: number; height: number }
): CaptureRect => {
  const maxWidth = Math.max(1, Math.floor(contentBounds.width))
  const maxHeight = Math.max(1, Math.floor(contentBounds.height))
  const x0 = Math.max(0, Math.min(Math.floor(rect.x), maxWidth - 1))
  const y0 = Math.max(0, Math.min(Math.floor(rect.y), maxHeight - 1))
  const x1Raw = Math.floor(rect.x + rect.width)
  const y1Raw = Math.floor(rect.y + rect.height)
  const x1 = Math.max(x0 + 1, Math.min(x1Raw, maxWidth))
  const y1 = Math.max(y0 + 1, Math.min(y1Raw, maxHeight))
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }
}

const readJsonBody = async (req: http.IncomingMessage): Promise<unknown> => {
  const chunks: Buffer[] = []
  let totalBytes = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    totalBytes += buffer.length
    if (totalBytes > 1024 * 1024) {
      throw new Error('Request body too large')
    }
    chunks.push(buffer)
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim()
  if (!raw) return {}
  return JSON.parse(raw) as unknown
}

const toFiniteNumber = (value: unknown, fallback: number): number => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

const normalizePinchReplayEvents = (value: unknown): PinchReplayEvent[] => {
  if (!Array.isArray(value)) {
    throw new Error('`events` must be an array')
  }
  const normalized: PinchReplayEvent[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') {
      throw new Error('Each replay event must be an object')
    }
    const row = item as Record<string, unknown>
    const type =
      row.type === 'begin' ||
      row.type === 'update' ||
      row.type === 'end' ||
      row.type === 'wheel'
        ? row.type
        : null
    if (!type) throw new Error('Replay event `type` must be begin|update|end|wheel')
    const dtMs = Math.max(0, Math.min(5000, toFiniteNumber(row.dtMs, 0)))
    const x = Number.isFinite(Number(row.x)) ? Number(row.x) : undefined
    const y = Number.isFinite(Number(row.y)) ? Number(row.y) : undefined
    const scale = Number.isFinite(Number(row.scale)) ? Number(row.scale) : undefined
    const deltaY = Number.isFinite(Number(row.deltaY)) ? Number(row.deltaY) : undefined
    normalized.push({
      type,
      dtMs,
      x,
      y,
      scale,
      deltaY,
      ctrlKey: row.ctrlKey === true,
      metaKey: row.metaKey === true
    })
  }
  if (normalized.length === 0) throw new Error('`events` must not be empty')
  return normalized
}

export const createDebugState = (window: BrowserWindow): DebugState => {
  const prefs = window.webContents.getLastWebPreferences()
  return {
    startedAt: Date.now(),
    readyAt: null,
    debugPort: null,
    security: {
      webSecurity: prefs.webSecurity ?? true,
      allowRunningInsecureContent: prefs.allowRunningInsecureContent ?? false,
      contextIsolation: prefs.contextIsolation ?? true,
      sandbox: prefs.sandbox ?? false
    },
    renderer: { console: [], events: [], network: [], zoomMetrics: [] },
    main: { events: [] }
  }
}

export const attachWindowDebug = (state: DebugState, window: BrowserWindow) => {
  window.webContents.on('did-finish-load', () => {
    state.readyAt = Date.now()
  })

  window.webContents.on('console-message', (_event, level, message, line, sourceId) => {
    pushBounded(
      state.renderer.console,
      {
        level: toLevel(level),
        message,
        source: sourceId,
        line,
        timestamp: Date.now()
      },
      MAX_CONSOLE
    )
  })

  window.webContents.on('render-process-gone', (_event, details) => {
    pushBounded(
      state.renderer.events,
      {
        type: 'render-process-gone',
        message: details.reason,
        timestamp: Date.now(),
        extra: {
          exitCode: details.exitCode
        }
      },
      MAX_EVENTS
    )
  })

  window.webContents.on('unresponsive', () => {
    pushBounded(
      state.renderer.events,
      {
        type: 'renderer-unresponsive',
        message: 'Renderer became unresponsive',
        timestamp: Date.now()
      },
      MAX_EVENTS
    )
  })

  window.webContents.on('responsive', () => {
    pushBounded(
      state.renderer.events,
      {
        type: 'renderer-responsive',
        message: 'Renderer responsive again',
        timestamp: Date.now()
      },
      MAX_EVENTS
    )
  })

  window.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    pushBounded(
      state.renderer.events,
      {
        type: 'did-fail-load',
        message: `${errorCode} ${errorDescription}`,
        timestamp: Date.now(),
        extra: { url: validatedURL }
      },
      MAX_EVENTS
    )
  })

  window.webContents.session.webRequest.onCompleted(details => {
    if (details.statusCode < 400) return
    pushBounded(
      state.renderer.network,
      {
        url: details.url,
        method: details.method,
        statusCode: details.statusCode,
        statusLine: details.statusLine,
        resourceType: details.resourceType,
        timestamp: Date.now()
      },
      MAX_EVENTS
    )
  })
}

export const attachMainDebug = (state: DebugState) => {
  process.on('uncaughtException', error => {
    pushBounded(
      state.main.events,
      {
        type: 'uncaughtException',
        message: error.message,
        stack: error.stack,
        timestamp: Date.now()
      },
      MAX_EVENTS
    )
  })

  process.on('unhandledRejection', reason => {
    const message =
      reason instanceof Error ? reason.message : typeof reason === 'string' ? reason : 'Unknown'
    pushBounded(
      state.main.events,
      {
        type: 'unhandledRejection',
        message,
        stack: reason instanceof Error ? reason.stack : undefined,
        timestamp: Date.now()
      },
      MAX_EVENTS
    )
  })
}

export const startDebugServer = (state: DebugState) => {
  const desiredPort = process.env.PDFVIEWER_DEBUG_PORT
    ? Number(process.env.PDFVIEWER_DEBUG_PORT)
    : 0

  const server = http.createServer((req, res) => {
    const requestUrl = new URL(req.url ?? '/', 'http://127.0.0.1')
    const pathname = requestUrl.pathname
    const writeJson = (statusCode: number, payload: unknown) => {
      res.writeHead(statusCode, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(payload))
    }

    if (pathname === '/health') {
      writeJson(200, {
        status: 'ok',
        pid: process.pid,
        version: app.getVersion(),
        readyAt: state.readyAt,
        uptimeMs: Date.now() - state.startedAt
      })
      return
    }

    if (pathname === '/report') {
      writeJson(200, {
        version: app.getVersion(),
        pid: process.pid,
        startedAt: state.startedAt,
        readyAt: state.readyAt,
        security: state.security,
        renderer: state.renderer,
        main: state.main
      })
      return
    }

    if (pathname === '/screenshot') {
      const targetWindow = BrowserWindow.getAllWindows().find(window => !window.isDestroyed())
      if (!targetWindow) {
        writeJson(503, { error: 'No active window' })
        return
      }

      const bounds = targetWindow.getContentBounds()
      const rect = clampCaptureRect(
        {
          x: parseCaptureValue(requestUrl.searchParams.get('x'), 0),
          y: parseCaptureValue(requestUrl.searchParams.get('y'), 0),
          width: parseCaptureValue(requestUrl.searchParams.get('width'), bounds.width),
          height: parseCaptureValue(requestUrl.searchParams.get('height'), bounds.height)
        },
        bounds
      )

      targetWindow.webContents
        .capturePage(rect)
        .then(image => {
          writeJson(200, {
            width: image.getSize().width,
            height: image.getSize().height,
            rect,
            pngBase64: image.toPNG().toString('base64')
          })
        })
        .catch(error => {
          writeJson(500, {
            error: error instanceof Error ? error.message : String(error)
          })
        })
      return
    }

    if (pathname === '/zoom-metrics' && req.method === 'GET') {
      writeJson(200, {
        count: state.renderer.zoomMetrics.length,
        metrics: state.renderer.zoomMetrics
      })
      return
    }

    if (pathname === '/zoom-metrics/reset' && req.method === 'POST') {
      state.renderer.zoomMetrics = []
      writeJson(200, { ok: true })
      return
    }

    if (pathname === '/input/open-pdf' && req.method === 'POST') {
      void (async () => {
        try {
          const payload = await readJsonBody(req)
          const path = typeof (payload as { path?: unknown })?.path === 'string'
            ? (payload as { path: string }).path.trim()
            : ''
          if (!path) {
            writeJson(400, { error: 'Missing `path`' })
            return
          }
          const targetWindow = BrowserWindow.getAllWindows().find(window => !window.isDestroyed())
          if (!targetWindow) {
            writeJson(503, { error: 'No active window' })
            return
          }
          targetWindow.webContents.send('pdfviewer:debug-open-pdf', { path })
          writeJson(200, { ok: true, path })
        } catch (error) {
          writeJson(400, { error: error instanceof Error ? error.message : String(error) })
        }
      })()
      return
    }

    if (pathname === '/input/zoom-reset' && req.method === 'POST') {
      const targetWindow = BrowserWindow.getAllWindows().find(window => !window.isDestroyed())
      if (!targetWindow) {
        writeJson(503, { error: 'No active window' })
        return
      }
      targetWindow.webContents.send('pdfviewer:debug-zoom-reset')
      writeJson(200, { ok: true })
      return
    }

    if (pathname === '/input/pinch-replay' && req.method === 'POST') {
      void (async () => {
        try {
          const payload = await readJsonBody(req)
          const events = normalizePinchReplayEvents((payload as { events?: unknown })?.events)
          const targetWindow = BrowserWindow.getAllWindows().find(window => !window.isDestroyed())
          if (!targetWindow) {
            writeJson(503, { error: 'No active window' })
            return
          }
          const bounds = targetWindow.getContentBounds()
          const fallbackX = Math.max(1, Math.floor(bounds.width / 2))
          const fallbackY = Math.max(1, Math.floor(bounds.height / 2))
          let elapsed = 0
          for (const event of events) {
            elapsed += event.dtMs
            setTimeout(() => {
              if (targetWindow.isDestroyed()) return
              const x = Number.isFinite(event.x) ? Math.floor(event.x as number) : fallbackX
              const y = Number.isFinite(event.y) ? Math.floor(event.y as number) : fallbackY
              if (event.type === 'wheel') {
                targetWindow.webContents.send('pdfviewer:wheel', {
                  deltaY: toFiniteNumber(event.deltaY, 0),
                  deltaMode: 0,
                  ctrlKey: event.ctrlKey !== false,
                  metaKey: !!event.metaKey,
                  x,
                  y,
                  timestamp: Date.now()
                })
                return
              }
              targetWindow.webContents.send('pdfviewer:pinch', {
                type: event.type,
                scale: toFiniteNumber(event.scale, 1),
                x,
                y,
                timestamp: Date.now()
              })
            }, elapsed)
          }
          writeJson(200, {
            ok: true,
            dispatched: events.length,
            durationMs: elapsed
          })
        } catch (error) {
          writeJson(400, { error: error instanceof Error ? error.message : String(error) })
        }
      })()
      return
    }

    if (pathname === '/quit' && req.method === 'POST') {
      writeJson(200, { ok: true })
      setTimeout(() => {
        app.quit()
      }, 50)
      return
    }

    writeJson(404, { error: 'Not found' })
  })

  server.listen(desiredPort, '127.0.0.1', () => {
    const address = server.address()
    if (address && typeof address === 'object') {
      state.debugPort = address.port
    }
  })

  app.on('before-quit', () => {
    server.close()
  })

  return server
}
