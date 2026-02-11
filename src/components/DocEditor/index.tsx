import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { FolderOpen } from 'lucide-react'
import './DocEditor.css'

interface DocEditorProps {
  openRequest?: { path: string; nonce: number } | null
  onFilesystemChange?: (options?: { immediate?: boolean }) => void
  onOpenPath?: (path: string) => void
}

type OnlyOfficeSession = {
  sessionId: string
  filePath: string
  fileName: string
  docServerUrl: string
  proxyBaseUrl?: string
  gatewayExternalBaseUrl: string
  config: Record<string, unknown>
}

const DEFAULT_DOCSERVER_URL = 'http://localhost'
const DEFAULT_GATEWAY_URL = 'http://host.docker.internal:23500'

function readStoredValue(key: string, fallback: string): string {
  try {
    const raw = window.localStorage.getItem(key)
    return raw && raw.trim() ? raw : fallback
  } catch {
    return fallback
  }
}

function storeValue(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // Ignore storage errors.
  }
}

function normalizeDocServerUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '')
  if (!trimmed) return ''
  const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`
  try {
    const parsed = new URL(withProtocol)
    const path = parsed.pathname.replace(/\/+$/, '')
    if (path === '/welcome') {
      parsed.pathname = '/'
    }
    parsed.search = ''
    parsed.hash = ''
    return parsed.toString().replace(/\/$/, '')
  } catch {
    return trimmed
  }
}

export const DocEditor: React.FC<DocEditorProps> = ({
  openRequest,
  onFilesystemChange,
  onOpenPath
}) => {
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const sessionOpenNonceRef = useRef<number | null>(null)
  const [frameReady, setFrameReady] = useState(false)
  const [session, setSession] = useState<OnlyOfficeSession | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [docServerUrl, setDocServerUrl] = useState(() =>
    readStoredValue('pdfviewer.onlyoffice.docServerUrl', DEFAULT_DOCSERVER_URL)
  )
  const [gatewayExternalBaseUrl, setGatewayExternalBaseUrl] = useState(() =>
    readStoredValue('pdfviewer.onlyoffice.gatewayExternalBaseUrl', DEFAULT_GATEWAY_URL)
  )
  const [jwtSecret, setJwtSecret] = useState(() =>
    readStoredValue('pdfviewer.onlyoffice.jwtSecret', '')
  )
  const [dragActive, setDragActive] = useState(false)

  const selectedPath = openRequest?.path ?? null

  const canCreateSession = useMemo(() => Boolean(docServerUrl.trim()), [docServerUrl])

  const normalizeOnlyOfficeError = useCallback((message: string) => {
    if (message.includes("No handler registered for 'onlyoffice:createSession'")) {
      return 'OnlyOffice IPC handler is unavailable. Make sure you are running the Electron app (not just the web dev server) and restart the app.'
    }
    return message
  }, [])

  const postToFrame = useCallback((type: string, payload: unknown) => {
    const win = iframeRef.current?.contentWindow
    if (!win) return
    win.postMessage({ type, payload }, '*')
  }, [])

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow) return
      const data = event.data as { type?: string; payload?: unknown } | null
      if (!data?.type) return
      if (data.type === 'ONLYOFFICE_FRAME_READY') {
        setFrameReady(true)
        return
      }
      if (data.type === 'ONLYOFFICE_ERROR') {
        const payload = data.payload as { message?: string } | string | null
        const message =
          typeof payload === 'string' ? payload : payload?.message ? payload.message : 'Unknown error'
        console.error('[onlyoffice] error', message)
        setError(message)
      }
    }
    window.addEventListener('message', handleMessage)
    return () => window.removeEventListener('message', handleMessage)
  }, [])

  useEffect(() => {
    storeValue('pdfviewer.onlyoffice.docServerUrl', docServerUrl)
  }, [docServerUrl])

  useEffect(() => {
    storeValue('pdfviewer.onlyoffice.gatewayExternalBaseUrl', gatewayExternalBaseUrl)
  }, [gatewayExternalBaseUrl])

  useEffect(() => {
    storeValue('pdfviewer.onlyoffice.jwtSecret', jwtSecret)
  }, [jwtSecret])

  useEffect(() => {
    if (!selectedPath) {
      setSession(null)
      setError(null)
      sessionOpenNonceRef.current = null
      return
    }
    if (!canCreateSession) {
      setError('Set the OnlyOffice Document Server URL to open DOCX files.')
      setSession(null)
      return
    }

    const openNonce = openRequest?.nonce ?? 0
    if (session && session.filePath === selectedPath && sessionOpenNonceRef.current === openNonce) {
      return
    }

    let active = true
    const open = async () => {
      try {
        setIsLoading(true)
        setError(null)
        sessionOpenNonceRef.current = null
        const normalizedDocServerUrl = normalizeDocServerUrl(docServerUrl)
        const createSession = async (url: string) => {
          return await window.api.onlyofficeCreateSession({
            filePath: selectedPath,
            docServerUrl: url,
            gatewayExternalBaseUrl: gatewayExternalBaseUrl.trim() || undefined,
            jwtSecret: jwtSecret.trim() || undefined,
            user: { id: 'pdfviewer', name: 'PDFViewer' }
          })
        }
        let created: Awaited<ReturnType<typeof createSession>>
        let persistedDocServerUrl: string | null = null
        try {
          created = await createSession(normalizedDocServerUrl)
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          const isReachabilityError = message.includes('Cannot reach ONLYOFFICE Document Server')
          const isLocal8080 =
            normalizedDocServerUrl === 'http://localhost:8080' ||
            normalizedDocServerUrl === 'http://127.0.0.1:8080'
          if (isReachabilityError && isLocal8080) {
            const fallback = normalizedDocServerUrl.replace(/:8080$/, '')
            created = await createSession(fallback)
            persistedDocServerUrl = fallback
          } else {
            throw err
          }
        }
        if (!active) return

        const nextSession: OnlyOfficeSession = {
          sessionId: created.sessionId,
          filePath: created.filePath,
          fileName: created.fileName,
          docServerUrl: created.docServerUrl,
          proxyBaseUrl: created.proxyBaseUrl,
          gatewayExternalBaseUrl: created.gatewayExternalBaseUrl,
          config: created.config
        }
        sessionOpenNonceRef.current = openNonce
        setSession(nextSession)
        if (persistedDocServerUrl && active) {
          setDocServerUrl(persistedDocServerUrl)
        }
      } catch (err) {
        if (!active) return
        const message = err instanceof Error ? err.message : String(err)
        setError(normalizeOnlyOfficeError(message))
        setSession(null)
        sessionOpenNonceRef.current = null
      } finally {
        if (active) setIsLoading(false)
      }
    }
    open()
    return () => {
      active = false
    }
  }, [
    canCreateSession,
    docServerUrl,
    gatewayExternalBaseUrl,
    jwtSecret,
    openRequest?.nonce,
    selectedPath,
    normalizeOnlyOfficeError
  ])

  useEffect(() => {
    if (!frameReady) return
    if (!session) return
    postToFrame('ONLYOFFICE_OPEN', {
      docServerUrl: session.proxyBaseUrl || session.docServerUrl,
      config: session.config,
    })
  }, [frameReady, postToFrame, session])

  const openDocxPath = useCallback(async (path: string) => {
    try {
      const target = await window.api.localfolderCopyFile(path)
      onFilesystemChange?.({ immediate: true })
      onOpenPath?.(target)
      setError(null)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      setError(message)
    }
  }, [onFilesystemChange, onOpenPath])

  const handleImportDocx = useCallback(async () => {
    try {
      const path = await window.api.openDocxFile()
      if (!path) return
      await openDocxPath(path)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      setError(message)
    }
  }, [openDocxPath])

  const handleDrop = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setDragActive(false)
    const file = event.dataTransfer?.files?.[0]
    if (!file) return
    const filePath = (file as File & { path?: string }).path
    if (!filePath) {
      setError('Unable to access dropped file path.')
      return
    }
    if (!filePath.toLowerCase().endsWith('.docx')) {
      setError('Only .docx files are supported.')
      return
    }
    void openDocxPath(filePath)
  }, [openDocxPath])

  const handleDragOver = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    if (!dragActive) setDragActive(true)
  }, [dragActive])

  const handleDragLeave = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setDragActive(false)
  }, [])

  const handleForceSave = useCallback(async () => {
    if (!session) return
    try {
      await window.api.onlyofficeForceSave(session.sessionId)
      onFilesystemChange?.()
    } catch (err) {
      console.error('ForceSave failed', err)
    }
  }, [onFilesystemChange, session])

  useEffect(() => {
    if (!session) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey)) return
      if (event.key.toLowerCase() !== 's') return
      event.preventDefault()
      void handleForceSave()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [handleForceSave, session])

  const settingsForm = (
    <div className="doc-settings">
      <label className="doc-settings-row">
        <span className="doc-settings-label">OnlyOffice Doc Server</span>
        <input
          className="doc-settings-input"
          value={docServerUrl}
          onChange={e => setDocServerUrl(e.target.value)}
          placeholder="http://localhost"
        />
      </label>
      <label className="doc-settings-row">
        <span className="doc-settings-label">Gateway URL (for Doc Server)</span>
        <input
          className="doc-settings-input"
          value={gatewayExternalBaseUrl}
          onChange={e => setGatewayExternalBaseUrl(e.target.value)}
          placeholder={DEFAULT_GATEWAY_URL}
        />
      </label>
      <label className="doc-settings-row">
        <span className="doc-settings-label">JWT Secret (optional)</span>
        <input
          className="doc-settings-input"
          type="password"
          value={jwtSecret}
          onChange={e => setJwtSecret(e.target.value)}
          placeholder="If Document Server JWT is enabled"
        />
      </label>
      <div className="doc-settings-hint">
        If your Document Server is reachable at <code>http://localhost/welcome/</code>, set the Doc
        Server URL to <code>http://localhost</code>. For Docker, the Gateway URL should point to the
        host from inside the container (usually <code>host.docker.internal</code>).
      </div>
    </div>
  )

  return (
    <div className="doc-editor">
      {error && (
        <div className="doc-error">
          {error}
        </div>
      )}

      {selectedPath && !session && !isLoading && (
        <div className="doc-empty">
          <div className="doc-empty-title">Unable to load DOCX</div>
          <div className="doc-empty-subtitle">
            Update the OnlyOffice settings below to load the document.
          </div>
          {settingsForm}
        </div>
      )}

      {!selectedPath && (
        <div className="doc-empty">
          <div className="doc-empty-title">Open a DOCX to edit</div>
          <div className="doc-empty-subtitle">
            Select a <code>.docx</code> file from the sidebar, or import one.
          </div>
          {settingsForm}
          <div
            className={`doc-dropzone ${dragActive ? 'drag-over' : ''}`}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
          >
            <div className="doc-dropzone-title">Drop a DOCX file here</div>
            <div className="doc-dropzone-subtitle">Drag and drop to open instantly</div>
          </div>
          <div className="doc-empty-actions">
            <button
              type="button"
              className="doc-primary-btn"
              onClick={handleImportDocx}
            >
              <FolderOpen size={16} />
              Select DOCX
            </button>
          </div>
        </div>
      )}

      <div className={`doc-frame ${isLoading ? 'loading' : ''} ${selectedPath ? 'active' : ''}`}>
        <iframe
          ref={iframeRef}
          title="OnlyOffice"
          src="onlyoffice-frame.html"
          className="doc-frame-iframe"
          sandbox="allow-scripts allow-forms allow-downloads allow-popups allow-same-origin"
        />
        {isLoading && (
          <div className="doc-loading">
            Loading…
          </div>
        )}
      </div>
    </div>
  )
}
