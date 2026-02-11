import { contextBridge, ipcRenderer } from 'electron'

if (process.env.PDFVIEWER_DEBUG === '1' || process.env.PDFVIEWER_DEBUG_PORT) {
  window.addEventListener('error', event => {
    ipcRenderer.send('debug:renderer:error', {
      type: 'error',
      message: event.message,
      stack: event.error?.stack,
      source: event.filename,
      line: event.lineno,
      column: event.colno
    })
  })

  window.addEventListener('unhandledrejection', event => {
    const reason = event.reason
    ipcRenderer.send('debug:renderer:error', {
      type: 'unhandledrejection',
      message: reason instanceof Error ? reason.message : String(reason),
      stack: reason instanceof Error ? reason.stack : undefined
    })
  })
}

// Custom APIs for renderer
type LocalFolderEntry = {
  name: string
  path: string
  type: 'file' | 'folder'
  id?: string
  title?: string
  createdAt?: number
  updatedAt?: number
  children?: LocalFolderEntry[]
}

// Drawing types
type DrawFile = {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  excalidrawData: {
    elements: readonly unknown[]
    appState: Record<string, unknown>
    files: Record<string, unknown>
  }
}

type PptDeckFile = {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  deckData: unknown
}

type PdfLinkedNote = {
  noteId: string
  noteTitle: string
  linkedAt: number
  updatedAt: number
}

const api = {
  openFile: (): Promise<string | null> => ipcRenderer.invoke('dialog:openFile'),
  openDocxFile: (): Promise<string | null> => ipcRenderer.invoke('dialog:openDocx'),
  openImageFile: (): Promise<string | null> => ipcRenderer.invoke('dialog:openImage'),
  readFile: (filePath: string): Promise<string> => ipcRenderer.invoke('file:read', filePath),
  saveFile: (filePath: string, data: Uint8Array): Promise<boolean> =>
    ipcRenderer.invoke('file:save', filePath, data),
  saveFileDialog: (): Promise<string | null> => ipcRenderer.invoke('dialog:saveFile'),
  saveNoteDialog: (): Promise<string | null> => ipcRenderer.invoke('dialog:saveNote'),
  savePptxDialog: (): Promise<string | null> => ipcRenderer.invoke('dialog:savePptx'),
  screenshotCapture: (payload: {
    x: number
    y: number
    width: number
    height: number
    copyToClipboard?: boolean
  }): Promise<{ pngBase64: string; width: number; height: number }> =>
    ipcRenderer.invoke('screenshot:capture', payload),
  screenshotSaveDesktop: (payload: { pngBase64: string; fileName?: string }): Promise<string> =>
    ipcRenderer.invoke('screenshot:saveDesktop', payload),
  screenshotSaveToNote: (payload: { pngBase64: string; fileName?: string }): Promise<string> =>
    ipcRenderer.invoke('screenshot:saveNote', payload),
  onlyofficeCreateSession: (payload: {
    filePath: string
    docServerUrl: string
    gatewayExternalBaseUrl?: string
    jwtSecret?: string
    viewOnly?: boolean
    user?: { id: string; name: string }
  }): Promise<unknown> => ipcRenderer.invoke('onlyoffice:createSession', payload),
  onlyofficeForceSave: (sessionId: string): Promise<unknown> =>
    ipcRenderer.invoke('onlyoffice:forcesave', sessionId),
  skillsEnsureRoot: (): Promise<string> => ipcRenderer.invoke('skills:ensureRoot'),
  skillsList: (): Promise<string[]> => ipcRenderer.invoke('skills:list'),
  skillsInstall: (skillId: string): Promise<boolean> =>
    ipcRenderer.invoke('skills:install', skillId),
  skillsRemove: (skillId: string): Promise<boolean> =>
    ipcRenderer.invoke('skills:remove', skillId),
  notebookEnsureRoot: (): Promise<string> => ipcRenderer.invoke('notebook:ensureRoot'),
  notebookGetRoot: (): Promise<string> => ipcRenderer.invoke('notebook:getRoot'),
  notebookList: (): Promise<
    { id: string; title: string; createdAt: number; updatedAt: number }[]
  > => ipcRenderer.invoke('notebook:list'),
  localfolderList: (): Promise<LocalFolderEntry[]> =>
    ipcRenderer.invoke('localfolder:list'),
  localfolderCopyFile: (sourcePath: string): Promise<string> =>
    ipcRenderer.invoke('localfolder:copyFile', sourcePath),
  localfolderResolvePath: (relativePath: string): Promise<string> =>
    ipcRenderer.invoke('localfolder:resolvePath', relativePath),
  localfolderRename: (payload: { path: string; name: string }): Promise<string> =>
    ipcRenderer.invoke('localfolder:rename', payload),
  localfolderCreateFolder: (payload: { parentPath: string | null; name: string }): Promise<string> =>
    ipcRenderer.invoke('localfolder:createFolder', payload),
  localfolderMove: (payload: { path: string; destination: string | null }): Promise<string> =>
    ipcRenderer.invoke('localfolder:move', payload),
  localfolderDelete: (relativePath: string): Promise<boolean> =>
    ipcRenderer.invoke('localfolder:delete', relativePath),
  localfolderBookmark: (relativePath: string): Promise<string[]> =>
    ipcRenderer.invoke('localfolder:bookmark', relativePath),
  localfolderBookmarksList: (): Promise<string[]> =>
    ipcRenderer.invoke('localfolder:bookmarks:list'),
  localfolderOpen: (): Promise<boolean> => ipcRenderer.invoke('localfolder:open'),
  pdfNoteLinksGet: (filePath: string): Promise<PdfLinkedNote[]> =>
    ipcRenderer.invoke('pdf-note-links:get', filePath),
  pdfNoteLinksUpsert: (payload: {
    filePath: string
    noteId: string
    noteTitle: string
  }): Promise<PdfLinkedNote[]> =>
    ipcRenderer.invoke('pdf-note-links:upsert', payload),
  notebookRead: (
    id: string
  ): Promise<{ snapshot: unknown | null; yjsUpdate: Uint8Array | null }> =>
    ipcRenderer.invoke('notebook:read', id),
  notebookWrite: (
    payload: {
      id: string
      title: string
      snapshot: unknown
      yjsUpdate: Uint8Array | null
    }
  ): Promise<boolean> => ipcRenderer.invoke('notebook:write', payload),
  notebookUpsertMeta: (
    payload: { id: string; title: string; createdAt?: number; updatedAt?: number }
  ): Promise<{ id: string; title: string; createdAt: number; updatedAt: number }[]> =>
    ipcRenderer.invoke('notebook:upsertMeta', payload),
  notebookDelete: (id: string): Promise<boolean> => ipcRenderer.invoke('notebook:delete', id),
  // Drawing APIs
  drawList: (): Promise<
    { id: string; title: string; createdAt: number; updatedAt: number }[]
  > => ipcRenderer.invoke('draw:list'),
  drawRead: (drawId: string): Promise<DrawFile | null> =>
    ipcRenderer.invoke('draw:read', drawId),
  drawWrite: (drawId: string, data: DrawFile): Promise<DrawFile> =>
    ipcRenderer.invoke('draw:write', drawId, data),
  drawCreate: (title: string): Promise<DrawFile> => ipcRenderer.invoke('draw:create', title),
  drawDelete: (drawId: string): Promise<boolean> => ipcRenderer.invoke('draw:delete', drawId),
  pptList: (): Promise<
    { id: string; title: string; createdAt: number; updatedAt: number }[]
  > => ipcRenderer.invoke('ppt:list'),
  pptResolvePath: (deckId: string): Promise<string | null> =>
    ipcRenderer.invoke('ppt:path', deckId),
  pptRead: (deckId: string): Promise<PptDeckFile | null> =>
    ipcRenderer.invoke('ppt:read', deckId),
  pptWrite: (deckId: string, data: PptDeckFile): Promise<PptDeckFile> =>
    ipcRenderer.invoke('ppt:write', deckId, data),
  pptCreate: (title: string): Promise<PptDeckFile> => ipcRenderer.invoke('ppt:create', title),
  pptDelete: (deckId: string): Promise<boolean> => ipcRenderer.invoke('ppt:delete', deckId),
  pdfCommentsRead: (filePath: string): Promise<unknown[]> =>
    ipcRenderer.invoke('pdf-comments:read', filePath),
  pdfCommentsWrite: (payload: { filePath: string; comments: unknown[] }): Promise<boolean> =>
    ipcRenderer.invoke('pdf-comments:write', payload),
  pdfAnnotationsRead: (filePath: string): Promise<{
    annotations: Record<number, unknown[]>
    highlights: Record<number, unknown[]>
  }> => ipcRenderer.invoke('pdf-annotations:read', filePath),
  pdfAnnotationsWrite: (payload: {
    filePath: string
    annotations: Record<number, unknown[]>
    highlights: Record<number, unknown[]>
  }): Promise<boolean> => ipcRenderer.invoke('pdf-annotations:write', payload)
}

