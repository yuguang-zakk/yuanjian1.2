import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import './ScreenshotOverlay.css'

export interface ScreenshotSelectionRect {
  x: number
  y: number
  width: number
  height: number
}

type ResizeHandle = 'n' | 's' | 'e' | 'w' | 'nw' | 'ne' | 'sw' | 'se'

type DragState =
  | {
      mode: 'draw'
      startX: number
      startY: number
      previousRect: ScreenshotSelectionRect | null
    }
  | {
      mode: 'move'
      startX: number
      startY: number
      origin: ScreenshotSelectionRect
    }
  | {
      mode: 'resize'
      startX: number
      startY: number
      origin: ScreenshotSelectionRect
      handle: ResizeHandle
    }

interface ScreenshotOverlayProps {
  active: boolean
  statusText?: string | null
  onCancel: () => void
  onSelectionConfirmed: (selection: ScreenshotSelectionRect) => void | Promise<void>
  onAskAI: () => void
  onSaveToNote: () => void
  onSaveToDesktop: () => void
}

const MIN_SELECTION_SIZE = 24
const CLICK_CANCEL_DELTA = 4
const HANDLES: ResizeHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max))
}

function normalizeRect(
  aX: number,
  aY: number,
  bX: number,
  bY: number,
  bounds: { width: number; height: number }
): ScreenshotSelectionRect {
  const left = clamp(Math.min(aX, bX), 0, bounds.width)
  const right = clamp(Math.max(aX, bX), 0, bounds.width)
  const top = clamp(Math.min(aY, bY), 0, bounds.height)
  const bottom = clamp(Math.max(aY, bY), 0, bounds.height)
  return {
    x: left,
    y: top,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top)
  }
}

function resizeRect(
  origin: ScreenshotSelectionRect,
  handle: ResizeHandle,
  deltaX: number,
  deltaY: number,
  bounds: { width: number; height: number }
): ScreenshotSelectionRect {
  let left = origin.x
  let top = origin.y
  let right = origin.x + origin.width
  let bottom = origin.y + origin.height

  if (handle.includes('w')) {
    left = clamp(origin.x + deltaX, 0, right - MIN_SELECTION_SIZE)
  }
  if (handle.includes('e')) {
    right = clamp(origin.x + origin.width + deltaX, left + MIN_SELECTION_SIZE, bounds.width)
  }
  if (handle.includes('n')) {
    top = clamp(origin.y + deltaY, 0, bottom - MIN_SELECTION_SIZE)
  }
  if (handle.includes('s')) {
    bottom = clamp(origin.y + origin.height + deltaY, top + MIN_SELECTION_SIZE, bounds.height)
  }

  return {
    x: left,
    y: top,
    width: right - left,
    height: bottom - top
  }
}

