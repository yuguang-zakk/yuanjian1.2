import { useState, useEffect, useCallback, useRef } from 'react'

interface SelectionState {
  text: string
  screenRect: DOMRect
}

interface UseSelectionPositionOptions {
  enabled: boolean
  toolbarHeight?: number
  toolbarGap?: number
}

/**
 * Hook to track text selection state and calculate screen-space position
 * for a floating toolbar. Uses getBoundingClientRect() which automatically
 * accounts for CSS transforms (zoom), making it zoom-aware.
 */
export function useSelectionPosition(
  containerRef: React.RefObject<HTMLElement>,
  options: UseSelectionPositionOptions
) {
  const { enabled, toolbarHeight = 44, toolbarGap = 8 } = options
  const [selection, setSelection] = useState<SelectionState | null>(null)
  const isSelectingRef = useRef(false)

  // Clear selection state
  const clearSelection = useCallback(() => {
    setSelection(null)
  }, [])

  // Handle selection on mouseup
  const handleMouseUp = useCallback(() => {
    if (!enabled) return

    // Small delay to let the selection finalize
    requestAnimationFrame(() => {
      const sel = window.getSelection()
      if (!sel || sel.isCollapsed || !sel.toString().trim()) {
        return
      }

      // Check if selection is within our container
      const container = containerRef.current
      if (!container) return

      const range = sel.getRangeAt(0)
      const commonAncestor = range.commonAncestorContainer
      const ancestorElement = commonAncestor.nodeType === Node.TEXT_NODE
        ? commonAncestor.parentElement
        : commonAncestor as Element

      if (!container.contains(ancestorElement)) {
        return
      }

      // Get the bounding rect - this is automatically in screen coordinates
      // and accounts for all CSS transforms including zoom
      const rect = range.getBoundingClientRect()

      setSelection({
        text: sel.toString(),
        screenRect: rect
      })

      isSelectingRef.current = false
    })
  }, [enabled, containerRef])

  // Handle mousedown to track selection start
  const handleMouseDown = useCallback((e: MouseEvent) => {
    // If clicking on the toolbar itself, don't clear selection
    if ((e.target as HTMLElement).closest('.selection-toolbar')) {
      return
    }

    isSelectingRef.current = true
    setSelection(null)
  }, [])

  // Handle keyboard escape to clear selection
  const handleKeyDown = useCallback((e: KeyboardEvent) => {
    if (e.key === 'Escape' && selection) {
      window.getSelection()?.removeAllRanges()
      clearSelection()
    }
  }, [selection, clearSelection])

  // Listen for selection changes (for programmatic selections)
  const handleSelectionChange = useCallback(() => {
    const sel = window.getSelection()
    if (!sel || sel.isCollapsed) {
      // Only clear if we're not in the middle of selecting
      if (!isSelectingRef.current) {
        setSelection(null)
      }
    }
  }, [])

  useEffect(() => {
    if (!enabled) {
      setSelection(null)
      return
    }

    const container = containerRef.current
    if (!container) return

    // Use document-level listeners for better coverage
    document.addEventListener('mousedown', handleMouseDown)
    document.addEventListener('mouseup', handleMouseUp)
    document.addEventListener('keydown', handleKeyDown)
    document.addEventListener('selectionchange', handleSelectionChange)

    return () => {
      document.removeEventListener('mousedown', handleMouseDown)
      document.removeEventListener('mouseup', handleMouseUp)
      document.removeEventListener('keydown', handleKeyDown)
      document.removeEventListener('selectionchange', handleSelectionChange)
    }
  }, [enabled, containerRef, handleMouseDown, handleMouseUp, handleKeyDown, handleSelectionChange])

  // Calculate toolbar position from selection rect
  const toolbarPosition = selection ? {
    // Center horizontally on the selection
    x: selection.screenRect.left + selection.screenRect.width / 2,
    // Position BELOW the selection with gap (preferred position)
    y: selection.screenRect.bottom + toolbarGap
  } : { x: 0, y: 0 }

  // Adjust position if toolbar would go off screen bottom
  const adjustedPosition = selection ? {
    x: toolbarPosition.x,
    y: toolbarPosition.y + toolbarHeight > window.innerHeight
      ? selection.screenRect.top - toolbarHeight - toolbarGap  // Position above if not enough room below
      : toolbarPosition.y
  } : { x: 0, y: 0 }

  return {
    selection,
    selectedText: selection?.text ?? '',
    toolbarPosition: adjustedPosition,
    clearSelection
  }
}
