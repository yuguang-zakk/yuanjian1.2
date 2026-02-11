import React, { useCallback, useEffect, useMemo, useState } from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { pdfjs } from 'react-pdf'
import {
  ArrowLeft,
  X,
  Share2,
  Bookmark,
  Download,
  ExternalLink,
  Mic,
  GitBranch,
  Highlighter,
  Languages,
  Eye,
  StickyNote,
  Plus,
  FolderOpen
} from 'lucide-react'

import workerUrl from 'pdfjs-dist/build/pdf.worker.min.js?url'
import type { PdfComment } from '@/types'
import type { HighlightRect } from '@/utils/coordinateTransform'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

export type WorkspaceContextView =
  | 'landing'
  | 'calendar'
  | 'graph'
  | 'annotator'
  | 'notebook'
  | 'draw'
  | 'doc'
  | 'ppt'

export type WorkspaceEntityView = Exclude<WorkspaceContextView, 'landing' | 'calendar' | 'graph'>

export type WorkspaceLinkedNote = {
  noteId: string
  noteTitle: string
  linkedAt: number
  updatedAt: number
  type?: 'summary' | 'mindmap' | 'draw' | 'notebook' | 'translation'
  missing?: boolean
}

interface WorkspacePanelProps {
  isOpen: boolean
  width: number
  isResizing: boolean
  onStartResize: (event: React.MouseEvent<HTMLDivElement>) => void
  onClose?: () => void
  children?: React.ReactNode
  contextView?: WorkspaceContextView
  notebookSaveState?: 'idle' | 'saving' | 'saved' | 'error'
  notebookSavedAt?: number | null
  notebookTitle?: string
  notebookWordCount?: number
  notebookCharCount?: number
  notebookBookmarked?: boolean
  pptTitle?: string
  pptSlideCount?: number
  pptPageWidth?: number
  pptPageHeight?: number
  pptSaveState?: 'idle' | 'saving' | 'saved' | 'error'
  pptSavedAt?: number | null
  workspaceContentView?: WorkspaceEntityView | null
  workspaceToolSaveState?: 'idle' | 'saving' | 'saved' | 'error'
  workspaceToolSavedAt?: number | null
  workspaceNotice?: string
  workspaceLinkedNotes?: WorkspaceLinkedNote[]
  workspacePdfPath?: string | null
  onCreateWorkspaceNote?: () => void
  onSelectWorkspaceNote?: () => void
  onOpenLinkedNoteInPanel?: (noteId: string) => void
  onReturnHome?: () => void
  onOpenWorkspaceInNewTab?: () => void
  onNotebookShare?: () => void
  onNotebookBookmark?: () => void
  onNotebookExport?: () => void
  onPptExport?: () => void
}

interface ToolCardProps {
  icon: React.ReactNode
  label: string
  badge?: string
}

type AnnotatorViewMode = 'thumbnails' | 'toc' | 'highlights' | 'contact-sheet'

type OutlineEntry = {
  key: string
  title: string
  pageNumber: number
  level: number
}

type HighlightSummary = {
  id: string
  pageNumber: number
  label: string
  kind: 'comment' | 'highlight'
  color: string
}

type PdfOutlineNode = {
  title?: string | null
  dest?: unknown
  items?: PdfOutlineNode[]
}

const ANNOTATOR_VIEW_OPTIONS: { id: AnnotatorViewMode; label: string }[] = [
  { id: 'thumbnails', label: 'Thumbnails' },
  { id: 'toc', label: 'TOC' },
  { id: 'highlights', label: 'Highlights & Notes' },
  { id: 'contact-sheet', label: 'Contact Sheet' }
]

const ToolCard: React.FC<ToolCardProps> = ({ icon, label, badge = 'Soon' }) => (
  <div className="workspace-feature-card passive" aria-label={`${label} (${badge})`}>
    <div className="workspace-feature-icon">{icon}</div>
    <span className="workspace-feature-label">{label}</span>
    <span className="workspace-feature-badge">{badge}</span>
  </div>
)

const decodeBase64ToBuffer = (base64Data: string): ArrayBuffer => {
  const binaryString = atob(base64Data)
  const bytes = new Uint8Array(binaryString.length)
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i)
  }
  return bytes.buffer
}

