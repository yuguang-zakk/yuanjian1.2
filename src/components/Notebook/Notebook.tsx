import React, { useCallback, useEffect, useRef, useState } from 'react'
import NotebookEditor from './NotebookEditor'
import { NotebookOutline } from './NotebookOutline'
import './Notebook.css'

export type NotebookEntry = {
  id: string
  title: string
  createdAt: number
  updatedAt: number
}

interface NotebookProps {
  noteId?: string
  noteTitle?: string
  onNoteReady?: (note: NotebookEntry) => void
  onNoteTitleChange?: (payload: { id: string; title: string; updatedAt: number }) => void
  onFilesystemChange?: () => void
  onSaveStateChange?: (state: 'idle' | 'saving' | 'saved' | 'error') => void
  onSaveMeta?: (payload: { id: string; updatedAt: number }) => void
  onStatsChange?: (payload: { wordCount: number; charCount: number }) => void
  showOutline?: boolean
}

const Notebook: React.FC<NotebookProps> = ({
  noteId,
  noteTitle,
  onNoteReady,
  onNoteTitleChange,
  onFilesystemChange,
  onSaveStateChange,
  onSaveMeta,
  onStatsChange,
  showOutline = true
}) => {
  const [activeNote, setActiveNote] = useState<NotebookEntry | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [editorHost, setEditorHost] = useState<unknown | null>(null)
  const lastLoadedIdRef = useRef<string | null>(null)
  const hasOutlineHost =
    showOutline && Boolean((editorHost as { std?: unknown } | null)?.std)

  const createNote = useCallback(async (overrideId?: string, overrideTitle?: string) => {
    const id = overrideId ?? crypto.randomUUID()
    const now = Date.now()
    const updated = await window.api.notebookUpsertMeta({
      id,
      title: overrideTitle ?? '',
      createdAt: now,
      updatedAt: now
    })
    return updated.find(note => note.id === id) ?? {
      id,
      title: overrideTitle ?? '',
      createdAt: now,
      updatedAt: now
    }
  }, [])

  useEffect(() => {
    let active = true

    const loadNote = async () => {
      if (noteId && lastLoadedIdRef.current === noteId && activeNote) {
        setIsLoading(false)
        return
      }
      setIsLoading(true)
      setError(null)
      try {
        let nextNote: NotebookEntry | null = null

        if (noteId) {
          const now = Date.now()
          nextNote = {
            id: noteId,
            title: noteTitle ?? '',
            createdAt: now,
            updatedAt: now
          }
          // Best-effort ensure the note exists without blocking UI.
          window.api.notebookUpsertMeta({
            id: noteId,
            title: noteTitle ?? '',
            createdAt: now,
            updatedAt: now
          }).catch(error => {
            console.error('Notebook ensure note failed:', error)
          })
        } else {
          nextNote = await createNote()
          onFilesystemChange?.()
        }

        if (active && nextNote) {
          setActiveNote(nextNote)
          lastLoadedIdRef.current = nextNote.id
          onNoteReady?.(nextNote)
        }
      } catch (err) {
        console.error('Notebook load error:', err)
        if (active) setError('Failed to load notebook.')
      } finally {
        if (active) setIsLoading(false)
      }
    }

    loadNote()

    return () => {
      active = false
    }
  }, [createNote, noteId, noteTitle, onNoteReady, onFilesystemChange])

  const handleTitleChange = useCallback(
    (payload: { id: string; title: string; updatedAt: number }) => {
      setActiveNote(prev => {
        if (!prev || prev.id !== payload.id) return prev
        return { ...prev, title: payload.title, updatedAt: payload.updatedAt }
      })
      onNoteTitleChange?.(payload)
      onFilesystemChange?.()
    },
    [onNoteTitleChange, onFilesystemChange]
  )

  const handleSaved = useCallback(
    (payload: { id: string; updatedAt: number }) => {
      setActiveNote(prev => {
        if (!prev || prev.id !== payload.id) return prev
        return { ...prev, updatedAt: payload.updatedAt }
      })
      onSaveMeta?.(payload)
    },
    [onSaveMeta]
  )

  return (
    <div className="notebook">
      {isLoading && <div className="notebook-state">Loading notebook...</div>}
      {!isLoading && error && <div className="notebook-state error">{error}</div>}
      {!isLoading && !error && activeNote && (
        <div className="notebook-layout">
          <div className="notebook-editor-root">
            <NotebookEditor
              noteId={activeNote.id}
              title={activeNote.title}
              onSaved={handleSaved}
              onTitleChange={handleTitleChange}
              onSaveStateChange={onSaveStateChange}
              onEditorHostChange={setEditorHost}
              onStatsChange={onStatsChange}
            />
          </div>
          {hasOutlineHost && (
            <div className="notebook-outline-viewer">
              <NotebookOutline editorHost={editorHost} />
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export default Notebook
