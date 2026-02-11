import React from 'react'
import type { Tool } from '@/types'
import './FloatingToolbar.css'

interface FloatingToolbarProps {
  visible: boolean
  tool: Tool
  viewOnly: boolean
  zoomLevel: number
  onToolChange: (tool: Tool) => void
  onZoomIn: () => void
  onZoomOut: () => void
  onResetZoom: () => void
  onToggleViewOnly: (next: boolean) => void
}

const Icon = {
  cursor: (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
      <path d="M5 4.5a1 1 0 011.35-.94l12 4.6a1 1 0 01.02 1.86l-4.5 1.8 2.36 5.42a1 1 0 01-.51 1.32l-1.84.8a1 1 0 01-1.31-.51L10.2 13.4l-3.58 3.5A1 1 0 015 16.18V4.5z" />
    </svg>
  ),
  pen: (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
      <path d="M3 18.75V22h3.25l9.58-9.58-3.25-3.25L3 18.75zm14.71-10.04a1.003 1.003 0 000-1.42l-2-2a1.003 1.003 0 00-1.42 0l-1.46 1.46 3.25 3.25 1.63-1.29z" />
    </svg>
  ),
  highlighter: (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
      <path d="M3 17.25V21h3.75l10.4-10.4-3.75-3.75L3 17.25zm16.71-9.04a1.003 1.003 0 000-1.42l-2.5-2.5a1.003 1.003 0 00-1.42 0l-1.96 1.96 3.75 3.75 2.13-1.79zM2 22h20v-2H2v2z" />
    </svg>
  ),
  text: (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
      <path d="M5 4v3h5.5v12h3V7H19V4H5z" />
    </svg>
  ),
  screenshot: (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
      <path d="M8 5a2 2 0 00-1.73 1H4a2 2 0 00-2 2v8a2 2 0 002 2h16a2 2 0 002-2V8a2 2 0 00-2-2h-2.27A2 2 0 0016 5H8zm4 4.25A4.75 4.75 0 1112 18.75 4.75 4.75 0 0112 9.25zm0 2A2.75 2.75 0 1012 16.75a2.75 2.75 0 000-5.5z" />
    </svg>
  ),
  zoomOut: (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
      <path d="M15.5 14h-.8l-.27-.28A6.46 6.46 0 0016 9.5C16 5.91 13.09 3 9.5 3S3 5.91 3 9.5 5.91 16 9.5 16a6.46 6.46 0 004.22-1.57l.28.27v.8L20 21.5 21.5 20l-6-6zm-6 0A4.5 4.5 0 119.5 5a4.5 4.5 0 010 9zM7 9h5v1H7z" />
    </svg>
  ),
  zoomIn: (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
      <path d="M15.5 14h-.8l-.27-.28A6.46 6.46 0 0016 9.5C16 5.91 13.09 3 9.5 3S3 5.91 3 9.5 5.91 16 9.5 16a6.46 6.46 0 004.22-1.57l.28.27v.8L20 21.5 21.5 20l-6-6zm-6 0A4.5 4.5 0 119.5 5a4.5 4.5 0 010 9zm2.5-2.5v2h-1v-2H8.5v-1H11v-2h1v2h2.5v1H12z" />
    </svg>
  ),
  lock: (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
      <path d="M17 8h-1V6a4 4 0 10-8 0v2H7a2 2 0 00-2 2v9a2 2 0 002 2h10a2 2 0 002-2v-9a2 2 0 00-2-2zm-6 8.73V18h2v-1.27a2 2 0 10-2 0zM14 8h-4V6a2 2 0 114 0v2z" />
    </svg>
  ),
  unlock: (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
      <path d="M12 17a2 2 0 001-3.73V12a1 1 0 10-2 0v1.27A2 2 0 0012 17zm5-9h-7V6a2 2 0 114 0h2a4 4 0 10-8 0v2H7a2 2 0 00-2 2v9a2 2 0 002 2h10a2 2 0 002-2v-9a2 2 0 00-2-2z" />
    </svg>
  )
}

export const FloatingToolbar: React.FC<FloatingToolbarProps> = ({
  visible,
  tool,
  viewOnly,
  zoomLevel,
  onToolChange,
  onZoomIn,
  onZoomOut,
  onResetZoom,
  onToggleViewOnly
}) => {
  if (!visible) return null

  if (viewOnly) {
    return (
      <div className="dynamic-island dynamic-island-locked">
        <button
          className="di-btn lock-btn active"
          onClick={() => onToggleViewOnly(false)}
          title="Unlock editor"
          aria-label="Unlock editor"
        >
          {Icon.lock}
        </button>
      </div>
    )
  }

  return (
    <div className="dynamic-island">
      <button
        className={`di-btn ${tool === 'select' ? 'active' : ''}`}
        onClick={() => onToolChange('select')}
        title="Select / Move"
        aria-label="Select / Move"
      >
        {Icon.cursor}
      </button>

      <button
        className={`di-btn ${tool === 'pen' ? 'active' : ''}`}
        onClick={() => onToolChange(tool === 'pen' ? 'select' : 'pen')}
        title="Pen (P)"
        aria-label="Pen"
      >
        {Icon.pen}
      </button>

      <button
        className={`di-btn ${tool === 'highlighter' ? 'active' : ''}`}
        onClick={() => onToolChange(tool === 'highlighter' ? 'select' : 'highlighter')}
        title="Highlighter (H)"
        aria-label="Highlighter"
      >
        {Icon.highlighter}
      </button>

      <button
        className={`di-btn ${tool === 'text' ? 'active' : ''}`}
        onClick={() => onToolChange(tool === 'text' ? 'select' : 'text')}
        title="Text Box"
        aria-label="Text box"
      >
        {Icon.text}
      </button>

      <button
        className={`di-btn ${tool === 'screenshot' ? 'active' : ''}`}
        onClick={() => onToolChange(tool === 'screenshot' ? 'select' : 'screenshot')}
        title="Screenshot (S)"
        aria-label="Screenshot"
      >
        {Icon.screenshot}
      </button>

      <div className="di-divider" />

      <button className="di-btn" onClick={onZoomOut} title="Zoom Out (Cmd+-)" aria-label="Zoom out">
        {Icon.zoomOut}
      </button>

      <span className="di-zoom-readout" onClick={onResetZoom} title="Reset Zoom (Cmd+0)">
        {Math.round(zoomLevel * 100)}%
      </span>

      <button className="di-btn" onClick={onZoomIn} title="Zoom In (Cmd+=)" aria-label="Zoom in">
        {Icon.zoomIn}
      </button>

      <div className="di-divider" />

      <button
        className="di-btn lock-btn"
        onClick={() => onToggleViewOnly(true)}
        title="View Only"
        aria-label="View only"
      >
        {Icon.unlock}
      </button>
    </div>
  )
}