export const ScreenshotOverlay: React.FC<ScreenshotOverlayProps> = ({
  active,
  statusText,
  onCancel,
  onSelectionConfirmed,
  onAskAI,
  onSaveToNote,
  onSaveToDesktop
}) => {
  const overlayRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<DragState | null>(null)
  const [selection, setSelection] = useState<ScreenshotSelectionRect | null>(null)

  const resolveLocalPoint = useCallback((clientX: number, clientY: number) => {
    const node = overlayRef.current
    if (!node) return null
    const rect = node.getBoundingClientRect()
    return {
      x: clamp(clientX - rect.left, 0, rect.width),
      y: clamp(clientY - rect.top, 0, rect.height),
      width: rect.width,
      height: rect.height
    }
  }, [])

  const commitSelection = useCallback(
    (next: ScreenshotSelectionRect | null) => {
      setSelection(next)
      if (!next) return
      if (next.width < MIN_SELECTION_SIZE || next.height < MIN_SELECTION_SIZE) return
      void onSelectionConfirmed(next)
    },
    [onSelectionConfirmed]
  )

  const startDraw = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      const point = resolveLocalPoint(event.clientX, event.clientY)
      if (!point) return
      dragRef.current = {
        mode: 'draw',
        startX: point.x,
        startY: point.y,
        previousRect: selection
      }
      event.preventDefault()
      event.stopPropagation()
    },
    [resolveLocalPoint, selection]
  )

  const startMove = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (!selection) return
      const point = resolveLocalPoint(event.clientX, event.clientY)
      if (!point) return
      dragRef.current = {
        mode: 'move',
        startX: point.x,
        startY: point.y,
        origin: selection
      }
      event.preventDefault()
      event.stopPropagation()
    },
    [resolveLocalPoint, selection]
  )

  const startResize = useCallback(
    (event: React.MouseEvent<HTMLSpanElement>, handle: ResizeHandle) => {
      if (!selection) return
      const point = resolveLocalPoint(event.clientX, event.clientY)
      if (!point) return
      dragRef.current = {
        mode: 'resize',
        startX: point.x,
        startY: point.y,
        origin: selection,
        handle
      }
      event.preventDefault()
      event.stopPropagation()
    },
    [resolveLocalPoint, selection]
  )

  useEffect(() => {
    if (!active) {
      setSelection(null)
      dragRef.current = null
      return
    }

    const handlePointerMove = (event: MouseEvent) => {
      const drag = dragRef.current
      if (!drag) return
      const point = resolveLocalPoint(event.clientX, event.clientY)
      if (!point) return

      if (drag.mode === 'draw') {
        const next = normalizeRect(
          drag.startX,
          drag.startY,
          point.x,
          point.y,
          { width: point.width, height: point.height }
        )
        setSelection(next)
        return
      }

      if (drag.mode === 'move') {
        const deltaX = point.x - drag.startX
        const deltaY = point.y - drag.startY
        const nextX = clamp(drag.origin.x + deltaX, 0, point.width - drag.origin.width)
        const nextY = clamp(drag.origin.y + deltaY, 0, point.height - drag.origin.height)
        setSelection({
          ...drag.origin,
          x: nextX,
          y: nextY
        })
        return
      }

      const resized = resizeRect(
        drag.origin,
        drag.handle,
        point.x - drag.startX,
        point.y - drag.startY,
        { width: point.width, height: point.height }
      )
      setSelection(resized)
    }

    const handlePointerUp = (event: MouseEvent) => {
      const drag = dragRef.current
      if (!drag) return
      dragRef.current = null

      const point = resolveLocalPoint(event.clientX, event.clientY)
      if (!point) return

      if (drag.mode === 'draw') {
        const movedX = Math.abs(point.x - drag.startX)
        const movedY = Math.abs(point.y - drag.startY)
        const moved = movedX > CLICK_CANCEL_DELTA || movedY > CLICK_CANCEL_DELTA
        if (!moved && drag.previousRect) {
          onCancel()
          return
        }
        const next = normalizeRect(
          drag.startX,
          drag.startY,
          point.x,
          point.y,
          { width: point.width, height: point.height }
        )
        if (next.width < MIN_SELECTION_SIZE || next.height < MIN_SELECTION_SIZE) {
          setSelection(drag.previousRect)
          return
        }
        commitSelection(next)
        return
      }

      if (drag.mode === 'move') {
        const deltaX = point.x - drag.startX
        const deltaY = point.y - drag.startY
        const nextX = clamp(drag.origin.x + deltaX, 0, point.width - drag.origin.width)
        const nextY = clamp(drag.origin.y + deltaY, 0, point.height - drag.origin.height)
        commitSelection({
          ...drag.origin,
          x: nextX,
          y: nextY
        })
        return
      }

      const resized = resizeRect(
        drag.origin,
        drag.handle,
        point.x - drag.startX,
        point.y - drag.startY,
        { width: point.width, height: point.height }
      )
      commitSelection(resized)
    }

    window.addEventListener('mousemove', handlePointerMove)
    window.addEventListener('mouseup', handlePointerUp)

    return () => {
      window.removeEventListener('mousemove', handlePointerMove)
      window.removeEventListener('mouseup', handlePointerUp)
    }
  }, [active, commitSelection, onCancel, resolveLocalPoint])

  useEffect(() => {
    if (!active) return

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onCancel()
        return
      }
      if (event.key === 'Enter' && selection) {
        event.preventDefault()
        commitSelection(selection)
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [active, commitSelection, onCancel, selection])

  const toolbarStyle = useMemo(() => {
    if (!selection) return undefined
    const centerX = selection.x + selection.width / 2
    const top = Math.max(8, selection.y - 56)
    return {
      left: `${centerX}px`,
      top: `${top}px`
    }
  }, [selection])

  if (!active) return null

  return (
    <div className="screenshot-overlay" ref={overlayRef} onMouseDown={startDraw}>
      {!selection && (
        <div className="screenshot-overlay-hint">
          <span>Drag to select an area</span>
          <small>Press Esc to cancel</small>
        </div>
      )}

      {selection && (
        <>
          <div
            className="screenshot-toolbar"
            style={toolbarStyle}
            onMouseDown={(event) => {
              event.preventDefault()
              event.stopPropagation()
            }}
          >
            <button type="button" className="screenshot-action-btn" onClick={onAskAI}>
              Ask AI
            </button>
            <button type="button" className="screenshot-action-btn" onClick={onSaveToNote}>
              Save to Note
            </button>
            <button type="button" className="screenshot-action-btn screenshot-action-primary" onClick={onSaveToDesktop}>
              Save to Desktop
            </button>
            <div className="screenshot-toolbar-separator" />
            <span className="screenshot-toolbar-tip">Enter to copy · Esc to cancel</span>
          </div>

          {statusText && <div className="screenshot-status-chip">{statusText}</div>}

          <div
            className="screenshot-selection-box"
            style={{
              left: `${selection.x}px`,
              top: `${selection.y}px`,
              width: `${selection.width}px`,
              height: `${selection.height}px`
            }}
            onMouseDown={startMove}
          >
            {HANDLES.map((handle) => (
              <span
                key={handle}
                data-handle={handle}
                className={`screenshot-handle screenshot-handle-${handle}`}
                onMouseDown={(event) => startResize(event, handle)}
              />
            ))}
          </div>
        </>
      )}
    </div>
  )
}
