import React, { useCallback, useEffect, useMemo, useRef } from 'react'
import type { Annotation, Point, TextBoxAnnotationUpdates, Tool } from '@/types'
import { TEXT_BOX_MIN_HEIGHT, TEXT_BOX_MIN_WIDTH } from '@/utils/constants'

interface TextAnnotationLayerProps {
  annotations: Annotation[]
  pdfScale: number
  tool: Tool
  viewOnly: boolean
  selectedAnnotationId: string | null
  onSelectAnnotation: (annotationId: string | null) => void
  onMoveAnnotation: (annotationId: string, delta: Point) => void
  onUpdateTextAnnotation: (annotationId: string, updates: TextBoxAnnotationUpdates) => void
}

type ResizeHandle = 'n' | 's' | 'e' | 'w' | 'nw' | 'ne' | 'sw' | 'se'

interface ResizeState {
  annotationId: string
  clientX: number
  clientY: number
  handle: ResizeHandle
  origin: {
    x: number
    y: number
    width: number
    height: number
  }
}

const RESIZE_HANDLES: ResizeHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']

function resizeFromHandle(
  origin: ResizeState['origin'],
  handle: ResizeHandle,
  dx: number,
  dy: number
): Pick<TextBoxAnnotationUpdates, 'x' | 'y' | 'width' | 'height'> {
  let left = origin.x
  let top = origin.y
  let right = origin.x + origin.width
  let bottom = origin.y + origin.height

  if (handle.includes('w')) {
    left = Math.max(0, Math.min(origin.x + dx, right - TEXT_BOX_MIN_WIDTH))
  }
  if (handle.includes('e')) {
    right = Math.max(origin.x + origin.width + dx, left + TEXT_BOX_MIN_WIDTH)
  }
  if (handle.includes('n')) {
    top = Math.max(0, Math.min(origin.y + dy, bottom - TEXT_BOX_MIN_HEIGHT))
  }
  if (handle.includes('s')) {
    bottom = Math.max(origin.y + origin.height + dy, top + TEXT_BOX_MIN_HEIGHT)
  }

  return {
    x: left,
    y: top,
    width: Math.max(TEXT_BOX_MIN_WIDTH, right - left),
    height: Math.max(TEXT_BOX_MIN_HEIGHT, bottom - top)
  }
}

