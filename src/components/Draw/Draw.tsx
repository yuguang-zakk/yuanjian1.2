import React, { useEffect, useMemo, useState, useCallback, useRef } from 'react'
import './Draw.css'

import { useTheme } from '@/contexts/ThemeContext'
import {
  type ExcalidrawElement,
  type AppState,
  type BinaryFiles,
  type ExcalidrawData,
  type DrawFile,
  normalizeAppState,
  normalizeInitialData,
  sanitizeAppStateForSave,
  toSerializable,
  createDrawFile,
  loadDraw,
  saveDraw
} from '@/lib/draw/engine'

interface DrawProps {
  drawId?: string
  onDrawReady?: (draw: { id: string; title: string }) => void
  onDrawTitleChange?: (payload: { id: string; title: string; updatedAt: number }) => void
  onFilesystemChange?: () => void
}

const AUTOSAVE_DEBOUNCE_MS = 2000

export const Draw: React.FC<DrawProps> = ({
  drawId,
  onDrawReady,
  onDrawTitleChange,
  onFilesystemChange
}) => {
  const { theme } = useTheme()
  const [ExcalidrawComponent, setExcalidrawComponent] = useState<React.ComponentType<any> | null>(null)
  const [initialData, setInitialData] = useState<ExcalidrawData | null>(null)
  const [currentDrawId, setCurrentDrawId] = useState<string | null>(null)
  const [currentTitle, setCurrentTitle] = useState<string>('Untitled')
  const [hasLoaded, setHasLoaded] = useState(false)
  const [isLoading, setIsLoading] = useState(true)
  const saveTimeoutRef = useRef<NodeJS.Timeout | null>(null)
  const loadingTimerRef = useRef<NodeJS.Timeout | null>(null)
  const onDrawReadyRef = useRef(onDrawReady)
  const onFilesystemChangeRef = useRef(onFilesystemChange)
  const lastTitleRef = useRef<string>('')
  const excalidrawAPIRef = useRef<any>(null)
  const apiReadyRef = useRef(false)
  const pendingSceneRef = useRef<ExcalidrawData | null>(null)
  const applyingSceneRef = useRef(false)
  const excalidrawTheme = theme === 'dark' ? 'dark' : 'light'

  useEffect(() => {
    let cancelled = false
    const loadExcalidraw = async () => {
      try {
        const moduleName = '@excalidraw/excalidraw'
        const loaded = await import(/* @vite-ignore */ moduleName)
        const Component =
          (loaded as { Excalidraw?: React.ComponentType<any>; default?: React.ComponentType<any> }).Excalidraw ??
          (loaded as { default?: React.ComponentType<any> }).default ??
          null
        if (!cancelled) {
          setExcalidrawComponent(() => Component)
        }
      } catch (error) {
        console.warn('Excalidraw module is unavailable in this environment.', error)
        if (!cancelled) {
          setExcalidrawComponent(null)
        }
      }
    }
    void loadExcalidraw()
    return () => {
      cancelled = true
    }
  }, [])

  const fallbackInitialData = useMemo(() => {
    return {
      elements: [],
      appState: normalizeAppState({ theme: excalidrawTheme }),
      files: {}
    }
  }, [excalidrawTheme])

  const applyThemeToScene = useCallback(
    (scene: ExcalidrawData): ExcalidrawData => {
      return {
        ...scene,
        appState: {
          ...normalizeAppState(scene.appState),
          theme: excalidrawTheme
        }
      }
    },
    [excalidrawTheme]
  )

  useEffect(() => {
    onDrawReadyRef.current = onDrawReady
  }, [onDrawReady])

  useEffect(() => {
    onFilesystemChangeRef.current = onFilesystemChange
  }, [onFilesystemChange])

  const applySceneToApi = useCallback((scene: ExcalidrawData) => {
    const api = excalidrawAPIRef.current
    if (!api || !apiReadyRef.current) return false
    applyingSceneRef.current = true
    api.updateScene({
      elements: scene.elements,
      appState: scene.appState,
      files: scene.files,
      commitToHistory: false
    })
    api.history.clear()
    applyingSceneRef.current = false
    return true
  }, [])

  useEffect(() => {
    const api = excalidrawAPIRef.current
    if (!api || !apiReadyRef.current) return
    applyingSceneRef.current = true
    api.updateScene({
      appState: { theme: excalidrawTheme },
      commitToHistory: false
    })
    applyingSceneRef.current = false
  }, [excalidrawTheme])

  // Load drawing data when drawId changes
  useEffect(() => {
    const loadDrawing = async () => {
      if (loadingTimerRef.current) {
        clearTimeout(loadingTimerRef.current)
      }
      setHasLoaded(false)
      setIsLoading(false)
      loadingTimerRef.current = setTimeout(() => {
        setIsLoading(true)
      }, 120)
      if (!drawId) {
        // Create new drawing
        const id = crypto.randomUUID()
        const title = 'Untitled Drawing'
        const newDraw: DrawFile = createDrawFile(id, title)
        await saveDraw(id, newDraw)
        const normalized = normalizeInitialData(newDraw.excalidrawData)
        const themed = applyThemeToScene(normalized)
        pendingSceneRef.current = themed
        setInitialData(themed)
        setCurrentDrawId(id)
        setCurrentTitle(title)
        lastTitleRef.current = title
        if (applySceneToApi(themed)) {
          pendingSceneRef.current = null
          setHasLoaded(true)
        }
        if (loadingTimerRef.current) {
          clearTimeout(loadingTimerRef.current)
        }
        setIsLoading(false)
        onDrawReadyRef.current?.({ id, title })
        onFilesystemChangeRef.current?.()
        return
      }

      // Load existing drawing
      try {
        const drawFile = await loadDraw(drawId)
        if (drawFile) {
          const normalized = normalizeInitialData(drawFile.excalidrawData)
          const themed = applyThemeToScene(normalized)
          pendingSceneRef.current = themed
          setInitialData(themed)
          setCurrentDrawId(drawFile.id)
          setCurrentTitle(drawFile.title)
          lastTitleRef.current = drawFile.title
          if (applySceneToApi(themed)) {
            pendingSceneRef.current = null
            setHasLoaded(true)
          }
          if (loadingTimerRef.current) {
            clearTimeout(loadingTimerRef.current)
          }
          setIsLoading(false)
          onDrawReadyRef.current?.({ id: drawFile.id, title: drawFile.title })
        } else {
          if (loadingTimerRef.current) {
            clearTimeout(loadingTimerRef.current)
          }
          setIsLoading(false)
        }
      } catch (error) {
        console.error('Failed to load drawing:', error)
        if (loadingTimerRef.current) {
          clearTimeout(loadingTimerRef.current)
        }
        setIsLoading(false)
      }
    }

    loadDrawing()
    return () => {
      if (loadingTimerRef.current) {
        clearTimeout(loadingTimerRef.current)
      }
    }
  }, [drawId, applySceneToApi])

  // Debounced save function
  const saveDrawing = useCallback(
    (elements: readonly ExcalidrawElement[], appState: Partial<AppState>, files: BinaryFiles) => {
      if (!currentDrawId) return

      // Clear existing timeout
      if (saveTimeoutRef.current) {
        clearTimeout(saveTimeoutRef.current)
      }

      // Set new timeout for debounced save
      const timeoutId = setTimeout(async () => {
        try {
          const now = Date.now()
          const drawFile: DrawFile = {
            id: currentDrawId,
            title: currentTitle,
            createdAt: now, // Will be preserved by backend
            updatedAt: now,
            excalidrawData: {
              elements,
              appState: sanitizeAppStateForSave(appState),
              files
            }
          }

          const safeDrawFile = toSerializable(drawFile)
          await saveDraw(currentDrawId, safeDrawFile)
          if (currentTitle !== lastTitleRef.current) {
            lastTitleRef.current = currentTitle
            onDrawTitleChange?.({ id: currentDrawId, title: currentTitle, updatedAt: now })
          }
        } catch (error) {
          console.error('Failed to save drawing:', error)
        }
      }, AUTOSAVE_DEBOUNCE_MS)

      saveTimeoutRef.current = timeoutId
    },
    [currentDrawId, currentTitle, onDrawTitleChange]
  )

  // Handle changes to the Excalidraw scene
  const handleChange = useCallback(
    (elements: readonly ExcalidrawElement[], appState: AppState, files: BinaryFiles) => {
      if (!hasLoaded || applyingSceneRef.current) return
      saveDrawing(elements, appState, files)
    },
    [hasLoaded, saveDrawing]
  )

  return (
    <div className="draw-container">
      {isLoading && (
        <div className="draw-loading-overlay">
          <div className="draw-loading-spinner">Loading drawing...</div>
        </div>
      )}
      {ExcalidrawComponent ? (
        <ExcalidrawComponent
          initialData={initialData ?? fallbackInitialData}
          UIOptions={{
            canvasActions: {
              toggleTheme: false
            }
          }}
          excalidrawAPI={api => {
            excalidrawAPIRef.current = api
            if (!apiReadyRef.current) {
              apiReadyRef.current = true
            }
            if (pendingSceneRef.current) {
              const pending = pendingSceneRef.current
              requestAnimationFrame(() => {
                if (applySceneToApi(pending)) {
                  pendingSceneRef.current = null
                  setHasLoaded(true)
                }
              })
            }
          }}
          onChange={handleChange}
        />
      ) : (
        <div className="draw-loading-overlay">
          <div className="draw-loading-spinner">Drawing module unavailable.</div>
        </div>
      )}
    </div>
  )
}