const clampPage = (page: number, totalPages: number): number => {
  if (totalPages <= 0) return 1
  return Math.min(Math.max(Math.round(page), 1), totalPages)
}

const resolveOutlinePageNumber = async (
  doc: PDFDocumentProxy,
  destValue: unknown
): Promise<number | null> => {
  try {
    let destination = destValue
    if (typeof destination === 'string') {
      destination = await doc.getDestination(destination)
    }
    if (!Array.isArray(destination) || destination.length === 0) return null
    const ref = destination[0]
    if (!ref || typeof ref !== 'object') return null
    const pageIndex = await doc.getPageIndex(ref as Parameters<PDFDocumentProxy['getPageIndex']>[0])
    return pageIndex + 1
  } catch {
    return null
  }
}

const flattenOutline = async (
  doc: PDFDocumentProxy,
  nodes: PdfOutlineNode[],
  level = 0,
  acc: OutlineEntry[] = []
): Promise<OutlineEntry[]> => {
  for (const node of nodes) {
    const pageNumber = (await resolveOutlinePageNumber(doc, node.dest)) ?? 1
    const title = (node.title ?? '').trim() || `Section ${acc.length + 1}`
    acc.push({
      key: `${level}-${acc.length}`,
      title,
      pageNumber,
      level
    })
    if (Array.isArray(node.items) && node.items.length > 0) {
      await flattenOutline(doc, node.items, level + 1, acc)
    }
  }
  return acc
}

const buildHighlightSummary = (
  comments: PdfComment[],
  highlightsRecord: Record<number, HighlightRect[]>
): HighlightSummary[] => {
  const commentItems: HighlightSummary[] = comments.map(comment => ({
    id: `comment-${comment.id}`,
    pageNumber: comment.pageNumber,
    label: (comment.selectedText || comment.text || 'Comment').trim() || 'Comment',
    kind: 'comment',
    color: comment.annotationStyle?.color ?? '#4F46E5'
  }))

  const groupMap = new Map<string, { pageNumber: number; color: string; count: number }>()
  Object.entries(highlightsRecord).forEach(([pageKey, rects]) => {
    const pageNumber = Number(pageKey)
    rects.forEach((rect, index) => {
      const key = rect.groupId || `${pageKey}-${index}`
      const current = groupMap.get(key)
      if (current) {
        current.count += 1
      } else {
        groupMap.set(key, {
          pageNumber,
          color: rect.color ?? '#FFD54F',
          count: 1
        })
      }
    })
  })

  const highlightItems: HighlightSummary[] = Array.from(groupMap.entries()).map(([groupId, value]) => ({
    id: `highlight-${groupId}`,
    pageNumber: value.pageNumber,
    label: value.count > 1 ? `Highlight (${value.count} marks)` : 'Highlight',
    kind: 'highlight',
    color: value.color
  }))

  return [...commentItems, ...highlightItems].sort((a, b) => a.pageNumber - b.pageNumber)
}

