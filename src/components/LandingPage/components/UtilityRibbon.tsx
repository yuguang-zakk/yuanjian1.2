import React from 'react'
import {
  Sun,
  Moon,
  Calendar,
  Network,
  Folder,
  Tag,
  PanelRight,
  Sparkles
} from 'lucide-react'

interface UtilityRibbonProps {
  isCalendarActive: boolean
  isGraphActive: boolean
  isSidebarOpen: boolean
  isWorkspaceOpen: boolean
  isTagsOpen: boolean
  isSkillsOpen: boolean
  theme: 'dark' | 'light'
  onToggleCalendar: () => void
  onToggleGraph: () => void
  onToggleSidebar: () => void
  onToggleTags: () => void
  onToggleWorkspace: () => void
  onToggleSkills: () => void
  onToggleTheme: () => void
}

export const UtilityRibbon: React.FC<UtilityRibbonProps> = ({
  isCalendarActive,
  isGraphActive,
  isSidebarOpen,
  isWorkspaceOpen,
  isTagsOpen,
  isSkillsOpen,
  theme,
  onToggleCalendar,
  onToggleGraph,
  onToggleSidebar,
  onToggleTags,
  onToggleWorkspace,
  onToggleSkills,
  onToggleTheme
}) => {
  return (
    <aside className="utility-ribbon">
      <button
        className={`ribbon-btn ${theme === 'light' ? 'active' : ''}`}
        onClick={onToggleTheme}
        title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
        aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
      >
        {theme === 'dark' ? <Sun size={20} /> : <Moon size={20} />}
      </button>
      <button
        className={`ribbon-btn ${isCalendarActive ? 'active' : ''}`}
        onClick={onToggleCalendar}
        title={isCalendarActive ? 'Back from calendar' : 'Open calendar'}
        aria-label={isCalendarActive ? 'Back from calendar' : 'Open calendar'}
      >
        <Calendar size={20} />
      </button>
      <button
        className={`ribbon-btn ${isGraphActive ? 'active' : ''}`}
        onClick={onToggleGraph}
        title={isGraphActive ? 'Back from graph' : 'Open graph'}
        aria-label={isGraphActive ? 'Back from graph' : 'Open graph'}
      >
        <Network size={20} />
      </button>
      <div className="ribbon-divider" />
      <button
        className={`ribbon-btn ${isSidebarOpen ? 'active' : ''}`}
        onClick={onToggleSidebar}
        title={isSidebarOpen ? 'Hide files' : 'Show files'}
        aria-label={isSidebarOpen ? 'Hide files' : 'Show files'}
      >
        <Folder size={20} />
      </button>
      <button
        className={`ribbon-btn ${isTagsOpen ? 'active' : ''}`}
        title="Tags"
        aria-label="Tags"
        onClick={onToggleTags}
      >
        <Tag size={20} />
      </button>
      <button
        className={`ribbon-btn ${isWorkspaceOpen ? 'active' : ''}`}
        onClick={onToggleWorkspace}
        title={isWorkspaceOpen ? 'Hide workspace' : 'Show workspace'}
        aria-label={isWorkspaceOpen ? 'Hide workspace' : 'Show workspace'}
      >
        <PanelRight size={20} />
      </button>
      <button
        className={`ribbon-btn ${isSkillsOpen ? 'active' : ''}`}
        onClick={onToggleSkills}
        title={isSkillsOpen ? 'Hide skills' : 'Show skills'}
        aria-label={isSkillsOpen ? 'Hide skills' : 'Show skills'}
      >
        <Sparkles size={20} />
      </button>
    </aside>
  )
}
