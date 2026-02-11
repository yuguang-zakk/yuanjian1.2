import { useEffect } from 'react'
import type { HighlightRect } from '@/utils/coordinateTransform'
import { getHighlightRectsFromSelection } from '@/utils/coordinateTransform'

/**
 * Attach mouseup listener to capture native text selection on a page and
 * convert it to PDF-space highlight rectangles.
 */
export function useTextSelection(
  pageRef: React.RefObject<HTMLElement>,
  pdfScale: number,
  cssScale: number,
  onHighlight: (rects: HighlightRect[]) => void,
  enabled: boolean
) {
  useEffect(() => {
    if (!enabled) return
    const el = pageRef.current
    if (!el) return

    const handleMouseUp = () => {
      const sel = window.getSelection()
      if (!sel || sel.isCollapsed) return

      const pageRect = el.getBoundingClientRect()
      const rects = getHighlightRectsFromSelection(sel, pageRect, pdfScale, cssScale)

      if (rects.length > 0) {
        onHighlight(rects)
      }

      // Clear native selection to remove blue highlight
      try {
        sel.removeAllRanges()
      } catch {}
    }

    el.addEventListener('mouseup', handleMouseUp)
    return () => {
      el.removeEventListener('mouseup', handleMouseUp)
    }
  }, [pageRef, pdfScale, cssScale, onHighlight, enabled])
}
