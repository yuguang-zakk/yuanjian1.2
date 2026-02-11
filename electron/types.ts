export type NotebookIndexEntry = {
  id: string
  title: string
  createdAt: number
  updatedAt: number
}

export type NotebookFile = NotebookIndexEntry & {
  snapshot: unknown | null
  yjsUpdate: string | null
}

export type PdfCommentFile = {
  pdfPath: string
  updatedAt: number
  comments: unknown[]
}

export type PdfAnnotationFile = {
  pdfPath: string
  updatedAt: number
  annotations: Record<number, unknown[]>
  highlights: Record<number, unknown[]>
}

export type LocalFolderEntry = {
  name: string
  path: string
  type: 'file' | 'folder'
  id?: string
  title?: string
  createdAt?: number
  updatedAt?: number
  children?: LocalFolderEntry[]
}

export type DrawFile = {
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

export type PptDeckFile = {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  deckData: unknown
}