export const WorkspacePanel: React.FC<WorkspacePanelProps> = ({
  isOpen,
  width,
  isResizing,
  onStartResize,
  onClose,
  children,
  contextView = 'landing',
  notebookSaveState = 'idle',
  notebookSavedAt = null,
  notebookTitle = '',
  notebookWordCount = 0,
  notebookCharCount = 0,
  notebookBookmarked = false,
  pptTitle = '',
  pptSlideCount = 0,
  pptPageWidth = 0,
  pptPageHeight = 0,
  pptSaveState = 'idle',
  pptSavedAt = null,
  workspaceContentView = null,
  workspaceToolSaveState = 'idle',
  workspaceToolSavedAt = null,
  workspaceNotice = '',
  workspaceLinkedNotes = [],
  workspacePdfPath = null,
  onCreateWorkspaceNote,
  onSelectWorkspaceNote,
  onOpenLinkedNoteInPanel,
  onReturnHome,
  onOpenWorkspaceInNewTab,
  onNotebookShare,
  onNotebookBookmark,
  onNotebookExport,
  onPptExport
}) => {
  const [annotatorViewMode, setAnnotatorViewMode] = useState<AnnotatorViewMode>('thumbnails')
  const [isViewInspectorOpen, setIsViewInspectorOpen] = useState(false)
  const [totalPages, setTotalPages] = useState(0)
  const [activePdfPage, setActivePdfPage] = useState(1)
  const [thumbsByPage, setThumbsByPage] = useState<Record<number, string>>({})
  const [outlineEntries, setOutlineEntries] = useState<OutlineEntry[]>([])
  const [highlightSummary, setHighlightSummary] = useState<HighlightSummary[]>([])
  const [isInspectorLoading, setIsInspectorLoading] = useState(false)

  useEffect(() => {
    if (contextView !== 'annotator') {
      setIsViewInspectorOpen(false)
      setAnnotatorViewMode('thumbnails')
      setTotalPages(0)
      setActivePdfPage(1)
      setThumbsByPage({})
      setOutlineEntries([])
      setHighlightSummary([])
    }
  }, [contextView])

  useEffect(() => {
    if (contextView !== 'annotator') return
    setTotalPages(0)
    setActivePdfPage(1)
    setThumbsByPage({})
    setOutlineEntries([])
    setHighlightSummary([])
  }, [contextView, workspacePdfPath])

  useEffect(() => {
    if (contextView !== 'annotator' || !workspacePdfPath || !isViewInspectorOpen) return
    let active = true

    const loadPanelData = async () => {
      setIsInspectorLoading(true)
      try {
        const [comments, annotationData, base64Data] = await Promise.all([
          window.api.pdfCommentsRead(workspacePdfPath).catch(() => [] as PdfComment[]),
          window.api.pdfAnnotationsRead(workspacePdfPath).catch(
            () => ({ annotations: {}, highlights: {} }) as { annotations: Record<number, unknown[]>; highlights: Record<number, HighlightRect[]> }
          ),
          window.api.readFile(workspacePdfPath)
        ])

        if (!active) return
        const summaries = buildHighlightSummary(
          Array.isArray(comments) ? comments : [],
          annotationData.highlights ?? {}
        )
        setHighlightSummary(summaries)

        const data = decodeBase64ToBuffer(base64Data)
        const loadingTask = pdfjs.getDocument({ data })
        const doc = await loadingTask.promise
        if (!active) {
          await doc.destroy()
          return
        }

        setTotalPages(doc.numPages)
        setActivePdfPage(prev => clampPage(prev, doc.numPages))

        const outline = await doc.getOutline()
        if (active) {
          const flattened = await flattenOutline(doc, (outline ?? []) as PdfOutlineNode[])
          setOutlineEntries(flattened)
        }

        const dpr = window.devicePixelRatio || 1
        const pendingThumbs: Record<number, string> = {}
        for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber++) {
          if (!active) break
          const page = await doc.getPage(pageNumber)
          const baseViewport = page.getViewport({ scale: 1 })
          const targetWidth = 150
          const scale = targetWidth / Math.max(1, baseViewport.width)
          const viewport = page.getViewport({ scale })

          const canvas = document.createElement('canvas')
          const ctx = canvas.getContext('2d')
          if (!ctx) continue

          canvas.width = Math.max(1, Math.floor(viewport.width * dpr))
          canvas.height = Math.max(1, Math.floor(viewport.height * dpr))
          canvas.style.width = `${Math.max(1, Math.floor(viewport.width))}px`
          canvas.style.height = `${Math.max(1, Math.floor(viewport.height))}px`
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
          ctx.fillStyle = '#FFFFFF'
          ctx.fillRect(0, 0, viewport.width, viewport.height)

          await page.render({ canvasContext: ctx, viewport }).promise
          pendingThumbs[pageNumber] = canvas.toDataURL('image/jpeg', 0.72)

          if (pageNumber % 5 === 0 || pageNumber === doc.numPages) {
            if (!active) break
            setThumbsByPage(prev => ({ ...prev, ...pendingThumbs }))
          }
        }

        await doc.destroy()
      } catch (error) {
        console.error('Failed to load workspace PDF inspector data:', error)
      } finally {
        if (active) setIsInspectorLoading(false)
      }
    }

    void loadPanelData()
    return () => {
      active = false
    }
  }, [contextView, isViewInspectorOpen, workspacePdfPath])

  useEffect(() => {
    if (contextView !== 'annotator') return
    const handlePageChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ page?: number; path?: string }>).detail
      if (!detail || typeof detail.page !== 'number') return
      if (workspacePdfPath && detail.path && detail.path !== workspacePdfPath) return
      setActivePdfPage(clampPage(detail.page, totalPages))
    }
    window.addEventListener('pdfviewer:page-changed', handlePageChanged as EventListener)
    return () => {
      window.removeEventListener('pdfviewer:page-changed', handlePageChanged as EventListener)
    }
  }, [contextView, totalPages, workspacePdfPath])

  const hasContent = React.Children.count(children) > 0

  const getLinkedTypeLabel = (type: WorkspaceLinkedNote['type']) => {
    if (type === 'summary') return 'summary'
    if (type === 'mindmap') return 'mindmap'
    if (type === 'draw') return 'draw'
    if (type === 'translation') return 'translation'
    return 'notebook'
  }

  const requestPageNavigation = useCallback(
    (pageNumber: number) => {
      if (!window) return
      const targetPage = clampPage(pageNumber, totalPages)
      setActivePdfPage(targetPage)
      window.dispatchEvent(
        new CustomEvent('pdfviewer:navigate-to-page', {
          detail: {
            page: targetPage,
            path: workspacePdfPath ?? undefined
          }
        })
      )
    },
    [totalPages, workspacePdfPath]
  )

  const renderNotebookPanel = () => {
    const label =
      notebookSaveState === 'saving'
        ? 'Saving...'
        : notebookSaveState === 'error'
          ? 'Save failed'
          : notebookSaveState === 'saved'
            ? 'Saved'
            : 'Idle'
    const timeLabel =
      notebookSavedAt && notebookSaveState === 'saved'
        ? new Date(notebookSavedAt).toLocaleTimeString([], {
            hour: 'numeric',
            minute: '2-digit'
          })
        : null

    return (
      <div className="workspace-home">
        <div className="workspace-doc-info">
          <div className="workspace-doc-title">{notebookTitle || 'Untitled'}</div>
          <div className="workspace-doc-meta">
            {notebookWordCount} words · {notebookCharCount} chars
            {notebookSavedAt
              ? ` · Edited ${new Date(notebookSavedAt).toLocaleTimeString([], {
                  hour: 'numeric',
                  minute: '2-digit'
                })}`
              : ''}
          </div>
        </div>
        <div className={`workspace-save-status ${notebookSaveState}`}>
          <span className="workspace-save-label">{label}</span>
          {timeLabel && <span className="workspace-save-time">{timeLabel}</span>}
        </div>
      </div>
    )
  }

  const renderPptPanel = () => {
    const label =
      pptSaveState === 'saving'
        ? 'Saving...'
        : pptSaveState === 'error'
          ? 'Save failed'
          : pptSaveState === 'saved'
            ? 'Saved'
            : 'Idle'
    const timeLabel =
      pptSavedAt && pptSaveState === 'saved'
        ? new Date(pptSavedAt).toLocaleTimeString([], {
            hour: 'numeric',
            minute: '2-digit'
          })
        : null

    return (
      <div className="workspace-home">
        <div className="workspace-doc-info">
          <div className="workspace-doc-title">{pptTitle || 'Untitled Presentation'}</div>
          <div className="workspace-doc-meta">
            {pptSlideCount} pages · {pptPageWidth && pptPageHeight ? `${pptPageWidth}x${pptPageHeight}px` : '-'}
          </div>
        </div>
        <div className={`workspace-save-status ${pptSaveState}`}>
          <span className="workspace-save-label">{label}</span>
          {timeLabel && <span className="workspace-save-time">{timeLabel}</span>}
        </div>
        {onPptExport && (
          <button className="workspace-suggestion-item" onClick={onPptExport} type="button">
            Export to .pptx
          </button>
        )}
      </div>
    )
  }

  const renderDocPanel = () => (
    <div className="workspace-home">
      <div className="workspace-home-subtitle">DOC workspace</div>
    </div>
  )

  const renderDrawPanel = () => (
    <div className="workspace-home">
      <div className="workspace-home-subtitle">Draw workspace</div>
    </div>
  )

  const pages = useMemo(
    () => Array.from({ length: totalPages }, (_, index) => index + 1),
    [totalPages]
  )

  const renderThumbnailPane = (contactSheet: boolean) => {
    if (!workspacePdfPath) {
      return <div className="workspace-pdf-empty">Open a PDF in the main viewer first.</div>
    }
    if (totalPages === 0 && !isInspectorLoading) {
      return <div className="workspace-pdf-empty">No pages detected for this PDF.</div>
    }
    return (
      <div className={contactSheet ? 'workspace-contact-grid' : 'workspace-thumb-list'}>
        {pages.map(pageNumber => {
          const selected = pageNumber === activePdfPage
          return (
            <button
              key={pageNumber}
              type="button"
              className={`workspace-thumb-item ${selected ? 'active' : ''} ${contactSheet ? 'contact' : ''}`}
              onClick={() => requestPageNavigation(pageNumber)}
              aria-label={`Go to page ${pageNumber}`}
            >
              <div className="workspace-thumb-preview">
                {thumbsByPage[pageNumber] ? (
                  <img src={thumbsByPage[pageNumber]} alt={`Page ${pageNumber}`} draggable={false} />
                ) : (
                  <div className="workspace-thumb-skeleton">Page {pageNumber}</div>
                )}
              </div>
              <span className="workspace-thumb-page">{pageNumber}</span>
            </button>
          )
        })}
      </div>
    )
  }

  const renderTocPane = () => {
    if (!workspacePdfPath) {
      return <div className="workspace-pdf-empty">Open a PDF in the main viewer first.</div>
    }
    if (outlineEntries.length === 0) {
      return <div className="workspace-pdf-empty">This PDF has no table of contents.</div>
    }
    return (
      <div className="workspace-toc-list">
        {outlineEntries.map(item => (
          <button
            key={item.key}
            type="button"
            className="workspace-toc-item"
            onClick={() => requestPageNavigation(item.pageNumber)}
            style={{ paddingLeft: `${12 + item.level * 14}px` }}
            title={`Page ${item.pageNumber}`}
          >
            <span className="workspace-toc-title">{item.title}</span>
            <span className="workspace-toc-page">{item.pageNumber}</span>
          </button>
        ))}
      </div>
    )
  }

  const renderHighlightsPane = () => {
    const hasLinked = workspaceLinkedNotes.length > 0
    const hasSummary = highlightSummary.length > 0

    if (!hasSummary && !hasLinked) {
      return <div className="workspace-pdf-empty">No highlights, comments, or linked notes yet.</div>
    }

    return (
      <div className="workspace-highlights-pane">
        {hasSummary && (
          <div className="workspace-highlight-list">
            {highlightSummary.map(item => (
              <button
                key={item.id}
                type="button"
                className="workspace-highlight-item"
                onClick={() => requestPageNavigation(item.pageNumber)}
              >
                <span className="workspace-highlight-dot" style={{ backgroundColor: item.color }} />
                <span className="workspace-highlight-label">{item.label}</span>
                <span className="workspace-highlight-meta">P{item.pageNumber}</span>
              </button>
            ))}
          </div>
        )}
        {hasLinked && (
          <div className="workspace-linked-section compact">
            <div className="workspace-linked-list">
              {workspaceLinkedNotes.map(note => (
                <button
                  key={note.noteId}
                  type="button"
                  className={`workspace-linked-item ${note.missing ? 'missing' : ''}`}
                  onClick={() => onOpenLinkedNoteInPanel?.(note.noteId)}
                  title={
                    note.missing
                      ? 'This note is missing from localfolder'
                      : 'Open this linked file in the workspace panel'
                  }
                >
                  <span className="workspace-linked-title">{note.noteTitle || 'Untitled note'}</span>
                  <span className="workspace-linked-meta">{getLinkedTypeLabel(note.type)}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    )
  }

  const renderPdfInspectorPane = () => {
    if (isInspectorLoading && totalPages === 0) {
      return <div className="workspace-pdf-loading">Loading PDF navigator...</div>
    }
    if (annotatorViewMode === 'thumbnails') {
      return renderThumbnailPane(false)
    }
    if (annotatorViewMode === 'toc') {
      return renderTocPane()
    }
    if (annotatorViewMode === 'highlights') {
      return renderHighlightsPane()
    }
    return renderThumbnailPane(true)
  }

  const renderAnnotatorPanel = () => {
    const hasLinked = workspaceLinkedNotes.length > 0
    if (isViewInspectorOpen) {
      return (
        <div className="workspace-home workspace-home-view-mode">
          <div className="workspace-pdf-inspector workspace-pdf-inspector-full">
            <div className="workspace-pdf-inspector-header">
              <button
                type="button"
                className="workspace-pdf-return-btn"
                onClick={() => setIsViewInspectorOpen(false)}
                aria-label="Return to workspace panel"
                title="Return to workspace panel"
              >
                <ArrowLeft size={14} />
                <span>Back to Workspace</span>
              </button>
              <span className="workspace-pdf-inspector-title">PDF Navigator</span>
            </div>
            <div className="workspace-pdf-mode-tabs">
              {ANNOTATOR_VIEW_OPTIONS.map(option => (
                <button
                  key={option.id}
                  type="button"
                  className={`workspace-pdf-mode-tab ${annotatorViewMode === option.id ? 'active' : ''}`}
                  onClick={() => setAnnotatorViewMode(option.id)}
                >
                  {option.label}
                </button>
              ))}
            </div>
            <div className="workspace-pdf-pane">{renderPdfInspectorPane()}</div>
          </div>
        </div>
      )
    }

    return (
      <div className="workspace-home">
        <div className="workspace-feature-grid workspace-feature-grid-tools">
          <ToolCard icon={<Mic size={18} />} label="Voice Summary" />
          <ToolCard icon={<GitBranch size={18} />} label="Mind Maps" />

          <div className="workspace-feature-card workspace-note-tool-card">
            <div className="workspace-feature-icon">
              <StickyNote size={18} />
            </div>
            <span className="workspace-feature-label">Notebook</span>
            <div className="workspace-note-tool-actions">
              <button
                type="button"
                className="workspace-note-tool-btn"
                title="Open new note"
                aria-label="Open new note"
                onClick={onCreateWorkspaceNote}
              >
                <Plus size={14} />
              </button>
              <button
                type="button"
                className="workspace-note-tool-btn"
                title="Open note from folder"
                aria-label="Open note from folder"
                onClick={onSelectWorkspaceNote}
              >
                <FolderOpen size={14} />
              </button>
            </div>
          </div>

          <ToolCard icon={<Highlighter size={18} />} label="Handwritten Note" />
          <ToolCard icon={<Languages size={18} />} label="Traslation" />
          <button
            type="button"
            className="workspace-feature-card workspace-view-tool-card"
            onClick={() => {
              setIsViewInspectorOpen(true)
              setAnnotatorViewMode('thumbnails')
            }}
            title="Open thumbnail navigator"
            aria-label="Open view navigator"
          >
            <div className="workspace-feature-icon">
              <Eye size={18} />
            </div>
            <span className="workspace-feature-label">View</span>
            <span className="workspace-feature-badge">Preview</span>
          </button>
        </div>

        <div className="workspace-home-divider" />

        <div className="workspace-linked-section">
          {hasLinked ? (
            <div className="workspace-linked-list">
              {workspaceLinkedNotes.map(note => (
                <button
                  key={note.noteId}
                  type="button"
                  className={`workspace-linked-item ${note.missing ? 'missing' : ''}`}
                  onClick={() => onOpenLinkedNoteInPanel?.(note.noteId)}
                  title={
                    note.missing
                      ? 'This note is missing from localfolder'
                      : 'Open this linked file in the workspace panel'
                  }
                >
                  <span className="workspace-linked-title">{note.noteTitle || 'Untitled note'}</span>
                  <span className="workspace-linked-meta">{getLinkedTypeLabel(note.type)}</span>
                </button>
              ))}
            </div>
          ) : (
            <div className="workspace-linked-empty">Linked notes for this PDF will appear here.</div>
          )}
        </div>
        <div className="workspace-message-input">
          <span className="workspace-message-placeholder">Ask AI about this PDF and notes...</span>
        </div>
      </div>
    )
  }

  const renderContextPanel = () => {
    if (contextView === 'notebook') return renderNotebookPanel()
    if (contextView === 'doc') return renderDocPanel()
    if (contextView === 'draw') return renderDrawPanel()
    if (contextView === 'ppt') return renderPptPanel()
    if (contextView === 'annotator') return renderAnnotatorPanel()
    return (
      <div className="workspace-home">
        <div className="workspace-home-subtitle">Workspace</div>
      </div>
    )
  }

  const showNotebookTools = contextView === 'notebook' && !hasContent
  const shouldShowWorkspaceSaveBadge =
    hasContent &&
    (workspaceContentView === 'notebook' || workspaceContentView === 'ppt') &&
    (workspaceToolSaveState === 'saving' ||
      workspaceToolSaveState === 'saved' ||
      workspaceToolSaveState === 'error')
  const workspaceSaveLabel =
    workspaceToolSaveState === 'saving'
      ? 'Saving...'
      : workspaceToolSaveState === 'error'
        ? 'Save failed'
        : workspaceToolSaveState === 'saved'
          ? 'All changes saved'
          : ''
  const workspaceSaveTimeLabel =
    workspaceToolSaveState === 'saved' && workspaceToolSavedAt
      ? new Date(workspaceToolSavedAt).toLocaleTimeString([], {
          hour: 'numeric',
          minute: '2-digit'
        })
      : null

  if (!isOpen) return null

  return (
    <>
      <div
        className={`workspace-divider ${isResizing ? 'resizing' : ''}`}
        onMouseDown={onStartResize}
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize workspace panel"
      />
      <aside className="workspace-panel" style={{ width }}>
        <div className={`workspace-container ${hasContent ? 'has-content' : ''}`}>
          <div className="workspace-header">
            <div className="workspace-header-left">
              {hasContent && (
                <button
                  className="workspace-return-btn"
                  type="button"
                  onClick={onReturnHome}
                  aria-label="Return to workspace home"
                >
                  <ArrowLeft size={15} />
                  <span>Return</span>
                </button>
              )}
              <span className="workspace-header-title">
                {contextView === 'notebook'
                  ? 'Notebook'
                  : contextView === 'doc'
                    ? 'DOC'
                    : contextView === 'draw'
                      ? 'Draw'
                      : contextView === 'ppt'
                        ? 'PPT'
                        : contextView === 'annotator'
                          ? 'Annotator'
                          : 'Workspace'}
              </span>
              {workspaceNotice && <span className="workspace-header-notice">{workspaceNotice}</span>}
            </div>
            <div className="workspace-header-tools">
              {shouldShowWorkspaceSaveBadge && (
                <span className={`workspace-header-save ${workspaceToolSaveState}`}>
                  <span className="workspace-header-save-label">{workspaceSaveLabel}</span>
                  {workspaceSaveTimeLabel && (
                    <span className="workspace-header-save-time">{workspaceSaveTimeLabel}</span>
                  )}
                </span>
              )}
              {showNotebookTools && (
                <>
                  <button
                    className="workspace-tool-btn"
                    onClick={onNotebookShare}
                    title="Share"
                    aria-label="Share"
                    type="button"
                  >
                    <Share2 size={16} />
                  </button>
                  <button
                    className={`workspace-tool-btn ${notebookBookmarked ? 'active' : ''}`}
                    onClick={onNotebookBookmark}
                    title={notebookBookmarked ? 'Remove bookmark' : 'Bookmark'}
                    aria-label="Bookmark"
                    type="button"
                  >
                    <Bookmark size={16} />
                  </button>
                  <button
                    className="workspace-tool-btn"
                    onClick={onNotebookExport}
                    title="Export"
                    aria-label="Export"
                    type="button"
                  >
                    <Download size={16} />
                  </button>
                </>
              )}
              {hasContent && (
                <button
                  className="workspace-tool-btn"
                  onClick={onOpenWorkspaceInNewTab}
                  aria-label="Open in new tab"
                  title="Open in new tab"
                  type="button"
                >
                  <ExternalLink size={16} />
                </button>
              )}
              <button
                className="workspace-tool-btn"
                onClick={onClose}
                aria-label="Close workspace"
                title="Close workspace"
                type="button"
              >
                <X size={16} />
              </button>
            </div>
          </div>

          {hasContent ? <div className="workspace-content-area with-content">{children}</div> : renderContextPanel()}
        </div>
      </aside>
    </>
  )
}
