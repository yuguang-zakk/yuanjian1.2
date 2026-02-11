import { useState, useCallback, useEffect, useRef } from 'react'

export interface UseWorkspacePanelReturn {
  isWorkspaceOpen: boolean
  workspaceWidth: number
  isResizing: boolean
  contentAreaRef: React.RefObject<HTMLDivElement>
  setIsWorkspaceOpen: React.Dispatch<React.SetStateAction<boolean>>
  toggleWorkspace: () => void
  startResize: (event: React.MouseEvent<HTMLDivElement>) => void
}

const MIN_WORKSPACE_WIDTH = 260
const DEFAULT_WORKSPACE_WIDTH = 300
const WORKSPACE_OPEN_STORAGE_KEY = 'pdfviewer.workspaceOpen'
const WORKSPACE_WIDTH_STORAGE_KEY = 'pdfviewer.workspaceWidth'

function readStoredBoolean(key: string, fallback: boolean): boolean {
  try {
    const raw = window.localStorage.getItem(key)
    if (raw == null) return fallback
    return raw === 'true'
  } catch {
    return fallback
  }
}

function readStoredWidth(key: string, fallback: number): number {
  try {
    const raw = window.localStorage.getItem(key)
    if (!raw) return fallback
    const parsed = Number(raw)
    if (!Number.isFinite(parsed)) return fallback
    return Math.max(MIN_WORKSPACE_WIDTH, Math.round(parsed))
  } catch {
    return fallback
  }
}

export function useWorkspacePanel(): UseWorkspacePanelReturn {
  const [isWorkspaceOpen, setIsWorkspaceOpen] = useState(() =>
    readStoredBoolean(WORKSPACE_OPEN_STORAGE_KEY, false)
  )
  const [workspaceWidth, setWorkspaceWidth] = useState(() =>
    readStoredWidth(WORKSPACE_WIDTH_STORAGE_KEY, DEFAULT_WORKSPACE_WIDTH)
  )
  const [isResizing, setIsResizing] = useState(false)
  const contentAreaRef = useRef<HTMLDivElement>(null)
  const isResizingRef = useRef(false)

  const handleResize = useCallback((event: MouseEvent) => {
    if (!isResizingRef.current || !contentAreaRef.current) return
    const rect = contentAreaRef.current.getBoundingClientRect()
    const newWidth = rect.right - event.clientX
    const maxWidth = Math.max(MIN_WORKSPACE_WIDTH, Math.floor(rect.width * 0.55))
    const nextWidth = Math.min(Math.max(newWidth, MIN_WORKSPACE_WIDTH), maxWidth)
    setWorkspaceWidth(nextWidth)
  }, [])

  const stopResize = useCallback(() => {
    if (!isResizingRef.current) return
    isResizingRef.current = false
    setIsResizing(false)
    document.body.style.cursor = ''
    document.body.style.userSelect = ''
    window.removeEventListener('mousemove', handleResize)
    window.removeEventListener('mouseup', stopResize)
  }, [handleResize])

  const startResize = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      event.preventDefault()
      if (!contentAreaRef.current) return
      isResizingRef.current = true
      setIsResizing(true)
      document.body.style.cursor = 'col-resize'
      document.body.style.userSelect = 'none'
      window.addEventListener('mousemove', handleResize)
      window.addEventListener('mouseup', stopResize)
    },
    [handleResize, stopResize]
  )

  const toggleWorkspace = useCallback(() => {
    setIsWorkspaceOpen(prev => !prev)
  }, [])

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      stopResize()
    }
  }, [stopResize])

  useEffect(() => {
    try {
      window.localStorage.setItem(WORKSPACE_OPEN_STORAGE_KEY, String(isWorkspaceOpen))
    } catch {
      // Ignore storage failures.
    }
  }, [isWorkspaceOpen])

  useEffect(() => {
    try {
      window.localStorage.setItem(WORKSPACE_WIDTH_STORAGE_KEY, String(workspaceWidth))
    } catch {
      // Ignore storage failures.
    }
  }, [workspaceWidth])

  return {
    isWorkspaceOpen,
    workspaceWidth,
    isResizing,
    contentAreaRef,
    setIsWorkspaceOpen,
    toggleWorkspace,
    startResize
  }
}
