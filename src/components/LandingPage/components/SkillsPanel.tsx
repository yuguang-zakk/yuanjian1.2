import React, { useMemo, useState } from 'react'
import {
  FileText,
  Table,
  Mic,
  Play,
  Camera,
  Code,
  BookOpen,
  Sparkles,
  Package,
  X
} from 'lucide-react'

export type Skill = {
  id: string
  label: string
  description: string
  icon: React.ReactNode
}

interface SkillsPanelProps {
  isOpen: boolean
  skills: Skill[]
  pinnedSkillIds: string[]
  onClose: () => void
  onPin: (id: string) => void
  onUnpin: (id: string) => void
}

const dragKey = 'application/x-skill-id'

export const SkillsPanel: React.FC<SkillsPanelProps> = ({
  isOpen,
  skills,
  pinnedSkillIds,
  onClose,
  onPin,
  onUnpin
}) => {
  const [query, setQuery] = useState('')

  const pinnedSkills = useMemo(
    () => pinnedSkillIds.map(id => skills.find(skill => skill.id === id)).filter(Boolean) as Skill[],
    [pinnedSkillIds, skills]
  )
  const availableSkills = useMemo(() => {
    const pinned = new Set(pinnedSkillIds)
    return skills.filter(
      skill =>
        !pinned.has(skill.id) &&
        skill.label.toLowerCase().includes(query.toLowerCase())
    )
  }, [pinnedSkillIds, query, skills])

  if (!isOpen) return null

  const handleDragStart = (id: string) => (event: React.DragEvent) => {
    event.dataTransfer.setData(dragKey, id)
    event.dataTransfer.effectAllowed = 'move'
  }

  const handleDropPinned = (event: React.DragEvent) => {
    event.preventDefault()
    const id = event.dataTransfer.getData(dragKey)
    if (id) onPin(id)
  }

  const handleDropAvailable = (event: React.DragEvent) => {
    event.preventDefault()
    const id = event.dataTransfer.getData(dragKey)
    if (id) onUnpin(id)
  }

  const allowDrop = (event: React.DragEvent) => {
    event.preventDefault()
  }

  return (
    <div className="skills-overlay" onClick={onClose} role="dialog" aria-modal="true">
      <div className="skills-panel" onClick={event => event.stopPropagation()}>
        <div className="skills-panel-header">
          <div>
            <h2>Skills</h2>
            <p>Drag skills into your app workspace.</p>
          </div>
          <button className="skills-close-btn" onClick={onClose} aria-label="Close skills">
            <X size={16} />
          </button>
        </div>

        <div className="skills-search">
          <input
            value={query}
            onChange={event => setQuery(event.target.value)}
            placeholder="Search skills"
          />
        </div>

        <div className="skills-section" onDragOver={allowDrop} onDrop={handleDropPinned}>
          <div className="skills-section-title">Pinned</div>
          {pinnedSkills.length === 0 ? (
            <div className="skills-empty">Drag a skill here to pin it.</div>
          ) : (
            <div className="skills-grid">
              {pinnedSkills.map(skill => (
                <div
                  key={skill.id}
                  className="skills-card pinned"
                  draggable
                  onDragStart={handleDragStart(skill.id)}
                >
                  <div className="skills-card-icon">{skill.icon}</div>
                  <div className="skills-card-info">
                    <div className="skills-card-title">{skill.label}</div>
                    <div className="skills-card-desc">{skill.description}</div>
                  </div>
                  <button
                    className="skills-card-action"
                    onClick={() => onUnpin(skill.id)}
                    aria-label={`Unpin ${skill.label}`}
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="skills-section" onDragOver={allowDrop} onDrop={handleDropAvailable}>
          <div className="skills-section-title">Available</div>
          <div className="skills-grid">
            {availableSkills.map(skill => (
              <div
                key={skill.id}
                className="skills-card"
                draggable
                onDragStart={handleDragStart(skill.id)}
              >
                <div className="skills-card-icon">{skill.icon}</div>
                <div className="skills-card-info">
                  <div className="skills-card-title">{skill.label}</div>
                  <div className="skills-card-desc">{skill.description}</div>
                </div>
                <button
                  className="skills-card-action"
                  onClick={() => onPin(skill.id)}
                  aria-label={`Pin ${skill.label}`}
                >
                  Add
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}

export const defaultSkills: Skill[] = [
  {
    id: 'pdf',
    label: 'PDF',
    description: 'Annotate and extract from PDFs',
    icon: <FileText size={18} />
  },
  {
    id: 'spreadsheet',
    label: 'Spreadsheet',
    description: 'Analyze tables and grids',
    icon: <Table size={18} />
  },
  {
    id: 'speech',
    label: 'Speech',
    description: 'Voice transcription and summaries',
    icon: <Mic size={18} />
  },
  {
    id: 'playwright',
    label: 'Playwright',
    description: 'Browser automation workflows',
    icon: <Play size={18} />
  },
  {
    id: 'screenshot',
    label: 'Screenshot',
    description: 'Capture and annotate screens',
    icon: <Camera size={18} />
  },
  {
    id: 'jupyter',
    label: 'Jupyter',
    description: 'Notebook style data workflows',
    icon: <Code size={18} />
  },
  {
    id: 'doc',
    label: 'Doc',
    description: 'Write and format documents',
    icon: <BookOpen size={18} />
  },
  {
    id: 'skill-creator',
    label: 'Skill Creator',
    description: 'Build custom skills',
    icon: <Sparkles size={18} />
  },
  {
    id: 'skill-installer',
    label: 'Skill Installer',
    description: 'Install skills from sources',
    icon: <Package size={18} />
  }
]