const pathname =
  typeof window !== 'undefined' && window.location ? window.location.pathname : ''
const isOnlyOfficeFrame = pathname.endsWith('onlyoffice-frame.html')
const isDebugMode = process.env.PDFVIEWER_DEBUG === '1' || !!process.env.PDFVIEWER_DEBUG_PORT

// Use `contextBridge` APIs to expose Electron APIs to renderer.
// Important: do not expose filesystem-capable APIs to the embedded ONLYOFFICE frame.
if (!isOnlyOfficeFrame) {
  if (isDebugMode) {
    contextBridge.exposeInMainWorld('__PDFVIEWER_DEBUG__', true)
    window.addEventListener('pdfviewer:zoom-metrics', event => {
      const payload = (event as CustomEvent<unknown>).detail
      ipcRenderer.send('debug:zoom-metrics', payload)
    })
  }
  ipcRenderer.on('pdfviewer:pinch', (_event, payload: unknown) => {
    window.dispatchEvent(new CustomEvent('pdfviewer:pinch', { detail: payload }))
  })
  ipcRenderer.on('pdfviewer:wheel', (_event, payload: unknown) => {
    window.dispatchEvent(new CustomEvent('pdfviewer:wheel', { detail: payload }))
  })
  ipcRenderer.on('pdfviewer:debug-open-pdf', (_event, payload: unknown) => {
    window.dispatchEvent(new CustomEvent('pdfviewer:debug-open-pdf', { detail: payload }))
  })
  ipcRenderer.on('pdfviewer:debug-zoom-reset', () => {
    window.dispatchEvent(new CustomEvent('pdfviewer:debug-zoom-reset'))
  })
  contextBridge.exposeInMainWorld('api', api)
}
