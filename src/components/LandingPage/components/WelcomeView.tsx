import React from 'react'
import { FileText, File, Presentation, Pencil, Layers } from 'lucide-react'
import type { TabView } from '../hooks'

interface WelcomeViewProps {
  onSelectView: (view: TabView) => void
  onOpenAnnotator?: () => void
  onOpenDoc?: () => void
}

export const WelcomeView: React.FC<WelcomeViewProps> = ({ onSelectView, onOpenAnnotator, onOpenDoc }) => {
  return (
    <>
      <h1 className="welcome-title">Welcome to your workspace</h1>
      <p className="welcome-subtitle">Create or open a note to get started</p>

      <div className="cards-container">
        {/* PDF Card */}
        <button
          type="button"
          className="feature-card"
          onClick={() => {
            if (onOpenAnnotator) {
              onOpenAnnotator()
            } else {
              onSelectView('annotator')
            }
          }}
        >
          <div className="card-icon pdf-icon">
            <FileText size={28} />
          </div>
          <h2 className="card-title">Annotator</h2>
          <p className="card-desc">
            Import and annotate PDF files with rich markup tools
          </p>
        </button>

        {/* DOC Card */}
        <button
          type="button"
          className="feature-card"
          onClick={() => {
            if (onOpenDoc) {
              onOpenDoc()
            } else {
              onSelectView('doc')
            }
          }}
        >
          <div className="card-icon doc-icon">
            <File size={28} />
          </div>
          <h2 className="card-title">DOC</h2>
          <p className="card-desc">
            Open and edit Word documents with page-faithful layout
          </p>
        </button>

        {/* PPT Card */}
        <button
          type="button"
          className="feature-card"
          onClick={() => onSelectView('ppt')}
        >
          <div className="card-icon ppt-icon">
            <Presentation size={28} />
          </div>
          <h2 className="card-title">PPT</h2>
          <p className="card-desc">
            Create slide decks with drag-and-drop editable elements
          </p>
        </button>

        {/* Notes Card */}
        <button
          type="button"
          className="feature-card"
          onClick={() => onSelectView('notebook')}
        >
          <div className="card-icon notes-icon">
            <Pencil size={28} />
          </div>
          <h2 className="card-title">Notebook</h2>
          <p className="card-desc">
            Create linked markdown notes with backlinks and tags
          </p>
        </button>

        {/* Canvas Card */}
        <button
          type="button"
          className="feature-card"
          onClick={() => onSelectView('draw')}
        >
          <div className="card-icon canvas-icon">
            <Layers size={28} />
          </div>
          <h2 className="card-title">Draw</h2>
          <p className="card-desc">
            Visual workspace for connecting ideas spatially
          </p>
        </button>
      </div>
    </>
  )
}
