import React, { useEffect, useState } from 'react'
import './PageNumberPill.css'

interface PageNumberPillProps {
  current: number
  total: number
  onJumpToPage: (page: number) => void
}

export const PageNumberPill: React.FC<PageNumberPillProps> = ({ current, total, onJumpToPage }) => {
  const [isEditing, setIsEditing] = useState(false)
  const [draftPage, setDraftPage] = useState(String(current))

  useEffect(() => {
    if (isEditing) return
    setDraftPage(String(current))
  }, [current, isEditing])

  if (total <= 0) return null
  const safeCurrent = Math.min(Math.max(current, 1), total)

  return (
    <div className="page-pill">
      <button
        type="button"
        className="page-pill-chip"
        onClick={() => {
          setDraftPage(String(safeCurrent))
          setIsEditing(true)
        }}
        aria-label="Go to page"
      >
        <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
          <path d="M3 5a2 2 0 012-2h10a2 2 0 012 2v14a2 2 0 01-2 2H5a2 2 0 01-2-2V5zm3 1v12h8V6H6zm12 2h1a2 2 0 012 2v9h-2v-9h-1V8z" />
        </svg>
        {isEditing ? (
          <input
            className="page-pill-input"
            value={draftPage}
            autoFocus
            onClick={(event) => event.stopPropagation()}
            onChange={(event) => setDraftPage(event.target.value.replace(/[^\d]/g, ''))}
            onBlur={() => setIsEditing(false)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                setIsEditing(false)
                return
              }
              if (event.key !== 'Enter') return
              const value = Number.parseInt(draftPage, 10)
              if (Number.isNaN(value)) {
                setIsEditing(false)
                return
              }
              onJumpToPage(Math.min(Math.max(value, 1), total))
              setIsEditing(false)
            }}
          />
        ) : (
          <span>{safeCurrent}</span>
        )}
        <span className="page-pill-separator">/</span>
        <span>{total}</span>
      </button>
    </div>
  )
}
