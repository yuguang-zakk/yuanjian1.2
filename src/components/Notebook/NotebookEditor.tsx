import React, { useEffect, useRef } from 'react'
import type { Store } from '@blocksuite/affine/store'
import { loadStoreFromSnapshot, createEditorContainer } from '../../blocksuite/runtime'
import { NOTEBOOK_CONFIG } from './constants'

interface NotebookEditorProps {
  noteId: string
  title: string
  onSaved?: (payload: { id: string; updatedAt: number }) => void
  onTitleChange?: (payload: { id: string; title: string; updatedAt: number }) => void
  onSaveStateChange?: (state: 'idle' | 'saving' | 'saved' | 'error') => void
  onEditorHostChange?: (host: unknown | null) => void
  onStatsChange?: (payload: { wordCount: number; charCount: number }) => void
}

const NotebookEditor: React.FC<NotebookEditorProps> = ({
  noteId,
  title,
  onSaved,
  onTitleChange,
  onSaveStateChange,
  onEditorHostChange,
  onStatsChange
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const editorRef = useRef<HTMLElement | null>(null)
  const currentDocIdRef = useRef<string | null>(null)
  const docRef = useRef<Store | null>(null)
  const cleanupRef = useRef<(() => void) | null>(null)
  const saveTimerRef = useRef<number | null>(null)
  const hostRetryRef = useRef<number | null>(null)
  const lastHostRef = useRef<unknown | null>(null)
  const loadTokenRef = useRef(0)
  const lastTitleRef = useRef(title)
  const hasUserEditRef = useRef(false)
  const isHydratingRef = useRef(false)
  const hydrateTimerRef = useRef<number | null>(null)

  useEffect(() => {
    lastTitleRef.current = title
  }, [title])

  const clearHostRetry = () => {
    if (hostRetryRef.current) {
      window.clearTimeout(hostRetryRef.current)
      hostRetryRef.current = null
    }
  }

  const notifyEditorHost = (host: unknown | null) => {
    if (lastHostRef.current === host) return
    lastHostRef.current = host
    onEditorHostChange?.(host)
  }

  const scheduleHostRetry = (editor: HTMLElement | null, attempt = 0) => {
    if (!editor) {
      notifyEditorHost(null)
      return
    }
    const host = (editor as any).host ?? null
    if (host) {
      notifyEditorHost(host)
      return
    }
    if (attempt >= 10) {
      notifyEditorHost(null)
      return
    }
    clearHostRetry()
    hostRetryRef.current = window.setTimeout(() => {
      scheduleHostRetry(editor, attempt + 1)
    }, 120)
  }

  const attachEditor = (doc: Store, docId: string) => {
    if (!containerRef.current) return

    const shouldRecreate =
      !editorRef.current || currentDocIdRef.current !== docId
    if (shouldRecreate && editorRef.current) {
      containerRef.current.removeChild(editorRef.current)
      editorRef.current = null
      notifyEditorHost(null)
    }

    if (!editorRef.current) {
      const editor = createEditorContainer(doc)
      editorRef.current = editor
      containerRef.current.appendChild(editor)
      scheduleHostRetry(editor)
    } else {
      const editor = editorRef.current as any
      editor.doc = doc
      scheduleHostRetry(editorRef.current)
    }
    currentDocIdRef.current = docId
  }

  const scheduleSave = (doc: Store, docId: string) => {
    if (!hasUserEditRef.current) return
    onSaveStateChange?.('saving')
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current)
    saveTimerRef.current = window.setTimeout(async () => {
      await saveDoc(doc, docId)
    }, NOTEBOOK_CONFIG.AUTO_SAVE_DELAY_MS)
  }

  const resolveDocTitle = (doc: Store) => {
    const metaTitle =
      (typeof doc?.meta?.title === 'string' && doc.meta.title.trim()) || ''
    if (metaTitle) {
      return metaTitle.slice(0, NOTEBOOK_CONFIG.MAX_TITLE_LENGTH)
    }
    const rawTitle = doc?.root?.title
    if (rawTitle && typeof rawTitle.toString === 'function') {
      const text = rawTitle.toString().trim()
      if (text) {
        return text.slice(0, NOTEBOOK_CONFIG.MAX_TITLE_LENGTH)
      }
    }
    const fallback = title.trim()
    if (fallback) {
      return fallback.slice(0, NOTEBOOK_CONFIG.MAX_TITLE_LENGTH)
    }
    return ''
  }

  const extractTextFromBlock = (block: any, acc: string[] = []) => {
    if (!block || typeof block !== 'object') return acc
    const props = block.props as Record<string, any> | undefined
    const delta = props?.text?.delta
    if (Array.isArray(delta)) {
      for (const op of delta) {
        const insert = op && typeof op === 'object' ? op.insert : null
        if (typeof insert === 'string') {
          acc.push(insert)
        }
      }
      acc.push('\n')
    }
    const children = Array.isArray(block.children) ? block.children : []
    children.forEach(child => extractTextFromBlock(child, acc))
    return acc
  }

  const computeStats = (snapshot: any | null) => {
    if (!snapshot || typeof snapshot !== 'object') {
      return { wordCount: 0, charCount: 0 }
    }
    const blocks = (snapshot as any).blocks ?? snapshot
    const parts = extractTextFromBlock(blocks, [])
    const text = parts.join('').replace(/\s+/g, ' ').trim()
    if (!text) return { wordCount: 0, charCount: 0 }
    const words = text.split(' ').filter(Boolean)
    return { wordCount: words.length, charCount: text.length }
  }

  const saveDoc = async (docOverride?: Store | null, docIdOverride?: string | null) => {
    if (!hasUserEditRef.current) return
    const doc = docOverride ?? docRef.current
    const docId = docIdOverride ?? currentDocIdRef.current ?? noteId
    if (!doc || !docId) return
    try {
      const resolvedTitle = resolveDocTitle(doc)
      const transformer = doc.getTransformer()
      const snapshot = transformer.docToSnapshot(doc)
      if (!snapshot) return
      onStatsChange?.(computeStats(snapshot))
      await window.api.notebookWrite({
        id: docId,
        title: resolvedTitle,
        snapshot,
        yjsUpdate: null
      })
      const updatedAt = Date.now()
      onSaveStateChange?.('saved')
      onSaved?.({ id: docId, updatedAt })
      if (resolvedTitle !== lastTitleRef.current) {
        lastTitleRef.current = resolvedTitle
        onTitleChange?.({ id: docId, title: resolvedTitle, updatedAt })
      }
    } catch (error) {
      console.error('Save failed:', error)
      onSaveStateChange?.('error')
    }
  }

  const detachListeners = () => {
    if (cleanupRef.current) {
      cleanupRef.current()
      cleanupRef.current = null
    }
  }

  const attachListeners = (doc: Store, docId: string) => {
    const disposers: Array<() => void> = []
    const ydoc = doc.doc.spaceDoc
    if (ydoc) {
      const handleUpdate = () => {
        if (isHydratingRef.current) return
        hasUserEditRef.current = true
        scheduleSave(doc, docId)
      }
      ydoc.on('update', handleUpdate)
      disposers.push(() => ydoc.off('update', handleUpdate))
    }

    const meta = doc.doc.workspace.meta
    const subscription = meta.docMetaUpdated.subscribe(() => {
      if (isHydratingRef.current) return
      hasUserEditRef.current = true
      scheduleSave(doc, docId)
    })
    disposers.push(() => subscription.unsubscribe())

    cleanupRef.current = () => {
      disposers.forEach(dispose => dispose())
    }
  }

  useEffect(() => {
    return () => {
      void saveDoc(docRef.current, currentDocIdRef.current)
      detachListeners()
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current)
      if (hydrateTimerRef.current) window.clearTimeout(hydrateTimerRef.current)
      clearHostRetry()
      if (editorRef.current && containerRef.current) {
        containerRef.current.removeChild(editorRef.current)
        editorRef.current = null
        notifyEditorHost(null)
        currentDocIdRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    let active = true
    const token = ++loadTokenRef.current

    const loadNote = async () => {
      detachListeners()
      if (hydrateTimerRef.current) {
        window.clearTimeout(hydrateTimerRef.current)
        hydrateTimerRef.current = null
      }
      notifyEditorHost(null)
      onSaveStateChange?.('idle')
      hasUserEditRef.current = false
      isHydratingRef.current = true
      let doc: Store
      try {
        const response = await window.api.notebookRead(noteId)
        onStatsChange?.(computeStats(response?.snapshot ?? null))
        const result = await loadStoreFromSnapshot({
          id: noteId,
          title,
          snapshot: response?.snapshot ?? null,
          yjsUpdate: response?.yjsUpdate ?? null
        })
        doc = result.store
      } catch (error) {
        console.error('Notebook load failed, falling back to empty doc:', error)
        onStatsChange?.({ wordCount: 0, charCount: 0 })
        const result = await loadStoreFromSnapshot({
          id: noteId,
          title,
          snapshot: null,
          yjsUpdate: null
        })
        doc = result.store
      }

      if (!active || token !== loadTokenRef.current) return
      if (!doc) return
      attachEditor(doc, noteId)
      docRef.current = doc
      attachListeners(doc, noteId)
      hydrateTimerRef.current = window.setTimeout(() => {
        isHydratingRef.current = false
      }, 0)
    }

    loadNote()

    return () => {
      active = false
      void saveDoc(docRef.current, currentDocIdRef.current)
      detachListeners()
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current)
      if (hydrateTimerRef.current) window.clearTimeout(hydrateTimerRef.current)
      clearHostRetry()
    }
  }, [noteId])

  return (
    <div className="notebook-editor-container" ref={containerRef} />
  )
}

export default NotebookEditor
