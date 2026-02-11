import React, { useLayoutEffect, useRef } from 'react'
import { ensureOutlinePanel } from '../../blocksuite/runtime'

interface NotebookOutlineProps {
  editorHost: unknown | null
}

export const NotebookOutline: React.FC<NotebookOutlineProps> = ({ editorHost }) => {
  const containerRef = useRef<HTMLDivElement | null>(null)

  useLayoutEffect(() => {
    if (!containerRef.current || !editorHost) return
    ensureOutlinePanel()
    const viewer = document.createElement('affine-outline-viewer') as HTMLElement & {
      editor?: unknown
      toggleOutlinePanel?: (() => void) | null
    }
    viewer.className = 'notebook-outline-viewer-element'
    viewer.editor = editorHost
    viewer.toggleOutlinePanel = null
    containerRef.current.appendChild(viewer)
    return () => {
      viewer.remove()
    }
  }, [editorHost])

  return <div ref={containerRef} className="notebook-outline-viewer-host" />
}
