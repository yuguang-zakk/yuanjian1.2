import { useState, useCallback, useRef } from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { pdfjs } from 'react-pdf'
import { PAGE_GAP_NATIVE } from '@/utils/constants'

// Configure PDF.js worker using Vite's ?url import for reliable asset resolution
// This works in both development (localhost) and production (file://) in Electron
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.js?url'
pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

interface PageDimensions {
  width: number
  height: number
}

// Per-page native metrics and cumulative native top (at scale = 1)
export interface PageOffset {
  pageIndex: number
  nativeTop: number // cumulative sum at scale=1 including PAGE_GAP_NATIVE between pages
  nativeHeight: number
  nativeWidth: number
}

interface PageInfo {
  index: number
  width: number
  height: number
}

function buildRegistry(
  totalPages: number,
  infos: Map<number, PageInfo>,
  fallbackWidth: number,
  fallbackHeight: number
): PageOffset[] {
  const registry: PageOffset[] = []
  let accTop = 0
  for (let pageIndex = 0; pageIndex < totalPages; pageIndex += 1) {
    const info = infos.get(pageIndex)
    const nativeWidth = info?.width ?? fallbackWidth
    const nativeHeight = info?.height ?? fallbackHeight
    registry.push({
      pageIndex,
      nativeTop: accTop,
      nativeHeight,
      nativeWidth
    })
    accTop += nativeHeight + PAGE_GAP_NATIVE
  }
  return registry
}

interface UsePDFDocumentReturn {
  pdfDocument: PDFDocumentProxy | null
  numPages: number
  pageDimensions: PageDimensions | null
  pageRegistry: PageOffset[] | null
  filePath: string | null
  isLoading: boolean
  error: Error | null
  loadPDF: (file: File | string | ArrayBuffer) => Promise<void>
  closePDF: () => void
  /** Get a PDFPageProxy for direct rendering (used by tile system) */
  getPageProxy: (pageIndex: number) => Promise<import('pdfjs-dist').PDFPageProxy>
}

export function usePDFDocument(): UsePDFDocumentReturn {
  const [pdfDocument, setPdfDocument] = useState<PDFDocumentProxy | null>(null)
  const [numPages, setNumPages] = useState(0)
  const [pageDimensions, setPageDimensions] = useState<PageDimensions | null>(null)
  const [pageRegistry, setPageRegistry] = useState<PageOffset[] | null>(null)
  const [filePath, setFilePath] = useState<string | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<Error | null>(null)
  const loadSessionRef = useRef(0)
  const activeLoadingTaskRef = useRef<ReturnType<typeof pdfjs.getDocument> | null>(null)
  const activeDocumentRef = useRef<PDFDocumentProxy | null>(null)

  const loadPDF = useCallback(async (file: File | string | ArrayBuffer) => {
    const sessionId = loadSessionRef.current + 1
    loadSessionRef.current = sessionId
    const isStale = () => loadSessionRef.current !== sessionId

    setIsLoading(true)
    setError(null)
    setPdfDocument(null)
    setNumPages(0)
    setPageDimensions(null)
    setPageRegistry(null)

    try {
      // Cancel in-flight loading from previous sessions.
      const previousTask = activeLoadingTaskRef.current
      if (previousTask) {
        try {
          previousTask.destroy()
        } catch {
          // Ignore cancellation errors.
        }
        activeLoadingTaskRef.current = null
      }

      // Explicitly destroy previous document to avoid retaining old page caches.
      const previousDoc = activeDocumentRef.current
      if (previousDoc) {
        activeDocumentRef.current = null
        try {
          await previousDoc.destroy()
        } catch {
          // Ignore destroy errors; continue loading next document.
        }
      }
      if (isStale()) return

      let data: ArrayBuffer | string

      if (typeof file === 'string') {
        // File path - read via Electron IPC
        setFilePath(file)
        const base64Data = await window.api.readFile(file)
        // Decode base64 to binary ArrayBuffer
        const binaryString = atob(base64Data)
        const bytes = new Uint8Array(binaryString.length)
        for (let i = 0; i < binaryString.length; i++) {
          bytes[i] = binaryString.charCodeAt(i)
        }
        data = bytes.buffer
      } else if (file instanceof File) {
        // File object
        setFilePath(file.name)
        data = await file.arrayBuffer()
      } else {
        // ArrayBuffer
        setFilePath(null)
        data = file
      }

      const loadingTask = pdfjs.getDocument({ data })
      activeLoadingTaskRef.current = loadingTask
      const doc = await loadingTask.promise
      if (isStale()) {
        await doc.destroy()
        return
      }
      activeLoadingTaskRef.current = null
      activeDocumentRef.current = doc

      if (doc.numPages <= 0) {
        setPdfDocument(doc)
        setNumPages(0)
        setPageRegistry([])
        return
      }

      // Build full page registry before interaction-sensitive flows (zoom/anchor math).
      // This is more robust for strict continuity checks than partial registry hydration.
      const infos = new Map<number, PageInfo>()
      const pagePromises: Promise<PageInfo>[] = []
      for (let page = 1; page <= doc.numPages; page += 1) {
        pagePromises.push(
          doc.getPage(page).then(pdfPage => {
            const vp = pdfPage.getViewport({ scale: 1 })
            return { index: page - 1, width: vp.width, height: vp.height }
          })
        )
      }
      const allPages = await Promise.all(pagePromises)
      if (isStale()) return
      for (const info of allPages) {
        infos.set(info.index, info)
      }

      const firstInfo = infos.get(0) ?? allPages[0]
      const fallbackWidth = firstInfo?.width ?? 1
      const fallbackHeight = firstInfo?.height ?? 1
      setPageDimensions(firstInfo ? { width: firstInfo.width, height: firstInfo.height } : null)
      setPageRegistry(buildRegistry(doc.numPages, infos, fallbackWidth, fallbackHeight))
      setNumPages(doc.numPages)
      setPdfDocument(doc)
    } catch (err) {
      console.error('Failed to load PDF:', err)
      if (!isStale()) {
        activeLoadingTaskRef.current = null
        activeDocumentRef.current = null
        setError(err instanceof Error ? err : new Error('Failed to load PDF'))
        setPdfDocument(null)
        setNumPages(0)
        setPageDimensions(null)
        setPageRegistry(null)
      }
    } finally {
      if (!isStale()) {
        setIsLoading(false)
      }
    }
  }, [])

  const closePDF = useCallback(() => {
    loadSessionRef.current += 1
    const task = activeLoadingTaskRef.current
    if (task) {
      try {
        task.destroy()
      } catch {
        // Ignore cancellation errors.
      }
      activeLoadingTaskRef.current = null
    }
    const doc = activeDocumentRef.current ?? pdfDocument
    activeDocumentRef.current = null
    if (doc) {
      void doc.destroy().catch(() => {
        // Ignore destroy errors on explicit close.
      })
    }
    setPdfDocument(null)
    setNumPages(0)
    setPageDimensions(null)
    setPageRegistry(null)
    setFilePath(null)
    setError(null)
  }, [pdfDocument])

  // Get a PDFPageProxy for direct rendering (used by tile system)
  const getPageProxy = useCallback(async (pageIndex: number) => {
    if (!pdfDocument) {
      throw new Error('PDF document not loaded')
    }
    // pdf.js uses 1-based page numbers
    return pdfDocument.getPage(pageIndex + 1)
  }, [pdfDocument])

  return {
    pdfDocument,
    numPages,
    pageDimensions,
    pageRegistry,
    filePath,
    isLoading,
    error,
    loadPDF,
    closePDF,
    getPageProxy
  }
}
