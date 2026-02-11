import React, { useCallback, useState, useRef } from 'react'
import { FileText, Upload } from 'lucide-react'
import './FileDropZone.css'

interface FileDropZoneProps {
  onFileSelect: (path: string) => void
  onOpenFilePicker: () => void
}

export const FileDropZone: React.FC<FileDropZoneProps> = ({ onFileSelect, onOpenFilePicker }) => {
  const [isDragging, setIsDragging] = useState(false)
  const dragCounterRef = useRef(0)

  const handleDragEnter = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    dragCounterRef.current++
    if (e.dataTransfer.types.includes('Files')) {
      setIsDragging(true)
    }
  }, [])

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    dragCounterRef.current--
    if (dragCounterRef.current === 0) {
      setIsDragging(false)
    }
  }, [])

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
  }, [])

  const handleDrop = useCallback(async (e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    setIsDragging(false)
    dragCounterRef.current = 0

    const files = e.dataTransfer.files
    if (files.length === 0) return

    const file = files[0]
    if (!file.name.toLowerCase().endsWith('.pdf')) {
      return // Only accept PDFs
    }

    // Get the file path from Electron's file object
    const filePath = (file as File & { path?: string }).path
    if (filePath) {
      onFileSelect(filePath)
    }
  }, [onFileSelect])

  const handleClick = useCallback(() => {
    onOpenFilePicker()
  }, [onOpenFilePicker])

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onOpenFilePicker()
    }
  }, [onOpenFilePicker])

  return (
    <div
      className={`file-drop-zone ${isDragging ? 'dragging' : ''}`}
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      role="button"
      tabIndex={0}
      aria-label="Drop a PDF file here or click to browse"
    >
      <div className="drop-zone-content">
        <div className={`drop-zone-icon ${isDragging ? 'pulse' : ''}`}>
          {isDragging ? <Upload size={48} /> : <FileText size={48} />}
        </div>
        <h2 className="drop-zone-title">
          {isDragging ? 'Drop your PDF here' : 'Open a PDF'}
        </h2>
        <p className="drop-zone-subtitle">
          {isDragging
            ? 'Release to open the file'
            : 'Drag and drop a file here, or click to browse'}
        </p>
        {!isDragging && (
          <button type="button" className="drop-zone-button" onClick={(e) => { e.stopPropagation(); onOpenFilePicker() }}>
            Choose File
          </button>
        )}
      </div>
      <div className="drop-zone-border" />
    </div>
  )
}
