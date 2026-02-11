import React from 'react'
import './SelectionToolbar.css'

interface SelectionToolbarProps {
  visible: boolean
  position: { x: number; y: number }
  selectedText: string
  onExplain: () => void
  onAskAI: () => void
  onComment: () => void
  onCopy: () => void
  onHighlight: () => void
}

export const SelectionToolbar: React.FC<SelectionToolbarProps> = ({
  visible,
  position,
  selectedText,
  onExplain,
  onAskAI,
  onComment,
  onCopy,
  onHighlight
}) => {
  if (!visible || !selectedText) return null

  return (
    <div
      className="selection-toolbar"
      style={{
        left: position.x,
        top: position.y
      }}
      onMouseDown={(e) => e.preventDefault()} // Prevent losing selection when clicking toolbar
    >
      <div className="selection-toolbar-items">
        <button className="st-btn st-btn-labeled" onClick={onExplain} title="Explain selection">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor">
            <path d="M11 18h2v-2h-2v2zm1-16C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.41 0-8-3.59-8-8s3.59-8 8-8 8 3.59 8 8-3.59 8-8 8zm0-14c-2.21 0-4 1.79-4 4h2c0-1.1.9-2 2-2s2 .9 2 2c0 2-3 1.75-3 5h2c0-2.25 3-2.5 3-5 0-2.21-1.79-4-4-4z" />
          </svg>
          <span>Explain</span>
        </button>

        <button className="st-btn st-btn-labeled" onClick={onAskAI} title="Ask AI about selection">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor">
            <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-2 15l-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z" />
          </svg>
          <span>Ask AI</span>
        </button>

        <button className="st-btn st-btn-labeled" onClick={onComment} title="Add comment">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor">
            <path d="M21.99 4c0-1.1-.89-2-1.99-2H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h14l4 4-.01-18zM18 14H6v-2h12v2zm0-3H6V9h12v2zm0-3H6V6h12v2z" />
          </svg>
          <span>Comment</span>
        </button>

        <div className="st-divider" />

        <button className="st-btn st-btn-icon" onClick={onCopy} title="Copy to clipboard">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor">
            <path d="M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z" />
          </svg>
        </button>

        <button className="st-btn st-btn-icon st-btn-highlight" onClick={onHighlight} title="Highlight selection">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor">
            <path d="M18.5 1.15C17.97 1.15 17.46 1.34 17.07 1.73L11.26 7.55L16.91 13.2L22.73 7.39C23.5 6.61 23.5 5.35 22.73 4.56L19.89 1.73C19.5 1.34 19 1.15 18.5 1.15M10.3 8.5L4.34 14.46C3.56 15.24 3.56 16.5 4.34 17.29C5.12 18.07 6.38 18.07 7.17 17.29L13.12 11.33L10.3 8.5M2.15 19.89C1.75 20.3 1.75 20.96 2.15 21.36C2.55 21.77 3.21 21.77 3.61 21.36L6.17 18.8L5.56 18.19L2.15 19.89Z" />
          </svg>
        </button>
      </div>
    </div>
  )
}
