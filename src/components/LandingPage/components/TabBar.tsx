import React, { useCallback } from 'react'
import {
  FileText,
  File,
  Presentation,
  Pencil,
  Layers,
  Calendar,
  Network,
  X,
  Plus
} from 'lucide-react'
import type { Tab, TabView } from '../hooks'

interface TabBarProps {
  tabs: Tab[]
  activeTabId: string
  onTabSelect: (id: string) => void
  onTabClose: (id: string) => void
  onNewTab: () => void
}

function getTabIcon(view: TabView) {
  switch (view) {
    case 'calendar':
      return <Calendar size={16} />
    case 'graph':
      return <Network size={16} />
    case 'annotator':
      return <FileText size={16} />
    case 'doc':
      return <File size={16} />
    case 'ppt':
      return <Presentation size={16} />
    case 'notebook':
      return <Pencil size={16} />
    case 'draw':
      return <Layers size={16} />
    default:
      return <FileText size={16} />
  }
}

function getTabLabel(tab: Tab): string {
  switch (tab.view) {
    case 'calendar':
      return 'Calendar'
    case 'graph':
      return 'Graph'
    case 'annotator':
      if (tab.pdfPath) {
        // Extract filename from path
        const filename = tab.pdfPath.split(/[/\\]/).pop() ?? tab.pdfPath
        return filename
      }
      return 'Annotator'
    case 'doc':
      if (tab.docPath) {
        const filename = tab.docPath.split(/[/\\]/).pop() ?? tab.docPath
        return filename
      }
      return 'DOC'
    case 'ppt':
      return tab.pptTitle || 'PPT'
    case 'notebook':
      return tab.notebookTitle || 'Notebook'
    case 'draw':
      return tab.drawTitle || 'Draw'
    default:
      return 'Welcome'
  }
}

export const TabBar: React.FC<TabBarProps> = ({
  tabs,
  activeTabId,
  onTabSelect,
  onTabClose,
  onNewTab
}) => {
  const focusTabByIndex = useCallback((index: number) => {
    const next = tabs[index]
    if (!next) return
    const element = document.getElementById(`app-tab-${next.id}`) as HTMLButtonElement | null
    element?.focus()
    onTabSelect(next.id)
  }, [onTabSelect, tabs])

  const handleTabKeyDown = useCallback((event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (tabs.length === 0) return
    if (event.key === 'ArrowRight') {
      event.preventDefault()
      focusTabByIndex((index + 1) % tabs.length)
      return
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault()
      focusTabByIndex((index - 1 + tabs.length) % tabs.length)
      return
    }
    if (event.key === 'Home') {
      event.preventDefault()
      focusTabByIndex(0)
      return
    }
    if (event.key === 'End') {
      event.preventDefault()
      focusTabByIndex(tabs.length - 1)
    }
  }, [focusTabByIndex, tabs.length])

  return (
    <div className="tabs-container">
      <div className="tabs-strip">
        <div className="tabs-list" role="tablist" aria-label="Open views">
          {tabs.map((tab, index) => {
            const isActive = tab.id === activeTabId
            return (
              <div
                key={tab.id}
                className={`tab ${isActive ? 'active' : ''}`}
                role="presentation"
              >
                <button
                  id={`app-tab-${tab.id}`}
                  className="tab-trigger"
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  aria-label={`Open ${getTabLabel(tab)}`}
                  tabIndex={isActive ? 0 : -1}
                  onClick={() => onTabSelect(tab.id)}
                  onKeyDown={event => handleTabKeyDown(event, index)}
                  onAuxClick={event => {
                    if (event.button === 1) {
                      onTabClose(tab.id)
                    }
                  }}
                >
                  <span className="tab-icon">{getTabIcon(tab.view)}</span>
                  <span className="tab-text">{getTabLabel(tab)}</span>
                </button>
                <button
                  className="tab-close"
                  onClick={event => {
                    event.stopPropagation()
                    onTabClose(tab.id)
                  }}
                  type="button"
                  aria-label="Close tab"
                >
                  <X size={14} />
                </button>
              </div>
            )
          })}
        </div>
        <button className="new-tab-btn" onClick={onNewTab} aria-label="New tab" type="button">
          <Plus size={16} />
        </button>
      </div>
    </div>
  )
}
