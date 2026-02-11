import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { PdfComment } from '@/types'
import type { HighlightRect } from '@/utils/coordinateTransform'
import {
  COMMENT_DEFAULT_COLOR,
  COMMENT_DEFAULT_OPACITY,
  COMMENT_DEFAULT_STYLE,
  COMMENT_DEFAULT_THICKNESS
} from '@/utils/constants'
import { CommentEditor } from './CommentEditor'

type CommentMode = 'view' | 'edit'

interface CommentLayerProps {
  comments: PdfComment[]
  pdfScale: number
  activeCommentId: string | null
  commentMode: CommentMode
  commentPopoverMaxWidth: number
  commentPopoverMaxHeight: number
  onOpenComment: (commentId: string, options?: { mode?: CommentMode }) => void
  onOpenCommentStyle: (commentId: string) => void
  onCloseComment: () => void
  onUpdateCommentSnapshot: (commentId: string, snapshot: unknown | null, text: string) => void
  onCommentModeChange: (mode: CommentMode) => void
}

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max)

const normalizeHexColor = (value: string) => {
  const trimmed = value.trim()
  const hex = trimmed.startsWith('#') ? trimmed.slice(1) : trimmed
  if (![3, 6].includes(hex.length) || !/^[0-9a-fA-F]+$/.test(hex)) {
    return null
  }
  if (hex.length === 3) {
    const [r, g, b] = hex.split('')
    return `${r}${r}${g}${g}${b}${b}`.toUpperCase()
  }
  return hex.toUpperCase()
}

const hexToRgba = (hex: string, alpha: number) => {
  const normalized = normalizeHexColor(hex)
  if (!normalized) return `rgba(37, 99, 235, ${alpha})`
  const r = Number.parseInt(normalized.slice(0, 2), 16)
  const g = Number.parseInt(normalized.slice(2, 4), 16)
  const b = Number.parseInt(normalized.slice(4, 6), 16)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

const getCommentBounds = (rects: HighlightRect[], pdfScale: number) => {
  if (rects.length === 0) return null
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const rect of rects) {
    const left = rect.x * pdfScale
    const top = rect.y * pdfScale
    const right = (rect.x + rect.width) * pdfScale
    const bottom = (rect.y + rect.height) * pdfScale
    minX = Math.min(minX, left)
    minY = Math.min(minY, top)
    maxX = Math.max(maxX, right)
    maxY = Math.max(maxY, bottom)
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(maxX) || !Number.isFinite(maxY)) {
    return null
  }
  return {
    left: minX,
    top: minY,
    right: maxX,
    bottom: maxY,
    centerX: (minX + maxX) / 2
  }
}

