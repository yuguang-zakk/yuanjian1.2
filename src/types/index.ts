import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { HighlightRect } from '@/utils/coordinateTransform'

export interface Point {
  x: number
  y: number
}

export interface Stroke {
  id: string
  pageNumber: number
  points: Point[]
  color: string
  width: number
  timestamp: number
}

export interface Annotation {
  id: string
  pageNumber: number
  type: 'stroke' | 'highlight' | 'text'
  strokes: Stroke[]
  color: string
  textBox?: TextBoxAnnotation
  createdAt: number
  updatedAt: number
}

export interface TextBoxStyle {
  backgroundColor: string
  textColor: string
  fontFamily: string
  fontSize: number
  rounded: boolean
  framed: boolean
}

export interface TextBoxAnnotation {
  x: number
  y: number
  width: number
  height: number
  text: string
  style: TextBoxStyle
}

export type TextBoxAnnotationUpdates = Partial<Omit<TextBoxAnnotation, 'style'>> & {
  style?: Partial<TextBoxStyle>
}

export interface PdfComment {
  id: string
  pageNumber: number
  rects: HighlightRect[]
  annotationStyle?: {
    color?: string
    opacity?: number
    thickness?: number
    style?: 'underline' | 'strikethrough'
  }
  text: string
  selectedText: string
  snapshot: unknown | null
  createdAt: number
  updatedAt: number
}

export type Tool = 'select' | 'pen' | 'highlighter' | 'text' | 'eraser' | 'screenshot'

export interface ViewerState {
  pdfDocument: PDFDocumentProxy | null
  filePath: string | null
  pdfScale: number
  cssScale: number
  isZooming: boolean
  currentPage: number
  numPages: number
  annotations: Map<number, Annotation[]>
  activeStroke: Stroke | null
  tool: Tool
  penColor: string
  penWidth: number
}

export interface PageDimensions {
  width: number
  height: number
}

export interface LocalFolderEntry {
  name: string
  path: string
  type: 'file' | 'folder'
  id?: string
  title?: string
  createdAt?: number
  updatedAt?: number
  children?: LocalFolderEntry[]
}

export interface PdfLinkedNote {
  noteId: string
  noteTitle: string
  linkedAt: number
  updatedAt: number
}

export interface DrawFile {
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

// Electron API types
declare global {
  interface Window {
    EXCALIDRAW_ASSET_PATH?: string | string[]
    __PDFVIEWER_DEBUG__?: boolean
    api: {
      openFile: () => Promise<string | null>
      openDocxFile: () => Promise<string | null>
      openImageFile: () => Promise<string | null>
      readFile: (filePath: string) => Promise<string>
      saveFile: (filePath: string, data: Uint8Array) => Promise<boolean>
      saveFileDialog: () => Promise<string | null>
      saveNoteDialog: () => Promise<string | null>
      savePptxDialog: () => Promise<string | null>
      screenshotCapture: (payload: {
        x: number
        y: number
        width: number
        height: number
        copyToClipboard?: boolean
      }) => Promise<{
        pngBase64: string
        width: number
        height: number
      }>
      screenshotSaveDesktop: (payload: { pngBase64: string; fileName?: string }) => Promise<string>
      screenshotSaveToNote: (payload: { pngBase64: string; fileName?: string }) => Promise<string>
      onlyofficeCreateSession: (payload: {
        filePath: string
        docServerUrl: string
        gatewayExternalBaseUrl?: string
        jwtSecret?: string
        viewOnly?: boolean
        user?: { id: string; name: string }
      }) => Promise<{
        sessionId: string
        docServerUrl: string
        proxyBaseUrl?: string
        gatewayPort: number
        gatewayExternalBaseUrl: string
        filePath: string
        fileName: string
        viewOnly: boolean
        key: string
        config: Record<string, unknown>
      }>
      onlyofficeForceSave: (
        sessionId: string
      ) => Promise<{ ok: boolean; result: unknown }>
      skillsEnsureRoot: () => Promise<string>
      skillsList: () => Promise<string[]>
      skillsInstall: (skillId: string) => Promise<boolean>
      skillsRemove: (skillId: string) => Promise<boolean>
      notebookEnsureRoot: () => Promise<string>
      notebookGetRoot: () => Promise<string>
      notebookList: () => Promise<
        { id: string; title: string; createdAt: number; updatedAt: number }[]
      >
      notebookRead: (
        id: string
      ) => Promise<{ snapshot: unknown | null; yjsUpdate: Uint8Array | null }>
      notebookWrite: (payload: {
        id: string
        title: string
        snapshot: unknown
        yjsUpdate: Uint8Array | null
      }) => Promise<boolean>
      notebookUpsertMeta: (payload: {
        id: string
        title: string
        createdAt?: number
        updatedAt?: number
      }) => Promise<{ id: string; title: string; createdAt: number; updatedAt: number }[]>
      notebookDelete: (id: string) => Promise<boolean>
      localfolderList: () => Promise<LocalFolderEntry[]>
      localfolderCopyFile: (sourcePath: string) => Promise<string>
      localfolderResolvePath: (relativePath: string) => Promise<string>
      localfolderRename: (payload: { path: string; name: string }) => Promise<string>
      localfolderCreateFolder: (payload: {
        parentPath: string | null
        name: string
      }) => Promise<string>
      localfolderMove: (payload: {
        path: string
        destination: string | null
      }) => Promise<string>
      localfolderDelete: (relativePath: string) => Promise<boolean>
      localfolderBookmark: (relativePath: string) => Promise<string[]>
      localfolderBookmarksList: () => Promise<string[]>
      localfolderOpen: () => Promise<boolean>
      pdfNoteLinksGet: (filePath: string) => Promise<PdfLinkedNote[]>
      pdfNoteLinksUpsert: (payload: {
        filePath: string
        noteId: string
        noteTitle: string
      }) => Promise<PdfLinkedNote[]>
      drawList: () => Promise<
        { id: string; title: string; createdAt: number; updatedAt: number }[]
      >
      drawRead: (drawId: string) => Promise<DrawFile | null>
      drawWrite: (drawId: string, data: DrawFile) => Promise<DrawFile>
      drawCreate: (title: string) => Promise<DrawFile>
      drawDelete: (drawId: string) => Promise<boolean>
      pptList: () => Promise<
        { id: string; title: string; createdAt: number; updatedAt: number }[]
      >
      pptResolvePath: (deckId: string) => Promise<string | null>
      pptRead: (deckId: string) => Promise<{
        id: string
        title: string
        createdAt: number
        updatedAt: number
        deckData: unknown
      } | null>
      pptWrite: (deckId: string, data: {
        id: string
        title: string
        createdAt: number
        updatedAt: number
        deckData: unknown
      }) => Promise<{
        id: string
        title: string
        createdAt: number
        updatedAt: number
        deckData: unknown
      }>
      pptCreate: (title: string) => Promise<{
        id: string
        title: string
        createdAt: number
        updatedAt: number
        deckData: unknown
      }>
      pptDelete: (deckId: string) => Promise<boolean>
      pdfCommentsRead: (filePath: string) => Promise<PdfComment[]>
      pdfCommentsWrite: (payload: { filePath: string; comments: PdfComment[] }) => Promise<boolean>
      pdfAnnotationsRead: (filePath: string) => Promise<{
        annotations: Record<number, Annotation[]>
        highlights: Record<number, HighlightRect[]>
      }>
      pdfAnnotationsWrite: (payload: {
        filePath: string
        annotations: Record<number, Annotation[]>
        highlights: Record<number, HighlightRect[]>
      }) => Promise<boolean>
    }
  }
}
