import React, { useEffect, useRef } from 'react'
import { Text, type Store } from '@blocksuite/affine/store'
import * as Y from 'yjs'
import { loadStoreFromSnapshot, createEditorContainer } from '../../blocksuite/runtime'

interface CommentEditorProps {
  commentId: string
  snapshot: unknown | null
  initialText?: string
  onSnapshotChange: (payload: { snapshot: unknown | null; text: string }) => void
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

const extractTextFromBlock = (block: unknown, parts: string[]) => {
  if (!isRecord(block)) return
  const props = isRecord(block.props) ? block.props : null
  const text = props && isRecord(props.text) ? props.text : null
  const delta = text && Array.isArray(text.delta) ? text.delta : null
  if (delta) {
    for (const op of delta) {
      if (!isRecord(op)) continue
      if (typeof op.insert === 'string') {
        parts.push(op.insert)
      }
    }
    parts.push('\n')
  }
  const children = Array.isArray(block.children) ? block.children : []
  children.forEach((child) => extractTextFromBlock(child, parts))
}

const snapshotToPlainText = (snapshot: unknown | null) => {
  if (!isRecord(snapshot) || !isRecord(snapshot.blocks)) return ''
  const parts: string[] = []
  extractTextFromBlock(snapshot.blocks, parts)
  return parts
    .join('')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

const seedDocWithInitialText = (doc: Store, initialText: string) => {
  const normalized = initialText.trim()
  if (!normalized) return
  const root = doc.root
  if (!root) return
  const note = root.children.find((child) => child.flavour === 'affine:note')
  if (!note) return
  const paragraph = note.children.find((child) => child.flavour === 'affine:paragraph')
  if (paragraph) {
    doc.updateBlock(paragraph.id, { type: 'text', text: new Text(normalized) })
    return
  }
  doc.addBlock('affine:paragraph', { type: 'text', text: new Text(normalized) }, note.id)
}

export const CommentEditor: React.FC<CommentEditorProps> = ({
  commentId,
  snapshot,
  initialText = '',
  onSnapshotChange
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const editorRef = useRef<HTMLElement | null>(null)
  const docRef = useRef<Store | null>(null)
  const cleanupRef = useRef<(() => void) | null>(null)
  const saveTimerRef = useRef<number | null>(null)
  const focusTimerRef = useRef<number | null>(null)

  const clearFocusTimer = () => {
    if (focusTimerRef.current != null) {
      window.clearTimeout(focusTimerRef.current)
      focusTimerRef.current = null
    }
  }

  const tryFocusEditor = (attempt = 0) => {
    const container = containerRef.current
    if (!container) return
    const richText = container.querySelector('.playground-page-editor-container rich-text') as
      | (HTMLElement & { inlineEditor?: { focusEnd?: () => void } })
      | null
    const inlineEditor = richText?.inlineEditor
    if (inlineEditor?.focusEnd) {
      inlineEditor.focusEnd()
      requestAnimationFrame(() => inlineEditor.focusEnd?.())
      return
    }
    const host = container.querySelector('.playground-page-editor-container editor-host') as HTMLElement | null
    host?.focus({ preventScroll: true })
    const clickTarget = (container.querySelector(
      '.playground-page-editor-container .affine-paragraph-rich-text-wrapper, .playground-page-editor-container rich-text'
    ) ?? host) as HTMLElement | null
    if (clickTarget) {
      clickTarget.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window }))
      clickTarget.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: window }))
      clickTarget.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }))
    }
    if (attempt >= 8) return
    clearFocusTimer()
    focusTimerRef.current = window.setTimeout(() => {
      tryFocusEditor(attempt + 1)
    }, 60)
  }

  const attachEditor = (doc: Store) => {
    if (!containerRef.current) return

    if (!editorRef.current) {
      const editor = createEditorContainer(doc) as HTMLElement & { autofocus?: boolean }
      editor.autofocus = false
      editorRef.current = editor
      containerRef.current.appendChild(editor)
    } else {
      const editor = editorRef.current as any
      editor.autofocus = false
      editor.doc = doc
    }
  }

  const detachListeners = () => {
    if (cleanupRef.current) {
      cleanupRef.current()
      cleanupRef.current = null
    }
  }

  const flushSnapshot = async () => {
    if (!docRef.current) return
    const doc = docRef.current
    const transformer = doc.getTransformer()
    const nextSnapshot = transformer.docToSnapshot(doc)
    onSnapshotChange({
      snapshot: nextSnapshot ?? null,
      text: snapshotToPlainText(nextSnapshot ?? null)
    })
  }

  const scheduleSnapshot = () => {
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current)
    saveTimerRef.current = window.setTimeout(() => {
      void flushSnapshot()
    }, 400)
  }

  const attachListeners = (doc: Store) => {
    const disposers: Array<() => void> = []
    const ydoc = doc.doc.spaceDoc as Y.Doc | undefined
    if (ydoc) {
      const handleUpdate = () => scheduleSnapshot()
      ydoc.on('update', handleUpdate)
      disposers.push(() => ydoc.off('update', handleUpdate))
    }

    cleanupRef.current = () => {
      disposers.forEach(dispose => dispose())
    }
  }

  useEffect(() => {
    let active = true

    const loadDoc = async () => {
      detachListeners()
      let doc: Store
      const result = await loadStoreFromSnapshot({
        id: commentId,
        title: '',
        snapshot,
        yjsUpdate: null
      })
      doc = result.store
      const hasSnapshotContent = snapshotToPlainText(snapshot).length > 0
      if (!hasSnapshotContent && initialText.trim()) {
        seedDocWithInitialText(doc, initialText)
      }

      if (!active) return
      attachEditor(doc)
      docRef.current = doc
      attachListeners(doc)
      requestAnimationFrame(() => tryFocusEditor())
    }

    loadDoc().catch(error => {
      console.error('Failed to load comment editor:', error)
    })

    return () => {
      active = false
      detachListeners()
      clearFocusTimer()
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current)
      void flushSnapshot()
      if (editorRef.current && containerRef.current) {
        containerRef.current.removeChild(editorRef.current)
        editorRef.current = null
      }
    }
  }, [commentId])

  return (
    <div
      className="comment-editor-container"
      ref={containerRef}
      onMouseDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    />
  )
}