export const CommentLayer: React.FC<CommentLayerProps> = ({
  comments,
  pdfScale,
  activeCommentId,
  commentMode,
  commentPopoverMaxWidth,
  commentPopoverMaxHeight,
  onOpenComment,
  onOpenCommentStyle,
  onCloseComment,
  onUpdateCommentSnapshot,
  onCommentModeChange
}) => {
  const layerRef = useRef<HTMLDivElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const [popoverPosition, setPopoverPosition] = useState<{ left: number; top: number } | null>(null)

  const activeComment = useMemo(
    () => comments.find((comment) => comment.id === activeCommentId) ?? null,
    [comments, activeCommentId]
  )
  const activeBounds = useMemo(
    () => (activeComment ? getCommentBounds(activeComment.rects, pdfScale) : null),
    [activeComment, pdfScale]
  )

  useEffect(() => {
    if (!activeComment) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      onCloseComment()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [activeComment, onCloseComment])

  useLayoutEffect(() => {
    if (!activeComment || !activeBounds) {
      setPopoverPosition(null)
      return
    }
    let raf = requestAnimationFrame(() => {
      const layer = layerRef.current
      const popover = popoverRef.current
      if (!layer || !popover) return
      const padding = 10
      const gap = 10
      const popoverWidth = popover.offsetWidth
      const popoverHeight = popover.offsetHeight
      let left = activeBounds.centerX - popoverWidth / 2
      left = clamp(left, padding, Math.max(padding, layer.clientWidth - popoverWidth - padding))
      let top = activeBounds.top - popoverHeight - gap
      if (top < padding) {
        top = activeBounds.bottom + gap
      }
      if (top + popoverHeight > layer.clientHeight - padding) {
        top = Math.max(padding, layer.clientHeight - popoverHeight - padding)
      }
      setPopoverPosition({ left, top })
    })
    return () => cancelAnimationFrame(raf)
  }, [
    activeComment,
    activeBounds,
    commentMode,
    commentPopoverMaxHeight,
    commentPopoverMaxWidth
  ])

  return (
    <div className="comment-layer" ref={layerRef}>
      {activeComment && commentMode === 'edit' && (
        <button
          type="button"
          className="comment-edit-backdrop-local"
          aria-label="Close comment editor"
          onMouseDown={(event) => {
            event.preventDefault()
            event.stopPropagation()
            onCloseComment()
          }}
        />
      )}

      {comments.flatMap((comment) =>
        comment.rects.map((rect, idx) => {
          const annotationStyle = comment.annotationStyle ?? {}
          const style = annotationStyle.style ?? COMMENT_DEFAULT_STYLE
          const thickness = annotationStyle.thickness ?? COMMENT_DEFAULT_THICKNESS
          const color = annotationStyle.color ?? COMMENT_DEFAULT_COLOR
          const opacity = annotationStyle.opacity ?? COMMENT_DEFAULT_OPACITY
          const left = rect.x * pdfScale
          const top = rect.y * pdfScale
          const width = rect.width * pdfScale
          const height = rect.height * pdfScale
          const lineHeight = Math.max(1, Math.min(2.4, thickness * pdfScale * 0.72))
          const lineTop = style === 'strikethrough'
            ? height / 2 - lineHeight / 2
            : height - lineHeight
          const highlightColor = hexToRgba(color, Math.min(0.36, Math.max(0.08, opacity * 0.55)))
          const isActive = comment.id === activeCommentId
          return (
            <button
              key={`${comment.id}-${idx}`}
              type="button"
              className={`comment-anchor ${isActive ? 'active' : ''}`}
              style={{ left, top, width, height }}
              aria-label="Open comment"
              onMouseDown={(event) => {
                event.stopPropagation()
              }}
              onClick={(event) => {
                event.stopPropagation()
                onOpenComment(comment.id, { mode: 'view' })
              }}
              onDoubleClick={(event) => {
                event.stopPropagation()
                onOpenComment(comment.id, { mode: 'edit' })
              }}
              onContextMenu={(event) => {
                event.preventDefault()
                event.stopPropagation()
                onOpenCommentStyle(comment.id)
              }}
            >
              <span
                className="comment-anchor-highlight"
                style={{
                  backgroundColor: highlightColor,
                  opacity: isActive ? 1 : 0.88
                }}
              />
              <span
                className="comment-anchor-underline comment-underline"
                style={{
                  top: lineTop,
                  height: lineHeight,
                  color,
                  opacity
                }}
              />
            </button>
          )
        })
      )}

      {activeComment && activeBounds && (
        <div
          ref={popoverRef}
          className={`comment-popover ${commentMode}`}
          style={{
            left: popoverPosition?.left ?? activeBounds.left,
            top: popoverPosition?.top ?? Math.max(10, activeBounds.top),
            maxWidth: `${Math.max(220, commentPopoverMaxWidth)}px`,
            maxHeight: `${Math.max(120, commentPopoverMaxHeight)}px`
          }}
          onMouseDown={(event) => event.stopPropagation()}
          onDoubleClick={(event) => {
            event.stopPropagation()
            if (commentMode === 'view') {
              onCommentModeChange('edit')
            }
          }}
        >
          {commentMode === 'edit' ? (
            <div className="comment-popover-editor">
              <CommentEditor
                commentId={activeComment.id}
                snapshot={activeComment.snapshot}
                initialText={activeComment.text}
                onSnapshotChange={({ snapshot, text }) =>
                  onUpdateCommentSnapshot(activeComment.id, snapshot, text)
                }
              />
            </div>
          ) : (
            <div className="comment-popover-content" title="Double-click to edit">
              {activeComment.text.trim() ? activeComment.text : 'No comment yet.'}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
