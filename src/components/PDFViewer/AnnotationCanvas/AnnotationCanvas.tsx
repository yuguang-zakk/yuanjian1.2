import React, { useRef, useEffect, useCallback } from 'react'
import type { Annotation, Stroke, Point, Tool } from '@/types'
import type { HighlightRect } from '@/utils/coordinateTransform'
import { DEVICE_PIXEL_RATIO } from '@/utils/constants'
import './AnnotationCanvas.css'

interface AnnotationCanvasProps {
  pageNumber: number
  width: number
  height: number
  pdfScale: number
  cssScale: number
  highlights: HighlightRect[]
  annotations: Annotation[]
  activeStroke: Stroke | null
  tool: Tool
  onStartStroke: (pageNumber: number, point: Point) => void
  onContinueStroke: (point: Point) => void
  onEndStroke: () => void
  onEraseAt: (pageNumber: number, point: Point) => void
}

export const AnnotationCanvas: React.FC<AnnotationCanvasProps> = ({
  pageNumber,
  width,
  height,
  pdfScale,
  cssScale,
  highlights,
  annotations,
  activeStroke,
  tool,
  onStartStroke,
  onContinueStroke,
  onEndStroke,
  onEraseAt
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const isDrawingRef = useRef(false)

  // Render annotations and highlights
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return

    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const dpr = Math.max(1, DEVICE_PIXEL_RATIO || 1)
    const pixelWidth = Math.max(1, Math.round(width * dpr))
    const pixelHeight = Math.max(1, Math.round(height * dpr))
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth
      canvas.height = pixelHeight
    }

    // Draw in CSS pixel space so coordinates match page-space math exactly.
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, width, height)

    // Draw highlights
    highlights.forEach((highlight) => {
      ctx.fillStyle = highlight.color || 'rgba(255, 255, 0, 0.3)'
      ctx.globalAlpha = highlight.opacity || 0.3
      ctx.fillRect(
        highlight.x * pdfScale,
        highlight.y * pdfScale,
        highlight.width * pdfScale,
        highlight.height * pdfScale
      )
    })

    ctx.globalAlpha = 1

    // Draw saved annotations
    annotations.forEach((annotation) => {
      if (annotation.strokes.length === 0) return

      annotation.strokes.forEach((stroke) => {
        if (stroke.points.length < 2) return

        ctx.strokeStyle = stroke.color
        ctx.lineWidth = Math.max(0.5, stroke.width * pdfScale)
        ctx.lineCap = 'round'
        ctx.lineJoin = 'round'
        ctx.globalAlpha = 1

        ctx.beginPath()
        const firstPoint = stroke.points[0]
        ctx.moveTo(firstPoint.x * pdfScale, firstPoint.y * pdfScale)

        for (let i = 1; i < stroke.points.length; i++) {
          const point = stroke.points[i]
          ctx.lineTo(point.x * pdfScale, point.y * pdfScale)
        }

        ctx.stroke()
      })
    })

    // Draw active stroke
    if (activeStroke && activeStroke.points.length >= 2) {
      ctx.strokeStyle = activeStroke.color
      ctx.lineWidth = Math.max(0.5, activeStroke.width * pdfScale)
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      ctx.globalAlpha = 1

      ctx.beginPath()
      const firstPoint = activeStroke.points[0]
      ctx.moveTo(firstPoint.x * pdfScale, firstPoint.y * pdfScale)

      for (let i = 1; i < activeStroke.points.length; i++) {
        const point = activeStroke.points[i]
        ctx.lineTo(point.x * pdfScale, point.y * pdfScale)
      }

      ctx.stroke()
    }
  }, [width, height, pdfScale, highlights, annotations, activeStroke])

  const getPointFromEvent = useCallback(
    (e: React.MouseEvent | React.TouchEvent): Point => {
      const canvas = canvasRef.current
      if (!canvas) return { x: 0, y: 0 }

      const rect = canvas.getBoundingClientRect()
      let clientX: number
      let clientY: number

      if ('touches' in e) {
        clientX = e.touches[0].clientX
        clientY = e.touches[0].clientY
      } else {
        clientX = e.clientX
        clientY = e.clientY
      }

      const x = (clientX - rect.left) / (rect.width / width)
      const y = (clientY - rect.top) / (rect.height / height)

      return {
        x: x / pdfScale,
        y: y / pdfScale
      }
    },
    [width, height, pdfScale]
  )

  const handlePointerDown = useCallback(
    (e: React.MouseEvent | React.TouchEvent) => {
      if (tool === 'select') return

      e.preventDefault()
      isDrawingRef.current = true

      const point = getPointFromEvent(e)

      if (tool === 'eraser') {
        onEraseAt(pageNumber, point)
      } else {
        onStartStroke(pageNumber, point)
      }
    },
    [tool, pageNumber, getPointFromEvent, onStartStroke, onEraseAt]
  )

  const handlePointerMove = useCallback(
    (e: React.MouseEvent | React.TouchEvent) => {
      if (!isDrawingRef.current || tool === 'select') return

      e.preventDefault()
      const point = getPointFromEvent(e)

      if (tool === 'eraser') {
        onEraseAt(pageNumber, point)
      } else {
        onContinueStroke(point)
      }
    },
    [tool, pageNumber, getPointFromEvent, onContinueStroke, onEraseAt]
  )

  const handlePointerUp = useCallback(() => {
    if (!isDrawingRef.current) return
    isDrawingRef.current = false
    onEndStroke()
  }, [onEndStroke])

  return (
    <canvas
      ref={canvasRef}
      className="annotation-canvas"
      width={Math.max(1, Math.round(width * DEVICE_PIXEL_RATIO))}
      height={Math.max(1, Math.round(height * DEVICE_PIXEL_RATIO))}
      style={{
        pointerEvents: tool === 'pen' || tool === 'eraser' ? 'auto' : 'none'
      }}
      onMouseDown={handlePointerDown}
      onMouseMove={handlePointerMove}
      onMouseUp={handlePointerUp}
      onMouseLeave={handlePointerUp}
      onTouchStart={handlePointerDown}
      onTouchMove={handlePointerMove}
      onTouchEnd={handlePointerUp}
    />
  )
}
