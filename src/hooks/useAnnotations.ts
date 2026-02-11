import { useState, useCallback, useRef, useEffect } from 'react'
import type { Annotation, Stroke, Point, Tool, TextBoxAnnotation, TextBoxAnnotationUpdates } from '@/types'
import type { HighlightRect } from '@/utils/coordinateTransform'
import { generateId, isPointNearStroke } from '@/utils/coordinateTransform'
import {
  DEFAULT_PEN_COLOR,
  DEFAULT_PEN_WIDTH,
  HIGHLIGHTER_COLOR,
  HIGHLIGHTER_WIDTH,
  HIGHLIGHTER_OPACITY,
  ERASER_RADIUS,
  TEXT_BOX_MIN_HEIGHT,
  TEXT_BOX_MIN_WIDTH
} from '@/utils/constants'

interface UseAnnotationsReturn {
  annotations: Map<number, Annotation[]>
  highlights: Map<number, HighlightRect[]>
  activeStroke: Stroke | null
  tool: Tool
  penColor: string
  penWidth: number
  highlightColor: string
  highlightOpacity: number
  highlightWidth: number
  highlightStyle: 'highlight' | 'underline' | 'strikethrough'
  isLoading: boolean
  setTool: (tool: Tool) => void
  setPenColor: (color: string) => void
  setPenWidth: (width: number) => void
  setHighlightColor: (color: string) => void
  setHighlightOpacity: (opacity: number) => void
  setHighlightWidth: (width: number) => void
  setHighlightStyle: (style: 'highlight' | 'underline' | 'strikethrough') => void
  startStroke: (pageNumber: number, point: Point) => void
  continueStroke: (point: Point) => void
  endStroke: () => void
  eraseAt: (pageNumber: number, point: Point) => void
  addHighlights: (pageNumber: number, rects: HighlightRect[]) => string | null
  updateHighlightGroup: (
    groupId: string,
    updates: Partial<Pick<HighlightRect, 'color' | 'opacity' | 'thickness' | 'style'>>
  ) => void
  addTextAnnotation: (pageNumber: number, textBox: TextBoxAnnotation) => string | null
  updateTextAnnotation: (annotationId: string, updates: TextBoxAnnotationUpdates) => void
  moveAnnotation: (annotationId: string, delta: Point) => void
  deleteAnnotation: (annotationId: string) => void
  deleteHighlightGroup: (groupId: string) => void
  clearPage: (pageNumber: number) => void
  clearAll: () => void
  undo: () => void
  getPageAnnotations: (pageNumber: number) => Annotation[]
  getPageHighlights: (pageNumber: number) => HighlightRect[]
  loadAnnotations: (filePath: string) => Promise<void>
  saveAnnotations: () => Promise<void>
}

const SAVE_DEBOUNCE_MS = 1000

function isSameRect(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
  epsilon = 0.5
): boolean {
  return (
    Math.abs(a.x - b.x) <= epsilon &&
    Math.abs(a.y - b.y) <= epsilon &&
    Math.abs(a.width - b.width) <= epsilon &&
    Math.abs(a.height - b.height) <= epsilon
  )
}

