import React from 'react'
import { Flag, File, FileText, Image, Pencil, Layers } from 'lucide-react'
import type { LocalFolderEntry } from '@/types'

interface TagsPanelProps {
  isOpen: boolean
  items: LocalFolderEntry[]
  onSelectFile: (item: LocalFolderEntry) => void
}

function getFileIcon(item: LocalFolderEntry) {
  const lower = item.name.toLowerCase()
  if (lower.endsWith('.png') || lower.endsWith('.jpg') || lower.endsWith('.jpeg')) {
    return <Image size={16} />
  }
  if (lower.endsWith('.pdf') || lower.endsWith('.md') || lower.endsWith('.txt')) {
    return <FileText size={16} />
  }
  if (lower.endsWith('.json')) {
    return <Pencil size={16} />
  }
  if (lower.endsWith('.excalidraw')) {
    return <Layers size={16} />
  }
  return <File size={16} />
}

export const TagsPanel: React.FC<TagsPanelProps> = ({ isOpen, items, onSelectFile }) => {
  return (
    <aside className={`tags-sidebar ${isOpen ? '' : 'collapsed'}`}>
      <div className="sidebar-header">
        <span className="sidebar-title">Tags</span>
      </div>
      <div className="tags-list">
        {items.length === 0 && <div className="file-tree-empty">No tagged files.</div>}
        {items.map(item => (
          <div
            key={item.path}
            className="file-item tag-item"
            onClick={() => onSelectFile(item)}
            role="button"
            tabIndex={0}
            onKeyDown={event => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                onSelectFile(item)
              }
            }}
          >
            <span className="file-icon">{getFileIcon(item)}</span>
            <span className="file-name">{item.name}</span>
            <span className="tag-flag">
              <Flag size={12} />
            </span>
          </div>
        ))}
      </div>
    </aside>
  )
}