export const TextAnnotationLayer: React.FC<TextAnnotationLayerProps> = ({
  annotations,
  pdfScale,
  tool,
  viewOnly,
  selectedAnnotationId,
  onSelectAnnotation,
  onMoveAnnotation,
  onUpdateTextAnnotation
}) => {
  const dragRef = useRef<{ annotationId: string; clientX: number; clientY: number } | null>(null)
  const resizeRef = useRef<ResizeState | null>(null)

  const textAnnotations = useMemo(() => {
    return annotations.filter((annotation) => annotation.type === 'text' && annotation.textBox)
  }, [annotations])

  useEffect(() => {
    const handleMouseMove = (event: MouseEvent) => {
      if (resizeRef.current) {
        event.preventDefault()
        const scale = Math.max(pdfScale, 0.0001)
        const { annotationId, clientX, clientY, handle, origin } = resizeRef.current
        const dx = (event.clientX - clientX) / scale
        const dy = (event.clientY - clientY) / scale
        if (Math.abs(dx) < 0.0001 && Math.abs(dy) < 0.0001) return
        onUpdateTextAnnotation(annotationId, resizeFromHandle(origin, handle, dx, dy))
        return
      }

      if (!dragRef.current) return
      event.preventDefault()
      const { annotationId, clientX, clientY } = dragRef.current
      const dx = (event.clientX - clientX) / Math.max(pdfScale, 0.0001)
      const dy = (event.clientY - clientY) / Math.max(pdfScale, 0.0001)
      if (Math.abs(dx) < 0.0001 && Math.abs(dy) < 0.0001) return
      onMoveAnnotation(annotationId, { x: dx, y: dy })
      dragRef.current = {
        annotationId,
        clientX: event.clientX,
        clientY: event.clientY
      }
    }

    const handleMouseUp = () => {
      dragRef.current = null
      resizeRef.current = null
    }

    window.addEventListener('mousemove', handleMouseMove)
    window.addEventListener('mouseup', handleMouseUp)
    return () => {
      window.removeEventListener('mousemove', handleMouseMove)
      window.removeEventListener('mouseup', handleMouseUp)
    }
  }, [onMoveAnnotation, onUpdateTextAnnotation, pdfScale])

  const startDrag = useCallback((event: React.MouseEvent<HTMLElement>, annotationId: string) => {
    if (viewOnly || (tool !== 'select' && tool !== 'text')) return
    event.preventDefault()
    event.stopPropagation()
    onSelectAnnotation(annotationId)
    resizeRef.current = null
    dragRef.current = { annotationId, clientX: event.clientX, clientY: event.clientY }
  }, [onSelectAnnotation, tool, viewOnly])

  const startResize = useCallback((
    event: React.MouseEvent<HTMLElement>,
    annotationId: string,
    handle: ResizeHandle,
    textBox: NonNullable<Annotation['textBox']>
  ) => {
    if (viewOnly || (tool !== 'select' && tool !== 'text')) return
    event.preventDefault()
    event.stopPropagation()
    onSelectAnnotation(annotationId)
    dragRef.current = null
    resizeRef.current = {
      annotationId,
      clientX: event.clientX,
      clientY: event.clientY,
      handle,
      origin: {
        x: Math.max(0, textBox.x),
        y: Math.max(0, textBox.y),
        width: Math.max(TEXT_BOX_MIN_WIDTH, textBox.width),
        height: Math.max(TEXT_BOX_MIN_HEIGHT, textBox.height)
      }
    }
  }, [onSelectAnnotation, tool, viewOnly])

  const interactive = !viewOnly && (tool === 'select' || tool === 'text')

  return (
    <div className="text-annotation-layer" style={{ pointerEvents: 'none' }}>
      {textAnnotations.map((annotation) => {
        const textBox = annotation.textBox
        if (!textBox) return null
        const selected = selectedAnnotationId === annotation.id
        const radius = textBox.style.rounded ? 12 : 2
        return (
          <div
            key={annotation.id}
            className={`text-annotation-item ${selected ? 'selected' : ''} ${tool === 'select' ? 'select-mode' : ''}`}
            data-annotation-id={annotation.id}
            style={{
              left: textBox.x * pdfScale,
              top: textBox.y * pdfScale,
              width: Math.max(TEXT_BOX_MIN_WIDTH, textBox.width) * pdfScale,
              height: Math.max(TEXT_BOX_MIN_HEIGHT, textBox.height) * pdfScale,
              borderRadius: radius,
              background: textBox.style.backgroundColor,
              border: textBox.style.framed ? `1px solid ${textBox.style.textColor}` : '1px solid transparent',
              pointerEvents: interactive ? 'auto' : 'none'
            }}
            onMouseDown={(event) => {
              event.stopPropagation()
              onSelectAnnotation(annotation.id)
              if (!interactive) return
              if (tool === 'select') {
                startDrag(event, annotation.id)
                return
              }
              if (tool === 'text') {
                const target = event.target as HTMLElement | null
                if (target?.closest('.text-annotation-input')) return
                if (target?.closest('.text-annotation-resize-handle')) return
                startDrag(event, annotation.id)
              }
            }}
          >
            <button
              type="button"
              className="text-annotation-drag"
              onMouseDown={(event) => startDrag(event, annotation.id)}
              title="Move box"
            >
              <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
                <path d="M10 4a2 2 0 114 0 2 2 0 01-4 0zm0 8a2 2 0 114 0 2 2 0 01-4 0zm0 8a2 2 0 114 0 2 2 0 01-4 0z" />
              </svg>
            </button>
            <textarea
              className="text-annotation-input"
              value={textBox.text}
              readOnly={viewOnly || tool === 'select'}
              spellCheck={false}
              placeholder="Type here"
              onFocus={() => onSelectAnnotation(annotation.id)}
              onMouseDown={(event) => event.stopPropagation()}
              onChange={(event) => {
                onUpdateTextAnnotation(annotation.id, { text: event.target.value })
              }}
              style={{
                color: textBox.style.textColor,
                fontFamily: textBox.style.fontFamily,
                fontSize: `${textBox.style.fontSize * pdfScale}px`,
                borderRadius: radius,
                pointerEvents: tool === 'select' ? 'none' : 'auto'
              }}
            />
            {interactive && selected && RESIZE_HANDLES.map((handle) => (
              <span
                key={`${annotation.id}-${handle}`}
                data-handle={handle}
                className={`text-annotation-resize-handle text-annotation-resize-handle-${handle}`}
                onMouseDown={(event) => startResize(event, annotation.id, handle, textBox)}
              />
            ))}
          </div>
        )
      })}
    </div>
  )
}