export function useAnnotations(): UseAnnotationsReturn {
  const [annotations, setAnnotations] = useState<Map<number, Annotation[]>>(new Map())
  const [highlights, setHighlights] = useState<Map<number, HighlightRect[]>>(new Map())
  const [activeStroke, setActiveStroke] = useState<Stroke | null>(null)
  const [tool, setTool] = useState<Tool>('select')
  const [penColor, setPenColor] = useState(DEFAULT_PEN_COLOR)
  const [penWidth, setPenWidth] = useState(DEFAULT_PEN_WIDTH)
  const [highlightColor, setHighlightColor] = useState(HIGHLIGHTER_COLOR)
  const [highlightOpacity, setHighlightOpacity] = useState(HIGHLIGHTER_OPACITY)
  const [highlightWidth, setHighlightWidth] = useState(HIGHLIGHTER_WIDTH)
  const [highlightStyle, setHighlightStyle] = useState<'highlight' | 'underline' | 'strikethrough'>('highlight')
  const [isLoading, setIsLoading] = useState(false)

  // Track current file path for saving
  const filePathRef = useRef<string | null>(null)
  const saveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingSaveRef = useRef(false)

  // Undo stack
  const undoStackRef = useRef<{ annotations: Map<number, Annotation[]>; highlights: Map<number, HighlightRect[]> }[]>([])

  const saveToUndoStack = useCallback(() => {
    undoStackRef.current.push({
      annotations: new Map(annotations),
      highlights: new Map(highlights)
    })
    // Limit undo stack size
    if (undoStackRef.current.length > 50) {
      undoStackRef.current.shift()
    }
  }, [annotations, highlights])

  // Debounced save to file
  const scheduleSave = useCallback(() => {
    if (!filePathRef.current) return
    pendingSaveRef.current = true

    if (saveTimeoutRef.current) {
      clearTimeout(saveTimeoutRef.current)
    }

    saveTimeoutRef.current = setTimeout(async () => {
      if (!filePathRef.current || !pendingSaveRef.current) return
      pendingSaveRef.current = false

      try {
        // Convert Maps to Records for serialization
        const annotationsRecord: Record<number, Annotation[]> = {}
        annotations.forEach((value, key) => {
          annotationsRecord[key] = value
        })

        const highlightsRecord: Record<number, HighlightRect[]> = {}
        highlights.forEach((value, key) => {
          highlightsRecord[key] = value
        })

        await window.api.pdfAnnotationsWrite({
          filePath: filePathRef.current,
          annotations: annotationsRecord,
          highlights: highlightsRecord
        })
      } catch (error) {
        console.error('Failed to save annotations:', error)
      }
    }, SAVE_DEBOUNCE_MS)
  }, [annotations, highlights])

  // Load annotations from file
  const loadAnnotations = useCallback(async (filePath: string) => {
    filePathRef.current = filePath
    setIsLoading(true)

    try {
      const data = await window.api.pdfAnnotationsRead(filePath)

      // Convert Records back to Maps
      const annotationsMap = new Map<number, Annotation[]>()
      if (data.annotations) {
        Object.entries(data.annotations).forEach(([key, value]) => {
          annotationsMap.set(Number(key), value as Annotation[])
        })
      }

      const highlightsMap = new Map<number, HighlightRect[]>()
      if (data.highlights) {
        Object.entries(data.highlights).forEach(([key, value]) => {
          const normalized = (value as HighlightRect[]).map((rect) => ({
            ...rect,
            color: rect.color ?? HIGHLIGHTER_COLOR,
            opacity: rect.opacity ?? HIGHLIGHTER_OPACITY,
            thickness: rect.thickness ?? HIGHLIGHTER_WIDTH,
            style: rect.style ?? 'highlight',
            groupId: rect.groupId ?? generateId()
          }))
          highlightsMap.set(Number(key), normalized)
        })
      }

      setAnnotations(annotationsMap)
      setHighlights(highlightsMap)
      undoStackRef.current = []
    } catch (error) {
      console.error('Failed to load annotations:', error)
      setAnnotations(new Map())
      setHighlights(new Map())
    } finally {
      setIsLoading(false)
    }
  }, [])

  // Manual save (for external calls)
  const saveAnnotations = useCallback(async () => {
    if (!filePathRef.current) return

    try {
      const annotationsRecord: Record<number, Annotation[]> = {}
      annotations.forEach((value, key) => {
        annotationsRecord[key] = value
      })

      const highlightsRecord: Record<number, HighlightRect[]> = {}
      highlights.forEach((value, key) => {
        highlightsRecord[key] = value
      })

      await window.api.pdfAnnotationsWrite({
        filePath: filePathRef.current,
        annotations: annotationsRecord,
        highlights: highlightsRecord
      })
    } catch (error) {
      console.error('Failed to save annotations:', error)
    }
  }, [annotations, highlights])

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (saveTimeoutRef.current) {
        clearTimeout(saveTimeoutRef.current)
      }
    }
  }, [])

  const startStroke = useCallback(
    (pageNumber: number, point: Point) => {
      if (tool === 'select' || tool === 'text' || tool === 'eraser') return

      const color = tool === 'highlighter' ? highlightColor : penColor
      const width = tool === 'highlighter' ? highlightWidth : penWidth

      const newStroke: Stroke = {
        id: generateId(),
        pageNumber,
        points: [point],
        color,
        width,
        timestamp: Date.now()
      }

      setActiveStroke(newStroke)
    },
    [tool, penColor, penWidth, highlightColor, highlightWidth]
  )

  const continueStroke = useCallback((point: Point) => {
    setActiveStroke((current) => {
      if (!current) return null
      return {
        ...current,
        points: [...current.points, point]
      }
    })
  }, [])

  const endStroke = useCallback(() => {
    if (!activeStroke || activeStroke.points.length < 2) {
      setActiveStroke(null)
      return
    }

    saveToUndoStack()

    const { pageNumber } = activeStroke

    setAnnotations((current) => {
      const newMap = new Map(current)
      const pageAnnotations = newMap.get(pageNumber) || []

      const newAnnotation: Annotation = {
        id: generateId(),
        pageNumber,
        type: tool === 'highlighter' ? 'highlight' : 'stroke',
        strokes: [activeStroke],
        color: activeStroke.color,
        createdAt: Date.now(),
        updatedAt: Date.now()
      }

      newMap.set(pageNumber, [...pageAnnotations, newAnnotation])
      return newMap
    })

    setActiveStroke(null)
    scheduleSave()
  }, [activeStroke, tool, saveToUndoStack, scheduleSave])

  const eraseAt = useCallback(
    (pageNumber: number, point: Point) => {
      setAnnotations((current) => {
        const pageAnnotations = current.get(pageNumber)
        if (!pageAnnotations || pageAnnotations.length === 0) return current

        const newAnnotations = pageAnnotations.filter((annotation) => {
          // Check if any stroke in the annotation is near the erase point
          return !annotation.strokes.some((stroke) =>
            isPointNearStroke(point, stroke.points, ERASER_RADIUS)
          )
        })

        if (newAnnotations.length === pageAnnotations.length) return current

        saveToUndoStack()
        const newMap = new Map(current)
        newMap.set(pageNumber, newAnnotations)
        scheduleSave()
        return newMap
      })
    },
    [saveToUndoStack, scheduleSave]
  )

  const addHighlights = useCallback(
    (pageNumber: number, rects: HighlightRect[]) => {
      if (!rects || rects.length === 0) return null

      saveToUndoStack()

      const groupId = generateId()
      const styledRects = rects.map((rect) => ({
        ...rect,
        color: rect.color ?? highlightColor,
        opacity: rect.opacity ?? highlightOpacity,
        thickness: rect.thickness ?? highlightWidth,
        style: rect.style ?? highlightStyle,
        groupId
      }))

      setHighlights((curr) => {
        const next = new Map(curr)
        const existing = next.get(pageNumber) || []
        const filteredExisting = existing.filter(
          (e) => !styledRects.some((r) => isSameRect(e, r))
        )
        const dedupedToAdd: HighlightRect[] = []
        for (const r of styledRects) {
          const dup = filteredExisting.some((e) => isSameRect(e, r)) || dedupedToAdd.some((e) => isSameRect(e, r))
          if (!dup) dedupedToAdd.push(r)
        }
        if (dedupedToAdd.length === 0) return curr
        next.set(pageNumber, [...filteredExisting, ...dedupedToAdd])
        return next
      })

      scheduleSave()

      return groupId
    },
    [saveToUndoStack, scheduleSave, highlightColor, highlightOpacity, highlightWidth, highlightStyle]
  )

  const addTextAnnotation = useCallback((pageNumber: number, textBox: TextBoxAnnotation) => {
    if (!textBox) return null

    saveToUndoStack()

    const annotationId = generateId()
    const timestamp = Date.now()
    const nextTextBox: TextBoxAnnotation = {
      ...textBox,
      x: Math.max(0, textBox.x),
      y: Math.max(0, textBox.y),
      width: Math.max(TEXT_BOX_MIN_WIDTH, textBox.width),
      height: Math.max(TEXT_BOX_MIN_HEIGHT, textBox.height)
    }

    setAnnotations((current) => {
      const next = new Map(current)
      const pageAnnotations = next.get(pageNumber) || []
      const annotation: Annotation = {
        id: annotationId,
        pageNumber,
        type: 'text',
        strokes: [],
        color: nextTextBox.style.textColor,
        textBox: nextTextBox,
        createdAt: timestamp,
        updatedAt: timestamp
      }
      next.set(pageNumber, [...pageAnnotations, annotation])
      return next
    })

    scheduleSave()
    return annotationId
  }, [saveToUndoStack, scheduleSave])

  const updateTextAnnotation = useCallback((annotationId: string, updates: TextBoxAnnotationUpdates) => {
    if (!annotationId) return

    setAnnotations((current) => {
      const next = new Map(current)
      let changed = false

      next.forEach((pageAnnotations, pageNumber) => {
        const updated = pageAnnotations.map((annotation) => {
          if (annotation.id !== annotationId || annotation.type !== 'text' || !annotation.textBox) {
            return annotation
          }
          changed = true
          return {
            ...annotation,
            color: updates.style?.textColor ?? annotation.color,
            textBox: {
              ...annotation.textBox,
              ...updates,
              x: Math.max(0, updates.x ?? annotation.textBox.x),
              y: Math.max(0, updates.y ?? annotation.textBox.y),
              width: Math.max(TEXT_BOX_MIN_WIDTH, updates.width ?? annotation.textBox.width),
              height: Math.max(TEXT_BOX_MIN_HEIGHT, updates.height ?? annotation.textBox.height),
              style: {
                ...annotation.textBox.style,
                ...(updates.style ?? {})
              }
            },
            updatedAt: Date.now()
          }
        })
        next.set(pageNumber, updated)
      })

      if (!changed) return current
      return next
    })

    scheduleSave()
  }, [scheduleSave])

  const moveAnnotation = useCallback((annotationId: string, delta: Point) => {
    if (!annotationId) return
    if (!Number.isFinite(delta.x) || !Number.isFinite(delta.y)) return
    if (Math.abs(delta.x) < 0.0001 && Math.abs(delta.y) < 0.0001) return

    setAnnotations((current) => {
      const next = new Map(current)
      let changed = false

      next.forEach((pageAnnotations, pageNumber) => {
        const updated = pageAnnotations.map((annotation) => {
          if (annotation.id !== annotationId) return annotation
          changed = true
          if (annotation.type === 'text' && annotation.textBox) {
            return {
              ...annotation,
              textBox: {
                ...annotation.textBox,
                x: Math.max(0, annotation.textBox.x + delta.x),
                y: Math.max(0, annotation.textBox.y + delta.y)
              },
              updatedAt: Date.now()
            }
          }
          if (annotation.strokes.length === 0) return annotation
          return {
            ...annotation,
            strokes: annotation.strokes.map((stroke) => ({
              ...stroke,
              points: stroke.points.map((point) => ({
                x: point.x + delta.x,
                y: point.y + delta.y
              }))
            })),
            updatedAt: Date.now()
          }
        })
        next.set(pageNumber, updated)
      })

      if (!changed) return current
      return next
    })

    scheduleSave()
  }, [scheduleSave])

  const deleteAnnotation = useCallback((annotationId: string) => {
    if (!annotationId) return
    saveToUndoStack()
    setAnnotations((current) => {
      const next = new Map(current)
      let changed = false
      next.forEach((pageAnnotations, pageNumber) => {
        const filtered = pageAnnotations.filter((annotation) => annotation.id !== annotationId)
        if (filtered.length !== pageAnnotations.length) {
          changed = true
        }
        if (filtered.length === 0) {
          next.delete(pageNumber)
        } else {
          next.set(pageNumber, filtered)
        }
      })
      if (!changed) return current
      return next
    })
    scheduleSave()
  }, [saveToUndoStack, scheduleSave])

  const updateHighlightGroup = useCallback(
    (
      groupId: string,
      updates: Partial<Pick<HighlightRect, 'color' | 'opacity' | 'thickness' | 'style'>>
    ) => {
      if (!groupId) return
      saveToUndoStack()
      setHighlights((curr) => {
        const next = new Map(curr)
        let changed = false
        next.forEach((rects, pageNumber) => {
          const updated = rects.map((rect) => {
            if (rect.groupId !== groupId) return rect
            changed = true
            return { ...rect, ...updates }
          })
          next.set(pageNumber, updated)
        })
        if (!changed) return curr
        return next
      })
      scheduleSave()
    },
    [saveToUndoStack, scheduleSave]
  )

  const deleteHighlightGroup = useCallback(
    (groupId: string) => {
      if (!groupId) return
      saveToUndoStack()
      setHighlights((curr) => {
        const next = new Map(curr)
        let changed = false
        next.forEach((rects, pageNumber) => {
          const filtered = rects.filter((rect) => rect.groupId !== groupId)
          if (filtered.length !== rects.length) {
            changed = true
          }
          if (filtered.length === 0) {
            next.delete(pageNumber)
          } else {
            next.set(pageNumber, filtered)
          }
        })
        if (!changed) return curr
        return next
      })
      scheduleSave()
    },
    [saveToUndoStack, scheduleSave]
  )

  const clearPage = useCallback(
    (pageNumber: number) => {
      const hasAnnotations = annotations.has(pageNumber)
      const hasHighlights = highlights.has(pageNumber)

      if (!hasAnnotations && !hasHighlights) return

      saveToUndoStack()

      if (hasAnnotations) {
        setAnnotations((current) => {
          const newMap = new Map(current)
          newMap.delete(pageNumber)
          return newMap
        })
      }

      if (hasHighlights) {
        setHighlights((current) => {
          const newMap = new Map(current)
          newMap.delete(pageNumber)
          return newMap
        })
      }

      scheduleSave()
    },
    [annotations, highlights, saveToUndoStack, scheduleSave]
  )

  const clearAll = useCallback(() => {
    if (annotations.size === 0 && highlights.size === 0) return

    saveToUndoStack()
    setAnnotations(new Map())
    setHighlights(new Map())
    scheduleSave()
  }, [annotations, highlights, saveToUndoStack, scheduleSave])

  const undo = useCallback(() => {
    const previousState = undoStackRef.current.pop()
    if (previousState) {
      setAnnotations(previousState.annotations)
      setHighlights(previousState.highlights)
      scheduleSave()
    }
  }, [scheduleSave])

  const getPageAnnotations = useCallback(
    (pageNumber: number): Annotation[] => {
      return annotations.get(pageNumber) || []
    },
    [annotations]
  )

  const getPageHighlights = useCallback(
    (pageNumber: number): HighlightRect[] => {
      return highlights.get(pageNumber) || []
    },
    [highlights]
  )

  return {
    annotations,
    highlights,
    activeStroke,
    tool,
    penColor,
    penWidth,
    highlightColor,
    highlightOpacity,
    highlightWidth,
    highlightStyle,
    isLoading,
    setTool,
    setPenColor,
    setPenWidth,
    setHighlightColor,
    setHighlightOpacity,
    setHighlightWidth,
    setHighlightStyle,
    startStroke,
    continueStroke,
    endStroke,
    eraseAt,
    addHighlights,
    updateHighlightGroup,
    addTextAnnotation,
    updateTextAnnotation,
    moveAnnotation,
    deleteAnnotation,
    deleteHighlightGroup,
    clearPage,
    clearAll,
    undo,
    getPageAnnotations,
    getPageHighlights,
    loadAnnotations,
    saveAnnotations
  }
}
