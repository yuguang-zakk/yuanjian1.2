import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Settings, X } from 'lucide-react'
import { useTheme } from '@/contexts/ThemeContext'
import './LandingPage.css'

import type { LocalFolderEntry, PdfLinkedNote } from '@/types'
import { PDFViewer } from '@/components/PDFViewer'
import { Notebook } from '@/components/Notebook'
import { Draw } from '@/components/Draw/Draw'
import { DocEditor } from '@/components/DocEditor'
import { PPTEditor } from '@/components/PPTEditor'
import { loadDeck } from '@/lib/ppt/engine'
import { exportDeckToPptxBytes } from '@/lib/ppt/pptx'

import {
  useTabManager,
  useFileTree,
  useWorkspacePanel,
  useWorkspaceSessions,
  createWorkspaceSession
} from './hooks'
import type { Tab, TabView } from './hooks'
import type { GraphEdge, GraphNode } from './components/GraphView'
import {
  extractPreviewSnippet,
  inferFileExtension,
  supportsTextPreview
} from './components/graph-utils'
import {
  TabBar,
  UtilityRibbon,
  FileTreeSidebar,
  TagsPanel,
  WorkspacePanel,
  WelcomeView,
  CalendarView,
  GraphView,
  SkillsPanel,
  defaultSkills
} from './components'

type RelationshipView = 'annotator' | 'notebook' | 'draw' | 'doc' | 'ppt'

type RelationshipFileRef = {
  id: string
  label: string
  view: RelationshipView
  path?: string
}

type WorkspaceRelationship = {
  id: string
  source: RelationshipFileRef
  target: RelationshipFileRef
  updatedAt: number
  mentions: number
}

type GraphNodeRecord = GraphNode & {
  path?: string
  fileRef?: RelationshipFileRef
}

const WORKSPACE_RELATION_STORAGE_KEY = 'pdfviewer.workspaceRelationships.v1'
const UI_PREFERENCES_STORAGE_KEY = 'pdfviewer.uiPreferences.v1'
const RELATION_VIEWS: RelationshipView[] = ['annotator', 'notebook', 'draw', 'doc', 'ppt']

type UiPreferences = {
  compactDensity: boolean
  reducedMotion: boolean
}

function loadUiPreferences(): UiPreferences {
  try {
    const raw = window.localStorage.getItem(UI_PREFERENCES_STORAGE_KEY)
    if (!raw) {
      return { compactDensity: false, reducedMotion: false }
    }
    const parsed = JSON.parse(raw) as Partial<UiPreferences>
    return {
      compactDensity: Boolean(parsed.compactDensity),
      reducedMotion: Boolean(parsed.reducedMotion)
    }
  } catch {
    return { compactDensity: false, reducedMotion: false }
  }
}

function loadStoredBoolean(key: string, fallback: boolean): boolean {
  try {
    const raw = window.localStorage.getItem(key)
    if (raw == null) return fallback
    return raw === 'true'
  } catch {
    return fallback
  }
}

function getPathFileName(filePath: string) {
  return filePath.split(/[/\\]/).pop() || filePath
}

function inferRelationshipViewFromName(name: string): RelationshipView | null {
  const lower = name.toLowerCase()
  if (lower.endsWith('.pdf')) return 'annotator'
  if (lower.endsWith('.docx')) return 'doc'
  if (lower.endsWith('.excalidraw')) return 'draw'
  if (lower.endsWith('.pptdeck.json')) return 'ppt'
  if (lower.endsWith('.json') && !lower.endsWith('.bookmark.json')) return 'notebook'
  return null
}

function inferWorkspaceLinkedType(
  title: string,
  relationshipView: RelationshipView | null
): 'summary' | 'mindmap' | 'draw' | 'notebook' | 'translation' {
  const lowerTitle = title.toLowerCase()
  if (lowerTitle.includes('summary')) return 'summary'
  if (lowerTitle.includes('mind map') || lowerTitle.includes('mindmap')) return 'mindmap'
  if (
    lowerTitle.includes('translation') ||
    lowerTitle.includes('traslation') ||
    lowerTitle.includes('translate')
  ) {
    return 'translation'
  }
  if (relationshipView === 'draw' || lowerTitle.includes('draw') || lowerTitle.includes('handwritten')) {
    return 'draw'
  }
  return 'notebook'
}

function parseRelationshipNodeId(nodeId: string): { view: RelationshipView; key: string } | null {
  const splitIndex = nodeId.indexOf(':')
  if (splitIndex <= 0) return null
  const view = nodeId.slice(0, splitIndex) as RelationshipView
  if (!RELATION_VIEWS.includes(view)) return null
  return {
    view,
    key: nodeId.slice(splitIndex + 1)
  }
}

function buildRelationshipNodeId(view: RelationshipView, uniqueKey: string) {
  return `${view}:${uniqueKey}`
}

function getWorkspaceOwnerIdFromTab(tab: Tab): string {
  if (tab.view === 'annotator') {
    return `annotator:${tab.pdfPath ?? tab.id}`
  }
  if (tab.view === 'doc') {
    return `doc:${tab.docPath ?? tab.id}`
  }
  if (tab.view === 'notebook') {
    return `notebook:${tab.notebookId ?? tab.id}`
  }
  if (tab.view === 'draw') {
    return `draw:${tab.drawId ?? tab.id}`
  }
  if (tab.view === 'ppt') {
    return `ppt:${tab.pptId ?? tab.id}`
  }
  return `tab:${tab.id}`
}

function inferWorkspaceToolPreset(view: TabView): 'auto' | 'notebook' | 'annotator' | 'doc' | 'draw' | 'ppt' {
  if (view === 'annotator') return 'notebook'
  if (view === 'notebook') return 'notebook'
  if (view === 'doc') return 'doc'
  if (view === 'draw') return 'draw'
  if (view === 'ppt') return 'ppt'
  return 'auto'
}

function toRelationshipRefFromEntry(item: LocalFolderEntry): RelationshipFileRef | null {
  if (item.type !== 'file') return null
  const view = inferRelationshipViewFromName(item.name)
  if (!view) return null
  if (view === 'notebook') {
    if (!item.id) return null
    return {
      id: buildRelationshipNodeId('notebook', item.id),
      label: item.title || item.name,
      view: 'notebook',
      path: item.path
    }
  }
  if (view === 'draw') {
    if (!item.id) return null
    return {
      id: buildRelationshipNodeId('draw', item.id),
      label: item.title || item.name,
      view: 'draw',
      path: item.path
    }
  }
  if (view === 'ppt') {
    if (!item.id) return null
    return {
      id: buildRelationshipNodeId('ppt', item.id),
      label: item.title || item.name,
      view: 'ppt',
      path: item.path
    }
  }
  return {
    id: buildRelationshipNodeId(view, item.path),
    label: item.title || item.name,
    view,
    path: item.path
  }
}

function loadWorkspaceRelationships(): WorkspaceRelationship[] {
  try {
    const raw = window.localStorage.getItem(WORKSPACE_RELATION_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as Array<Partial<WorkspaceRelationship>>
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter(
        relation =>
          relation &&
          typeof relation.id === 'string' &&
          typeof relation.updatedAt === 'number' &&
          relation.source &&
          relation.target
      )
      .map(relation => ({
        id: relation.id as string,
        source: relation.source as RelationshipFileRef,
        target: relation.target as RelationshipFileRef,
        updatedAt: relation.updatedAt as number,
        mentions: Math.max(1, relation.mentions ?? 1)
      }))
  } catch {
    return []
  }
}

const LandingPage: React.FC = () => {
  const { theme, toggleTheme } = useTheme()

  const {
    tabs,
    activeTabId,
    activeTab,
    activeView,
    setActiveTabId,
    createTab,
    handleNewTab,
    handleCloseTab,
    updateTab
  } = useTabManager()

  const {
    fileTree,
    flattenedFiles,
    expandedPaths,
    selectedPath,
    isLoading,
    bookmarks,
    setSelectedPath,
    toggleFolder,
    collapseAll,
    expandToPath,
    refreshBookmarks,
    refreshFileTree
  } = useFileTree()

  const {
    isWorkspaceOpen,
    workspaceWidth,
    isResizing,
    contentAreaRef,
    setIsWorkspaceOpen,
    toggleWorkspace,
    startResize
  } = useWorkspacePanel()

  const [isSidebarOpen, setIsSidebarOpen] = useState(() =>
    loadStoredBoolean('pdfviewer.sidebarOpen', true)
  )
  const [autoRevealFiles, setAutoRevealFiles] = useState(() =>
    loadStoredBoolean('pdfviewer.autoRevealFiles', true)
  )
  const [isTagsOpen, setIsTagsOpen] = useState(() =>
    loadStoredBoolean('pdfviewer.tagsOpen', false)
  )
  const { workspaceSessions, updateWorkspaceSession, clearWorkspaceSession } =
    useWorkspaceSessions()
  const [notebookSaveState, setNotebookSaveState] = useState<
    'idle' | 'saving' | 'saved' | 'error'
  >('idle')
  const [notebookSavedAt, setNotebookSavedAt] = useState<number | null>(null)
  const [notebookStats, setNotebookStats] = useState<{ wordCount: number; charCount: number }>({
    wordCount: 0,
    charCount: 0
  })
  const [workspaceNotice, setWorkspaceNotice] = useState<string>('')
  const workspaceNoticeTimerRef = useRef<number | null>(null)
  const [isSkillsOpen, setIsSkillsOpen] = useState(false)
  const [isSettingsOpen, setIsSettingsOpen] = useState(false)
  const [uiPreferences, setUiPreferences] = useState<UiPreferences>(() => loadUiPreferences())
  const [installedSkillIds, setInstalledSkillIds] = useState<string[]>([])
  const [isAnnotatorPickerOpen, setIsAnnotatorPickerOpen] = useState(false)
  const [annotatorDragOver, setAnnotatorDragOver] = useState(false)
  const [isDocPickerOpen, setIsDocPickerOpen] = useState(false)
  const [docDragOver, setDocDragOver] = useState(false)
  const [workspaceRelationships, setWorkspaceRelationships] = useState<WorkspaceRelationship[]>(
    () => loadWorkspaceRelationships()
  )
  const [pdfLinkedNotes, setPdfLinkedNotes] = useState<PdfLinkedNote[]>([])
  const [isNotePickerOpen, setIsNotePickerOpen] = useState(false)
  const [notePickerQuery, setNotePickerQuery] = useState('')
  const fileTreeRefreshTimerRef = useRef<number | null>(null)
  const activeWorkspaceOwnerId = useMemo(
    () => getWorkspaceOwnerIdFromTab(activeTab),
    [activeTab]
  )
  const activeWorkspaceSession = useMemo(
    () => workspaceSessions[activeWorkspaceOwnerId] ?? createWorkspaceSession(activeWorkspaceOwnerId),
    [activeWorkspaceOwnerId, workspaceSessions]
  )
  const workspaceContent = activeWorkspaceSession.content
  const workspacePdfOpenRequest = activeWorkspaceSession.pdfOpenRequest
  const workspaceDocOpenRequest = activeWorkspaceSession.docOpenRequest
  const workspaceContentView =
    workspaceContent?.view === 'annotator' ||
    workspaceContent?.view === 'notebook' ||
    workspaceContent?.view === 'draw' ||
    workspaceContent?.view === 'doc' ||
    workspaceContent?.view === 'ppt'
      ? workspaceContent.view
      : null
  const workspaceToolSaveState =
    workspaceContentView === 'notebook' || workspaceContentView === 'ppt'
      ? activeWorkspaceSession.saveState
      : 'idle'
  const workspaceToolSavedAt =
    workspaceContentView === 'notebook' || workspaceContentView === 'ppt'
      ? activeWorkspaceSession.savedAt
      : null

  const compactDensity = uiPreferences.compactDensity
  const reducedMotion = uiPreferences.reducedMotion

  useEffect(() => {
    const preset = inferWorkspaceToolPreset(activeView)
    if (preset === 'auto') return
    updateWorkspaceSession(activeWorkspaceOwnerId, previous => {
      if (previous.activeTool !== 'auto') return previous
      return {
        ...previous,
        activeTool: preset
      }
    })
  }, [activeView, activeWorkspaceOwnerId, updateWorkspaceSession])

  const queueFileTreeRefresh = useCallback(
    (options?: { immediate?: boolean }) => {
      if (fileTreeRefreshTimerRef.current) {
        window.clearTimeout(fileTreeRefreshTimerRef.current)
        fileTreeRefreshTimerRef.current = null
      }
      if (options?.immediate) {
        void refreshFileTree({ silent: true })
        return
      }
      fileTreeRefreshTimerRef.current = window.setTimeout(() => {
        fileTreeRefreshTimerRef.current = null
        void refreshFileTree({ silent: true })
      }, 200)
    },
    [refreshFileTree]
  )

  useEffect(() => {
    let active = true
    const bootstrapSkills = async () => {
      if (!window.api?.skillsEnsureRoot || !window.api?.skillsList) return
      try {
        await window.api.skillsEnsureRoot()
        const existing = await window.api.skillsList()
        const defaultIds = defaultSkills.map(skill => skill.id)
        const missing = defaultIds.filter(id => !existing.includes(id))
        for (const skillId of missing) {
          try {
            await window.api.skillsInstall(skillId)
          } catch (error) {
            console.warn('Skill install failed:', skillId, error)
          }
        }
        const updated = await window.api.skillsList()
        if (active) {
          setInstalledSkillIds(updated)
        }
      } catch (error) {
        console.error('Failed to bootstrap skills:', error)
      }
    }
    bootstrapSkills()
    return () => {
      active = false
    }
  }, [])

  const toggleSkills = useCallback(() => {
    setIsSkillsOpen(prev => !prev)
  }, [])

  const closeSettings = useCallback(() => {
    setIsSettingsOpen(false)
  }, [])

  const openSettings = useCallback(() => {
    setIsSettingsOpen(true)
  }, [])

  const updateUiPreferences = useCallback((updates: Partial<UiPreferences>) => {
    setUiPreferences(previous => ({
      ...previous,
      ...updates
    }))
  }, [])

  const handleToggleCalendar = useCallback(() => {
    if (!activeTab) return
    if (activeTab.view === 'calendar') {
      updateTab(activeTab.id, {
        view: activeTab.calendarReturnView ?? 'landing',
        calendarReturnView: undefined
      })
      return
    }
    updateTab(activeTab.id, {
      view: 'calendar',
      calendarReturnView: activeTab.view
    })
  }, [activeTab, updateTab])

  const handleToggleGraph = useCallback(() => {
    if (!activeTab) return
    if (activeTab.view === 'graph') {
      updateTab(activeTab.id, {
        view: activeTab.graphReturnView ?? 'landing',
        graphReturnView: undefined
      })
      return
    }
    updateTab(activeTab.id, {
      view: 'graph',
      graphReturnView: activeTab.view
    })
  }, [activeTab, updateTab])

  useEffect(() => {
    const handleGlobalKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      const isEditingTarget =
        !!target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      if (isEditingTarget) return

      const hasModifier = event.metaKey || event.ctrlKey
      if (!hasModifier) {
        if (event.key === 'Escape' && isSettingsOpen) {
          event.preventDefault()
          closeSettings()
        }
        return
      }

      if (event.shiftKey || event.altKey) return

      if (event.key === 't' || event.key === 'T') {
        event.preventDefault()
        handleNewTab()
        return
      }

      if (event.key === 'w' || event.key === 'W') {
        event.preventDefault()
        handleCloseTab(activeTabId)
        return
      }

      if (event.key === 'b' || event.key === 'B') {
        event.preventDefault()
        setIsSidebarOpen(prev => !prev)
        return
      }

      if (event.key === 'j' || event.key === 'J') {
        event.preventDefault()
        toggleWorkspace()
        return
      }

      if (event.key === ',') {
        event.preventDefault()
        openSettings()
        return
      }

      if (/^[1-9]$/.test(event.key)) {
        const index = Number(event.key) - 1
        const tab = tabs[index]
        if (!tab) return
        event.preventDefault()
        setActiveTabId(tab.id)
      }
    }

    window.addEventListener('keydown', handleGlobalKeyDown)
    return () => window.removeEventListener('keydown', handleGlobalKeyDown)
  }, [
    activeTabId,
    closeSettings,
    handleCloseTab,
    handleNewTab,
    isSettingsOpen,
    openSettings,
    setActiveTabId,
    tabs,
    toggleWorkspace
  ])

  const handlePinSkill = useCallback(async (id: string) => {
    if (!window.api?.skillsInstall || !window.api?.skillsList) return
    try {
      await window.api.skillsInstall(id)
      const updated = await window.api.skillsList()
      setInstalledSkillIds(updated)
    } catch (error) {
      console.error('Failed to install skill:', error)
    }
  }, [])

  const handleUnpinSkill = useCallback(async (id: string) => {
    if (!window.api?.skillsRemove || !window.api?.skillsList) return
    try {
      await window.api.skillsRemove(id)
      const updated = await window.api.skillsList()
      setInstalledSkillIds(updated)
    } catch (error) {
      console.error('Failed to remove skill:', error)
    }
  }, [])

  useEffect(() => {
    return () => {
      if (fileTreeRefreshTimerRef.current) {
        window.clearTimeout(fileTreeRefreshTimerRef.current)
      }
    }
  }, [])

  useEffect(() => {
    return () => {
      if (workspaceNoticeTimerRef.current) {
        window.clearTimeout(workspaceNoticeTimerRef.current)
      }
    }
  }, [])

  useEffect(() => {
    try {
      window.localStorage.setItem(
        WORKSPACE_RELATION_STORAGE_KEY,
        JSON.stringify(workspaceRelationships)
      )
    } catch {
      // Ignore storage failures.
    }
  }, [workspaceRelationships])

  useEffect(() => {
    try {
      window.localStorage.setItem(UI_PREFERENCES_STORAGE_KEY, JSON.stringify(uiPreferences))
    } catch {
      // Ignore storage failures.
    }
    document.documentElement.setAttribute(
      'data-ui-density',
      uiPreferences.compactDensity ? 'compact' : 'comfortable'
    )
    document.documentElement.setAttribute(
      'data-ui-motion',
      uiPreferences.reducedMotion ? 'reduced' : 'normal'
    )
  }, [uiPreferences])

  useEffect(() => {
    try {
      window.localStorage.setItem('pdfviewer.sidebarOpen', String(isSidebarOpen))
      window.localStorage.setItem('pdfviewer.autoRevealFiles', String(autoRevealFiles))
      window.localStorage.setItem('pdfviewer.tagsOpen', String(isTagsOpen))
    } catch {
      // Ignore storage failures.
    }
  }, [autoRevealFiles, isSidebarOpen, isTagsOpen])

  // --- Notebook/Draw creation helpers ---
  const createNotebookNote = useCallback(async (noteId?: string, noteTitle?: string) => {
    const id = noteId ?? crypto.randomUUID()
    const now = Date.now()
    const updated = await window.api.notebookUpsertMeta({
      id,
      title: noteTitle ?? '',
      createdAt: now,
      updatedAt: now
    })
    return (
      updated.find(note => note.id === id) ?? {
        id,
        title: noteTitle ?? '',
        createdAt: now,
        updatedAt: now
      }
    )
  }, [])

  const createDrawing = useCallback(async (drawTitle?: string) => {
    const drawing = await window.api.drawCreate(drawTitle || 'Untitled Drawing')
    queueFileTreeRefresh({ immediate: true })
    return drawing
  }, [queueFileTreeRefresh])

  // --- View switching ---
  const handleSetActiveView = useCallback(async (view: TabView) => {
    if (!activeTab) return

    if (view === 'notebook') {
      let notebookId = activeTab.notebookId
      let notebookTitle = activeTab.notebookTitle
      if (!notebookId) {
        const note = await createNotebookNote()
        notebookId = note.id
        notebookTitle = note.title
        queueFileTreeRefresh({ immediate: true })
      }
      updateTab(activeTab.id, { view: 'notebook', notebookId, notebookTitle })
      return
    }

    if (view === 'draw') {
      let drawId = activeTab.drawId
      let drawTitle = activeTab.drawTitle
      if (!drawId) {
        const drawing = await createDrawing()
        drawId = drawing.id
        drawTitle = drawing.title
      }
      updateTab(activeTab.id, { view: 'draw', drawId, drawTitle })
      return
    }

    if (view === 'ppt') {
      let pptId = activeTab.pptId
      let pptTitle = activeTab.pptTitle
      if (!pptId) {
        const created = await window.api.pptCreate(pptTitle || 'Untitled Presentation')
        pptId = created.id
        pptTitle = created.title
        queueFileTreeRefresh({ immediate: true })
      }
      updateTab(activeTab.id, { view: 'ppt', pptId, pptTitle })
      return
    }

    updateTab(activeTab.id, { view })
  }, [activeTab, createNotebookNote, createDrawing, queueFileTreeRefresh, updateTab])

  const openAnnotatorPicker = useCallback(() => {
    setAnnotatorDragOver(false)
    setIsAnnotatorPickerOpen(true)
  }, [])

  const closeAnnotatorPicker = useCallback(() => {
    setAnnotatorDragOver(false)
    setIsAnnotatorPickerOpen(false)
  }, [])

  const openAnnotatorPath = useCallback(async (path: string) => {
    if (!activeTab) return
    let targetPath = path
    try {
      if (window.api?.localfolderCopyFile) {
        targetPath = await window.api.localfolderCopyFile(path)
      }
    } catch (error) {
      console.error('Failed to copy PDF into localfolder:', error)
    }
    updateTab(activeTab.id, { view: 'annotator', pdfPath: targetPath, pdfNonce: Date.now() })
    closeAnnotatorPicker()
  }, [activeTab, closeAnnotatorPicker, updateTab])

  const handleAnnotatorPickFile = useCallback(async () => {
    try {
      const path = await window.api.openFile()
      if (!path) return
      await openAnnotatorPath(path)
    } catch (error) {
      console.error('Failed to open PDF picker:', error)
    }
  }, [openAnnotatorPath])

  const handleAnnotatorDragOver = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    if (!annotatorDragOver) setAnnotatorDragOver(true)
  }, [annotatorDragOver])

  const handleAnnotatorDragLeave = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setAnnotatorDragOver(false)
  }, [])

  const handleAnnotatorDrop = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setAnnotatorDragOver(false)
    const file = event.dataTransfer?.files?.[0]
    if (!file) return
    const filePath = (file as File & { path?: string }).path
    if (filePath) {
      void openAnnotatorPath(filePath)
      return
    }
    console.warn('Dropped file has no path; unable to open.')
  }, [openAnnotatorPath])

  const openDocPicker = useCallback(() => {
    setDocDragOver(false)
    setIsDocPickerOpen(true)
  }, [])

  const closeDocPicker = useCallback(() => {
    setDocDragOver(false)
    setIsDocPickerOpen(false)
  }, [])

  const openDocPath = useCallback(async (path: string) => {
    if (!activeTab) return
    let targetPath = path
    try {
      if (window.api?.localfolderCopyFile) {
        targetPath = await window.api.localfolderCopyFile(path)
      }
    } catch (error) {
      console.error('Failed to copy DOCX into localfolder:', error)
    }
    updateTab(activeTab.id, { view: 'doc', docPath: targetPath, docNonce: Date.now() })
    closeDocPicker()
  }, [activeTab, closeDocPicker, updateTab])

  const handleDocPickFile = useCallback(async () => {
    try {
      const path = await window.api.openDocxFile()
      if (!path) return
      await openDocPath(path)
    } catch (error) {
      console.error('Failed to open DOCX picker:', error)
    }
  }, [openDocPath])

  const handleDocDragOver = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    if (!docDragOver) setDocDragOver(true)
  }, [docDragOver])

  const handleDocDragLeave = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setDocDragOver(false)
  }, [])

  const handleDocDrop = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setDocDragOver(false)
    const file = event.dataTransfer?.files?.[0]
    if (!file) return
    const filePath = (file as File & { path?: string }).path
    if (!filePath) {
      console.warn('Dropped file has no path; unable to open.')
      return
    }
    if (!filePath.toLowerCase().endsWith('.docx')) {
      console.warn('Only .docx files are supported.')
      return
    }
    void openDocPath(filePath)
  }, [openDocPath])

  // --- File opening ---
  const decodeBase64ToString = useCallback((base64: string) => {
    const binary = atob(base64)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i)
    }
    return new TextDecoder().decode(bytes)
  }, [])

  const decodeBase64ToBytes = useCallback((base64: string) => {
    const binary = atob(base64)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i)
    }
    return bytes
  }, [])

  const resolveBookmarkTarget = useCallback(async (item: LocalFolderEntry) => {
    try {
      const fullPath = await window.api.localfolderResolvePath(item.path)
      const raw = await window.api.readFile(fullPath)
      const parsed = JSON.parse(decodeBase64ToString(raw)) as { targetPath?: string }
      if (!parsed?.targetPath) return null
      const targetPath = parsed.targetPath
      const name = targetPath.split('/').pop() || 'Untitled'
      return { name, path: targetPath, type: 'file' as const }
    } catch (error) {
      console.error('Failed to resolve bookmark target:', error)
      return null
    }
  }, [decodeBase64ToString])

  const openFileForTab = useCallback(
    async (item: LocalFolderEntry, tabId: string) => {
      if (item.type !== 'file') return
      const lower = item.name.toLowerCase()

      if (lower.endsWith('.bookmark.json')) {
        const target = await resolveBookmarkTarget(item)
        if (target) await openFileForTab(target, tabId)
        return
      }

      if (lower.endsWith('.pptdeck.json')) {
        try {
          if (item.id) {
            updateTab(tabId, {
              view: 'ppt',
              pptId: item.id,
              pptTitle: item.title ?? ''
            })
            return
          }
          const fullPath = await window.api.localfolderResolvePath(item.path)
          const raw = await window.api.readFile(fullPath)
          const parsed = JSON.parse(decodeBase64ToString(raw)) as { id?: string; title?: string }
          if (!parsed?.id) return
          updateTab(tabId, {
            view: 'ppt',
            pptId: parsed.id,
            pptTitle: parsed.title ?? ''
          })
        } catch (error) {
          console.error('Failed to open presentation file:', error)
        }
        return
      }

      if (lower.endsWith('.json')) {
        try {
          if (item.id) {
            updateTab(tabId, {
              view: 'notebook',
              notebookId: item.id,
              notebookTitle: item.title ?? ''
            })
            return
          }
          const fullPath = await window.api.localfolderResolvePath(item.path)
          const raw = await window.api.readFile(fullPath)
          const parsed = JSON.parse(decodeBase64ToString(raw)) as { id?: string; title?: string }
          if (!parsed?.id) return
          updateTab(tabId, {
            view: 'notebook',
            notebookId: parsed.id,
            notebookTitle: parsed.title ?? ''
          })
        } catch (error) {
          console.error('Failed to open notebook file:', error)
        }
        return
      }

      if (lower.endsWith('.excalidraw')) {
        try {
          if (item.id) {
            updateTab(tabId, {
              view: 'draw',
              drawId: item.id,
              drawTitle: item.title ?? ''
            })
            return
          }
          const fullPath = await window.api.localfolderResolvePath(item.path)
          const raw = await window.api.readFile(fullPath)
          const parsed = JSON.parse(decodeBase64ToString(raw)) as { id?: string; title?: string }
          if (!parsed?.id) return
          updateTab(tabId, {
            view: 'draw',
            drawId: parsed.id,
            drawTitle: parsed.title ?? ''
          })
        } catch (error) {
          console.error('Failed to open drawing file:', error)
        }
        return
      }

      if (lower.endsWith('.pdf')) {
        try {
          const fullPath = await window.api.localfolderResolvePath(item.path)
          updateTab(tabId, { view: 'annotator', pdfPath: fullPath, pdfNonce: Date.now() })
        } catch (error) {
          console.error('Failed to open PDF file:', error)
        }
        return
      }

      if (lower.endsWith('.docx')) {
        try {
          const fullPath = await window.api.localfolderResolvePath(item.path)
          updateTab(tabId, { view: 'doc', docPath: fullPath, docNonce: Date.now() })
        } catch (error) {
          console.error('Failed to open DOCX file:', error)
        }
      }
    },
    [decodeBase64ToString, resolveBookmarkTarget, updateTab]
  )

  const openFileInTab = useCallback(async (item: LocalFolderEntry) => {
    await openFileForTab(item, activeTabId)
  }, [activeTabId, openFileForTab])

  const handleSelectFile = useCallback((item: LocalFolderEntry) => {
    setSelectedPath(item.path)
    void openFileInTab(item)
  }, [setSelectedPath, openFileInTab])

  const handleOpenDocPath = useCallback((filePath: string) => {
    if (!activeTab) return
    updateTab(activeTab.id, { view: 'doc', docPath: filePath, docNonce: Date.now() })
  }, [activeTab, updateTab])

  const handleWorkspaceOpenDocPath = useCallback((filePath: string) => {
    updateWorkspaceSession(activeWorkspaceOwnerId, previous => ({
      ...previous,
      content: { view: 'doc', docPath: filePath },
      activeTool: 'doc',
      saveState: 'idle',
      savedAt: null,
      dirty: false,
      pdfOpenRequest: null,
      docOpenRequest: { path: filePath, nonce: Date.now() }
    }))
  }, [activeWorkspaceOwnerId, updateWorkspaceSession])

  useEffect(() => {
    if (typeof window === 'undefined' || window.__PDFVIEWER_DEBUG__ !== true) return
    const onDebugOpenPdf = (event: Event) => {
      const detail = (event as CustomEvent<{ path?: unknown }>).detail
      const path = typeof detail?.path === 'string' ? detail.path.trim() : ''
      if (!path || !path.toLowerCase().endsWith('.pdf')) return
      const tabId = activeTab?.id ?? createTab('annotator', true)
      setActiveTabId(tabId)
      updateTab(tabId, { view: 'annotator', pdfPath: path, pdfNonce: Date.now() })
    }
    window.addEventListener('pdfviewer:debug-open-pdf', onDebugOpenPdf as EventListener)
    return () => {
      window.removeEventListener('pdfviewer:debug-open-pdf', onDebugOpenPdf as EventListener)
    }
  }, [activeTab?.id, createTab, setActiveTabId, updateTab])

  useEffect(() => {
    if (!autoRevealFiles) return
    expandToPath(selectedPath)
  }, [autoRevealFiles, expandToPath, selectedPath])


  const openFileInWorkspace = useCallback(
    async (ownerId: string, item: LocalFolderEntry) => {
      if (item.type !== 'file') return
      const lower = item.name.toLowerCase()

      if (lower.endsWith('.bookmark.json')) {
        const target = await resolveBookmarkTarget(item)
        if (target) await openFileInWorkspace(ownerId, target)
        return
      }

      if (lower.endsWith('.pptdeck.json')) {
        try {
          if (item.id) {
            updateWorkspaceSession(ownerId, previous => ({
              ...previous,
              content: {
                view: 'ppt',
                pptId: item.id,
                pptTitle: item.title ?? ''
              },
              activeTool: 'ppt',
              saveState: 'idle',
              savedAt: null,
              dirty: false,
              pdfOpenRequest: null,
              docOpenRequest: null
            }))
            return
          }
          const fullPath = await window.api.localfolderResolvePath(item.path)
          const raw = await window.api.readFile(fullPath)
          const parsed = JSON.parse(decodeBase64ToString(raw)) as { id?: string; title?: string }
          if (!parsed?.id) return
          updateWorkspaceSession(ownerId, previous => ({
            ...previous,
            content: {
              view: 'ppt',
              pptId: parsed.id,
              pptTitle: parsed.title ?? ''
            },
            activeTool: 'ppt',
            saveState: 'idle',
            savedAt: null,
            dirty: false,
            pdfOpenRequest: null,
            docOpenRequest: null
          }))
        } catch (error) {
          console.error('Failed to open presentation in workspace:', error)
        }
        return
      }

      if (lower.endsWith('.json')) {
        try {
          if (item.id) {
            updateWorkspaceSession(ownerId, previous => ({
              ...previous,
              content: {
                view: 'notebook',
                notebookId: item.id,
                notebookTitle: item.title ?? ''
              },
              activeTool: 'notebook',
              saveState: 'idle',
              savedAt: null,
              dirty: false,
              pdfOpenRequest: null,
              docOpenRequest: null
            }))
            return
          }
          const fullPath = await window.api.localfolderResolvePath(item.path)
          const raw = await window.api.readFile(fullPath)
          const parsed = JSON.parse(decodeBase64ToString(raw)) as { id?: string; title?: string }
          if (!parsed?.id) return
          updateWorkspaceSession(ownerId, previous => ({
            ...previous,
            content: {
              view: 'notebook',
              notebookId: parsed.id,
              notebookTitle: parsed.title ?? ''
            },
            activeTool: 'notebook',
            saveState: 'idle',
            savedAt: null,
            dirty: false,
            pdfOpenRequest: null,
            docOpenRequest: null
          }))
        } catch (error) {
          console.error('Failed to open notebook in workspace:', error)
        }
        return
      }

      if (lower.endsWith('.excalidraw')) {
        try {
          if (item.id) {
            updateWorkspaceSession(ownerId, previous => ({
              ...previous,
              content: {
                view: 'draw',
                drawId: item.id,
                drawTitle: item.title ?? ''
              },
              activeTool: 'draw',
              saveState: 'idle',
              savedAt: null,
              dirty: false,
              pdfOpenRequest: null,
              docOpenRequest: null
            }))
            return
          }
          const fullPath = await window.api.localfolderResolvePath(item.path)
          const raw = await window.api.readFile(fullPath)
          const parsed = JSON.parse(decodeBase64ToString(raw)) as { id?: string; title?: string }
          if (!parsed?.id) return
          updateWorkspaceSession(ownerId, previous => ({
            ...previous,
            content: {
              view: 'draw',
              drawId: parsed.id,
              drawTitle: parsed.title ?? ''
            },
            activeTool: 'draw',
            saveState: 'idle',
            savedAt: null,
            dirty: false,
            pdfOpenRequest: null,
            docOpenRequest: null
          }))
        } catch (error) {
          console.error('Failed to open drawing in workspace:', error)
        }
        return
      }

      if (lower.endsWith('.pdf')) {
        try {
          const fullPath = await window.api.localfolderResolvePath(item.path)
          updateWorkspaceSession(ownerId, previous => ({
            ...previous,
            content: { view: 'annotator' },
            activeTool: 'annotator',
            saveState: 'idle',
            savedAt: null,
            dirty: false,
            pdfOpenRequest: { path: fullPath, nonce: Date.now() },
            docOpenRequest: null
          }))
        } catch (error) {
          console.error('Failed to open PDF in workspace:', error)
        }
        return
      }

      if (lower.endsWith('.docx')) {
        try {
          const fullPath = await window.api.localfolderResolvePath(item.path)
          updateWorkspaceSession(ownerId, previous => ({
            ...previous,
            content: { view: 'doc', docPath: fullPath },
            activeTool: 'doc',
            saveState: 'idle',
            savedAt: null,
            dirty: false,
            pdfOpenRequest: null,
            docOpenRequest: { path: fullPath, nonce: Date.now() }
          }))
        } catch (error) {
          console.error('Failed to open DOCX in workspace:', error)
        }
      }
    },
    [
      decodeBase64ToString,
      resolveBookmarkTarget,
      updateWorkspaceSession
    ]
  )

  const handleOpenInNewTab = useCallback(async (item: LocalFolderEntry) => {
    const newTabId = createTab('landing', true)
    await openFileForTab(item, newTabId)
  }, [createTab, openFileForTab])

  const handleSplitRight = useCallback(async (item: LocalFolderEntry) => {
    setIsWorkspaceOpen(true)
    await openFileInWorkspace(activeWorkspaceOwnerId, item)
  }, [activeWorkspaceOwnerId, openFileInWorkspace, setIsWorkspaceOpen])

  const handleBookmarkFile = useCallback(async (item: LocalFolderEntry) => {
    try {
      await window.api.localfolderBookmark(item.path)
      await refreshBookmarks()
    } catch (error) {
      console.error('Failed to bookmark file:', error)
    }
  }, [refreshBookmarks])

  const handleRenameFile = useCallback(async (item: LocalFolderEntry, name: string) => {
    try {
      await window.api.localfolderRename({ path: item.path, name })
      await refreshFileTree()
    } catch (error) {
      console.error('Failed to rename file:', error)
    }
  }, [refreshFileTree])

  const handleCreateFolder = useCallback(
    async (name: string, parentPath: string | null) => {
      if (!name.trim()) return
    try {
      await window.api.localfolderCreateFolder({
        parentPath,
        name: name.trim()
      })
      await refreshFileTree()
      if (autoRevealFiles && parentPath) {
        expandToPath(`${parentPath}/_`)
      }
    } catch (error) {
      console.error('Failed to create folder:', error)
    }
    },
    [autoRevealFiles, expandToPath, refreshFileTree]
  )

  const handleMoveItem = useCallback(
    async (item: LocalFolderEntry, destinationPath: string | null) => {
      try {
        await window.api.localfolderMove({ path: item.path, destination: destinationPath })
        await refreshFileTree()
        if (autoRevealFiles && destinationPath) {
          expandToPath(`${destinationPath}/_`)
        }
      } catch (error) {
        console.error('Failed to move item:', error)
      }
    },
    [autoRevealFiles, expandToPath, refreshFileTree]
  )

  const handleDeleteFile = useCallback(async (item: LocalFolderEntry) => {
    try {
      await window.api.localfolderDelete(item.path)
      await refreshFileTree()
    } catch (error) {
      console.error('Failed to delete file:', error)
    }
  }, [refreshFileTree])

  const allFiles = useMemo(() => {
    const acc: LocalFolderEntry[] = []
    const walk = (nodes: LocalFolderEntry[]) => {
      nodes.forEach(node => {
        acc.push(node)
        if (node.type === 'folder' && node.children) {
          walk(node.children)
        }
      })
    }
    walk(fileTree)
    return acc
  }, [fileTree])

  const bookmarkedItems = useMemo(() => {
    if (bookmarks.size === 0) return []
    return allFiles.filter(item => item.type === 'file' && bookmarks.has(item.path))
  }, [allFiles, bookmarks])

  const notebookItems = useMemo(
    () =>
      allFiles.filter(
        item =>
          item.type === 'file' &&
          !!item.id &&
          item.name.toLowerCase().endsWith('.json') &&
          !item.name.toLowerCase().endsWith('.bookmark.json') &&
          !item.name.toLowerCase().endsWith('.pptdeck.json')
      ),
    [allFiles]
  )

  const notebookItemsById = useMemo(() => {
    const map = new Map<string, LocalFolderEntry>()
    notebookItems.forEach(item => {
      if (item.id) map.set(item.id, item)
    })
    return map
  }, [notebookItems])

  const allFilesByPath = useMemo(() => {
    const map = new Map<string, LocalFolderEntry>()
    allFiles.forEach(item => {
      if (item.type === 'file') {
        map.set(item.path, item)
      }
    })
    return map
  }, [allFiles])

  const allFilesById = useMemo(() => {
    const map = new Map<string, LocalFolderEntry>()
    allFiles.forEach(item => {
      if (item.type === 'file' && item.id) {
        map.set(item.id, item)
      }
    })
    return map
  }, [allFiles])

  const normalizeKnownPath = useCallback(
    (rawPath: string) => {
      if (allFilesByPath.has(rawPath)) return rawPath
      const filename = getPathFileName(rawPath).toLowerCase()
      let matchedPath: string | null = null
      let matchCount = 0
      for (const candidatePath of allFilesByPath.keys()) {
        if (getPathFileName(candidatePath).toLowerCase() !== filename) continue
        matchCount += 1
        if (matchCount > 1) return rawPath
        matchedPath = candidatePath
      }
      return matchedPath ?? rawPath
    },
    [allFilesByPath]
  )

  const sourceRelationshipFile = useMemo<RelationshipFileRef | null>(() => {
    if (!activeTab) return null
    if (activeTab.view === 'annotator' && activeTab.pdfPath) {
      const canonicalPath = normalizeKnownPath(activeTab.pdfPath)
      return {
        id: buildRelationshipNodeId('annotator', canonicalPath),
        label: getPathFileName(activeTab.pdfPath),
        view: 'annotator',
        path: activeTab.pdfPath
      }
    }
    if (activeTab.view === 'doc' && activeTab.docPath) {
      const canonicalPath = normalizeKnownPath(activeTab.docPath)
      return {
        id: buildRelationshipNodeId('doc', canonicalPath),
        label: getPathFileName(activeTab.docPath),
        view: 'doc',
        path: activeTab.docPath
      }
    }
    if (activeTab.view === 'notebook' && activeTab.notebookId) {
      return {
        id: buildRelationshipNodeId('notebook', activeTab.notebookId),
        label: activeTab.notebookTitle || 'Untitled note',
        view: 'notebook',
        path: notebookItemsById.get(activeTab.notebookId)?.path
      }
    }
    if (activeTab.view === 'draw' && activeTab.drawId) {
      return {
        id: buildRelationshipNodeId('draw', activeTab.drawId),
        label: activeTab.drawTitle || 'Untitled drawing',
        view: 'draw'
      }
    }
    if (activeTab.view === 'ppt' && activeTab.pptId) {
      return {
        id: buildRelationshipNodeId('ppt', activeTab.pptId),
        label: activeTab.pptTitle || 'Untitled presentation',
        view: 'ppt'
      }
    }
    return null
  }, [activeTab, normalizeKnownPath, notebookItemsById])

  const workspaceReferenceFile = useMemo<RelationshipFileRef | null>(() => {
    if (!workspaceContent) return null
    if (workspaceContent.view === 'annotator' && workspacePdfOpenRequest?.path) {
      const canonicalPath = normalizeKnownPath(workspacePdfOpenRequest.path)
      return {
        id: buildRelationshipNodeId('annotator', canonicalPath),
        label: getPathFileName(workspacePdfOpenRequest.path),
        view: 'annotator',
        path: workspacePdfOpenRequest.path
      }
    }
    if (workspaceContent.view === 'doc') {
      const path = workspaceDocOpenRequest?.path ?? workspaceContent.docPath
      if (!path) return null
      const canonicalPath = normalizeKnownPath(path)
      return {
        id: buildRelationshipNodeId('doc', canonicalPath),
        label: getPathFileName(path),
        view: 'doc',
        path
      }
    }
    if (workspaceContent.view === 'notebook' && workspaceContent.notebookId) {
      return {
        id: buildRelationshipNodeId('notebook', workspaceContent.notebookId),
        label: workspaceContent.notebookTitle || 'Untitled note',
        view: 'notebook',
        path: notebookItemsById.get(workspaceContent.notebookId)?.path
      }
    }
    if (workspaceContent.view === 'draw' && workspaceContent.drawId) {
      return {
        id: buildRelationshipNodeId('draw', workspaceContent.drawId),
        label: workspaceContent.drawTitle || 'Untitled drawing',
        view: 'draw'
      }
    }
    if (workspaceContent.view === 'ppt' && workspaceContent.pptId) {
      return {
        id: buildRelationshipNodeId('ppt', workspaceContent.pptId),
        label: workspaceContent.pptTitle || 'Untitled presentation',
        view: 'ppt'
      }
    }
    return null
  }, [normalizeKnownPath, notebookItemsById, workspaceContent, workspaceDocOpenRequest, workspacePdfOpenRequest])

  const upsertWorkspaceRelationship = useCallback(
    (source: RelationshipFileRef, target: RelationshipFileRef) => {
      if (source.id === target.id) return
      const relationId = `${source.id}->${target.id}`
      setWorkspaceRelationships(previous => {
        const existingIndex = previous.findIndex(relation => relation.id === relationId)
        const existingMentions = existingIndex >= 0 ? previous[existingIndex]?.mentions ?? 1 : 0
        const nextRelation: WorkspaceRelationship = {
          id: relationId,
          source,
          target,
          updatedAt: Date.now(),
          mentions: Math.min(999, existingMentions + 1)
        }
        if (existingIndex === -1) {
          return [nextRelation, ...previous].slice(0, 800)
        }
        const next = [...previous]
        next[existingIndex] = nextRelation
        return next
      })
    },
    []
  )

  useEffect(() => {
    if (!isWorkspaceOpen) return
    if (!sourceRelationshipFile || !workspaceReferenceFile) return
    upsertWorkspaceRelationship(sourceRelationshipFile, workspaceReferenceFile)
  }, [isWorkspaceOpen, sourceRelationshipFile, upsertWorkspaceRelationship, workspaceReferenceFile])

  const graphNodeRecords = useMemo<GraphNodeRecord[]>(() => {
    const nodes = new Map<string, GraphNodeRecord>()
    const fileByPath = new Map<string, LocalFolderEntry>()

    allFiles.forEach(item => {
      if (item.type === 'file') {
        fileByPath.set(item.path, item)
      }
    })

    allFiles.forEach(item => {
      if (item.type !== 'file') return
      const relationRef = toRelationshipRefFromEntry(item)
      if (relationRef) {
        nodes.set(relationRef.id, {
          id: relationRef.id,
          label: relationRef.label,
          subtitle: item.path,
          kind: relationRef.view,
          createdAt: item.createdAt,
          updatedAt: item.updatedAt,
          fileExtension: inferFileExtension(item.path, relationRef.label),
          path: item.path,
          fileRef: relationRef
        })
        return
      }
      const fallbackId = `file:${item.path}`
      nodes.set(fallbackId, {
        id: fallbackId,
        label: item.title || item.name,
        subtitle: item.path,
        kind: 'file',
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
        fileExtension: inferFileExtension(item.path, item.title || item.name),
        path: item.path
      })
    })

    workspaceRelationships.forEach(relation => {
      const source = relation.source
      if (!nodes.has(source.id)) {
        const sourceFile = source.path ? fileByPath.get(source.path) : undefined
        nodes.set(source.id, {
          id: source.id,
          label: source.label,
          subtitle: source.path,
          kind: source.view,
          createdAt: sourceFile?.createdAt,
          updatedAt: sourceFile?.updatedAt,
          fileExtension: inferFileExtension(source.path, source.label),
          path: source.path,
          fileRef: source
        })
      }
      const target = relation.target
      if (!nodes.has(target.id)) {
        const targetFile = target.path ? fileByPath.get(target.path) : undefined
        nodes.set(target.id, {
          id: target.id,
          label: target.label,
          subtitle: target.path,
          kind: target.view,
          createdAt: targetFile?.createdAt,
          updatedAt: targetFile?.updatedAt,
          fileExtension: inferFileExtension(target.path, target.label),
          path: target.path,
          fileRef: target
        })
      }
    })

    return Array.from(nodes.values())
  }, [allFiles, workspaceRelationships])

  const graphNodes = useMemo<GraphNode[]>(
    () =>
      graphNodeRecords.map(node => ({
        id: node.id,
        label: node.label,
        subtitle: node.subtitle,
        kind: node.kind,
        createdAt: node.createdAt,
        updatedAt: node.updatedAt,
        fileExtension: node.fileExtension
      })),
    [graphNodeRecords]
  )

  const graphNodeById = useMemo(() => {
    const map = new Map<string, GraphNodeRecord>()
    graphNodeRecords.forEach(node => {
      map.set(node.id, node)
    })
    return map
  }, [graphNodeRecords])

  const graphEdges = useMemo<GraphEdge[]>(() => {
    const seen = new Set<string>()
    const edges: GraphEdge[] = []
    workspaceRelationships.forEach(relation => {
      if (relation.source.id === relation.target.id) return
      if (!graphNodeById.has(relation.source.id) || !graphNodeById.has(relation.target.id)) return
      if (seen.has(relation.id)) return
      seen.add(relation.id)
      edges.push({
        id: relation.id,
        sourceId: relation.source.id,
        targetId: relation.target.id,
        updatedAt: relation.updatedAt,
        weight: relation.mentions
      })
    })
    return edges
  }, [graphNodeById, workspaceRelationships])

  const activePdfPath = activeTab?.view === 'annotator' ? (activeTab.pdfPath ?? null) : null

  const loadPdfLinkedNotes = useCallback(async () => {
    if (!activePdfPath || !window.api?.pdfNoteLinksGet) {
      setPdfLinkedNotes([])
      return
    }
    try {
      const links = await window.api.pdfNoteLinksGet(activePdfPath)
      setPdfLinkedNotes(links)
    } catch (error) {
      console.error('Failed to load PDF linked notes:', error)
      setPdfLinkedNotes([])
    }
  }, [activePdfPath])

  useEffect(() => {
    void loadPdfLinkedNotes()
  }, [loadPdfLinkedNotes])

  const linkNoteToActivePdf = useCallback(
    async (noteId: string, noteTitle: string) => {
      if (!activePdfPath || !window.api?.pdfNoteLinksUpsert) return
      try {
        const updated = await window.api.pdfNoteLinksUpsert({
          filePath: activePdfPath,
          noteId,
          noteTitle
        })
        setPdfLinkedNotes(updated)
      } catch (error) {
        console.error('Failed to link note to PDF:', error)
      }
    },
    [activePdfPath]
  )

  const workspaceLinkedNotes = useMemo(
    () =>
      pdfLinkedNotes.map(link => {
        const match = allFilesById.get(link.noteId)
        const linkedTitle = match?.title || link.noteTitle || 'Untitled note'
        const linkedView = match ? inferRelationshipViewFromName(match.name) : null
        return {
          ...link,
          noteTitle: linkedTitle,
          missing: !match,
          type: inferWorkspaceLinkedType(linkedTitle, linkedView)
        }
      }),
    [allFilesById, pdfLinkedNotes]
  )

  const notePickerOptions = useMemo(() => {
    const query = notePickerQuery.trim().toLowerCase()
    const sorted = [...notebookItems].sort((a, b) =>
      (b.updatedAt ?? 0) - (a.updatedAt ?? 0)
    )
    if (!query) return sorted
    return sorted.filter(item => {
      const title = (item.title || '').toLowerCase()
      const name = item.name.toLowerCase()
      return title.includes(query) || name.includes(query)
    })
  }, [notePickerQuery, notebookItems])

  // --- Notebook/Draw callbacks ---
  const handleNotebookReady = useCallback((note: { id: string; title: string }) => {
    if (!activeTab) return
    updateTab(activeTab.id, {
      view: 'notebook',
      notebookId: note.id,
      notebookTitle: note.title
    })
  }, [activeTab, updateTab])

  const handleNotebookTitleChange = useCallback((payload: { id: string; title: string }) => {
    if (!activeTab) return
    updateTab(activeTab.id, { notebookTitle: payload.title })
    queueFileTreeRefresh()
  }, [activeTab, queueFileTreeRefresh, updateTab])

  const handleNotebookSaveStateChange = useCallback(
    (state: 'idle' | 'saving' | 'saved' | 'error') => {
      setNotebookSaveState(state)
    },
    []
  )

  const handleNotebookSaveMeta = useCallback((payload: { id: string; updatedAt: number }) => {
    setNotebookSavedAt(payload.updatedAt)
  }, [])

  const handleNotebookStatsChange = useCallback(
    (payload: { wordCount: number; charCount: number }) => {
      setNotebookStats(payload)
    },
    []
  )

  const handleDrawReady = useCallback((draw: { id: string; title: string }) => {
    if (!activeTab || activeTab.view !== 'draw') return
    updateTab(activeTab.id, {
      view: 'draw',
      drawId: draw.id,
      drawTitle: draw.title
    })
  }, [activeTab, updateTab])

  const handleDrawTitleChange = useCallback((payload: { id: string; title: string }) => {
    if (!activeTab || activeTab.view !== 'draw') return
    updateTab(activeTab.id, { drawTitle: payload.title })
    queueFileTreeRefresh()
  }, [activeTab, queueFileTreeRefresh, updateTab])

  const handlePptReady = useCallback((deck: { id: string; title: string }) => {
    if (!activeTab || activeTab.view !== 'ppt') return
    updateTab(activeTab.id, {
      view: 'ppt',
      pptId: deck.id,
      pptTitle: deck.title
    })
  }, [activeTab, updateTab])

  const handlePptTitleChange = useCallback((payload: { id: string; title: string }) => {
    if (!activeTab || activeTab.view !== 'ppt') return
    if (activeTab.pptId && payload.id !== activeTab.pptId) return
    updateTab(activeTab.id, { pptTitle: payload.title })
    queueFileTreeRefresh()
  }, [activeTab, queueFileTreeRefresh, updateTab])

  const handlePptStatsChange = useCallback((payload: {
    id: string
    slideCount: number
    pageWidth: number
    pageHeight: number
  }) => {
    if (!activeTab || activeTab.view !== 'ppt') return
    if (activeTab.pptId && payload.id !== activeTab.pptId) return
    updateTab(activeTab.id, {
      pptSlideCount: payload.slideCount,
      pptPageWidth: payload.pageWidth,
      pptPageHeight: payload.pageHeight
    })
  }, [activeTab, updateTab])

  const handlePptSaveStateChange = useCallback((payload: {
    id: string
    state: 'idle' | 'saving' | 'saved' | 'error'
    savedAt: number | null
  }) => {
    if (!activeTab || activeTab.view !== 'ppt') return
    if (activeTab.pptId && payload.id !== activeTab.pptId) return
    updateTab(activeTab.id, {
      pptSaveState: payload.state,
      pptSavedAt: payload.savedAt
    })
  }, [activeTab, updateTab])

  const handleWorkspaceNotebookReady = useCallback((note: { id: string; title: string }) => {
    updateWorkspaceSession(activeWorkspaceOwnerId, previous => ({
      ...previous,
      content: {
        view: 'notebook',
        notebookId: note.id,
        notebookTitle: note.title
      },
      activeTool: 'notebook',
      saveState: 'idle',
      savedAt: null,
      dirty: false,
      pdfOpenRequest: null,
      docOpenRequest: null
    }))
    void linkNoteToActivePdf(note.id, note.title)
  }, [activeWorkspaceOwnerId, linkNoteToActivePdf, updateWorkspaceSession])

  const handleWorkspaceNotebookTitleChange = useCallback((payload: { id: string; title: string }) => {
    updateWorkspaceSession(activeWorkspaceOwnerId, previous => {
      const prior = previous.content
      if (!prior || prior.view !== 'notebook' || prior.notebookId !== payload.id) return previous
      return {
        ...previous,
        content: { ...prior, notebookTitle: payload.title }
      }
    })
    void linkNoteToActivePdf(payload.id, payload.title)
    queueFileTreeRefresh()
  }, [activeWorkspaceOwnerId, linkNoteToActivePdf, queueFileTreeRefresh, updateWorkspaceSession])

  const handleWorkspaceNotebookSaveStateChange = useCallback(
    (state: 'idle' | 'saving' | 'saved' | 'error') => {
      updateWorkspaceSession(activeWorkspaceOwnerId, previous => {
        const prior = previous.content
        if (!prior || prior.view !== 'notebook') return previous
        return {
          ...previous,
          saveState: state,
          dirty: state === 'saving' || state === 'error' ? true : false
        }
      })
    },
    [activeWorkspaceOwnerId, updateWorkspaceSession]
  )

  const handleWorkspaceNotebookSaveMeta = useCallback((payload: { id: string; updatedAt: number }) => {
    updateWorkspaceSession(activeWorkspaceOwnerId, previous => {
      const prior = previous.content
      if (!prior || prior.view !== 'notebook' || prior.notebookId !== payload.id) return previous
      return {
        ...previous,
        saveState: 'saved',
        savedAt: payload.updatedAt,
        dirty: false
      }
    })
  }, [activeWorkspaceOwnerId, updateWorkspaceSession])

  const handleWorkspaceDrawReady = useCallback((draw: { id: string; title: string }) => {
    updateWorkspaceSession(activeWorkspaceOwnerId, previous => ({
      ...previous,
      content: {
        view: 'draw',
        drawId: draw.id,
        drawTitle: draw.title
      },
      activeTool: 'draw',
      saveState: 'idle',
      savedAt: null,
      dirty: false,
      pdfOpenRequest: null,
      docOpenRequest: null
    }))
  }, [activeWorkspaceOwnerId, updateWorkspaceSession])

  const handleWorkspaceDrawTitleChange = useCallback((payload: { id: string; title: string }) => {
    updateWorkspaceSession(activeWorkspaceOwnerId, previous => {
      const prior = previous.content
      if (!prior || prior.view !== 'draw' || prior.drawId !== payload.id) return previous
      return {
        ...previous,
        content: { ...prior, drawTitle: payload.title }
      }
    })
    queueFileTreeRefresh()
  }, [activeWorkspaceOwnerId, queueFileTreeRefresh, updateWorkspaceSession])

  const handleWorkspacePptReady = useCallback((deck: { id: string; title: string }) => {
    updateWorkspaceSession(activeWorkspaceOwnerId, previous => ({
      ...previous,
      content: {
        view: 'ppt',
        pptId: deck.id,
        pptTitle: deck.title
      },
      activeTool: 'ppt',
      saveState: 'idle',
      savedAt: null,
      dirty: false,
      pdfOpenRequest: null,
      docOpenRequest: null
    }))
  }, [activeWorkspaceOwnerId, updateWorkspaceSession])

  const handleWorkspacePptTitleChange = useCallback((payload: { id: string; title: string }) => {
    updateWorkspaceSession(activeWorkspaceOwnerId, previous => {
      const prior = previous.content
      if (!prior || prior.view !== 'ppt') return previous
      if (prior.pptId && prior.pptId !== payload.id) return previous
      return {
        ...previous,
        content: { ...prior, pptTitle: payload.title }
      }
    })
    queueFileTreeRefresh()
  }, [activeWorkspaceOwnerId, queueFileTreeRefresh, updateWorkspaceSession])

  const handleWorkspacePptSaveStateChange = useCallback((payload: {
    id: string
    state: 'idle' | 'saving' | 'saved' | 'error'
    savedAt: number | null
  }) => {
    updateWorkspaceSession(activeWorkspaceOwnerId, previous => {
      const prior = previous.content
      if (!prior || prior.view !== 'ppt') return previous
      if (prior.pptId && prior.pptId !== payload.id) return previous
      return {
        ...previous,
        saveState: payload.state,
        savedAt: payload.savedAt ?? previous.savedAt,
        dirty: payload.state === 'saving' || payload.state === 'error'
      }
    })
  }, [activeWorkspaceOwnerId, updateWorkspaceSession])

  const openWorkspaceNotebookAndLink = useCallback(
    async (noteId: string, noteTitle: string) => {
      setIsWorkspaceOpen(true)
      updateWorkspaceSession(activeWorkspaceOwnerId, previous => ({
        ...previous,
        content: {
          view: 'notebook',
          notebookId: noteId,
          notebookTitle: noteTitle
        },
        activeTool: 'notebook',
        saveState: 'idle',
        savedAt: null,
        dirty: false,
        pdfOpenRequest: null,
        docOpenRequest: null
      }))
      await linkNoteToActivePdf(noteId, noteTitle)
      queueFileTreeRefresh({ immediate: true })
    },
    [activeWorkspaceOwnerId, linkNoteToActivePdf, queueFileTreeRefresh, setIsWorkspaceOpen, updateWorkspaceSession]
  )

  const handleWorkspaceCreateNote = useCallback(async () => {
    const created = await createNotebookNote()
    await openWorkspaceNotebookAndLink(created.id, created.title)
  }, [createNotebookNote, openWorkspaceNotebookAndLink])

  const handleWorkspaceSelectNoteFromFolder = useCallback(() => {
    setNotePickerQuery('')
    setIsNotePickerOpen(true)
  }, [])

  const handleWorkspacePickExistingNote = useCallback(async (item: LocalFolderEntry) => {
    if (!item.id) return
    await openWorkspaceNotebookAndLink(item.id, item.title ?? '')
    setIsNotePickerOpen(false)
  }, [openWorkspaceNotebookAndLink])

  const handleOpenLinkedNoteInPanel = useCallback((noteId: string) => {
    const matched = allFilesById.get(noteId)
    const linked = workspaceLinkedNotes.find(note => note.noteId === noteId)
    setIsWorkspaceOpen(true)

    if (matched) {
      if (matched.path) {
        setSelectedPath(matched.path)
      }
      void openFileInWorkspace(activeWorkspaceOwnerId, matched)
      return
    }

    updateWorkspaceSession(activeWorkspaceOwnerId, previous => ({
      ...previous,
      content: {
        view: 'notebook',
        notebookId: noteId,
        notebookTitle: linked?.noteTitle ?? ''
      },
      activeTool: 'notebook',
      saveState: 'idle',
      savedAt: null,
      dirty: false,
      pdfOpenRequest: null,
      docOpenRequest: null
    }))
  }, [
    activeWorkspaceOwnerId,
    allFilesById,
    openFileInWorkspace,
    setIsWorkspaceOpen,
    setSelectedPath,
    updateWorkspaceSession,
    workspaceLinkedNotes
  ])

  const handleWorkspaceReturnHome = useCallback(() => {
    clearWorkspaceSession(activeWorkspaceOwnerId)
  }, [activeWorkspaceOwnerId, clearWorkspaceSession])

  const handleWorkspaceOpenInNewTab = useCallback(() => {
    if (!workspaceContent) return
    const newTabId = createTab('landing', true)

    if (workspaceContent.view === 'annotator') {
      if (!workspacePdfOpenRequest?.path) return
      updateTab(newTabId, {
        view: 'annotator',
        pdfPath: workspacePdfOpenRequest.path,
        pdfNonce: Date.now()
      })
      return
    }

    if (workspaceContent.view === 'doc') {
      const path = workspaceDocOpenRequest?.path ?? workspaceContent.docPath
      if (!path) return
      updateTab(newTabId, {
        view: 'doc',
        docPath: path,
        docNonce: Date.now()
      })
      return
    }

    if (workspaceContent.view === 'notebook') {
      updateTab(newTabId, {
        view: 'notebook',
        notebookId: workspaceContent.notebookId,
        notebookTitle: workspaceContent.notebookTitle
      })
      return
    }

    if (workspaceContent.view === 'draw') {
      updateTab(newTabId, {
        view: 'draw',
        drawId: workspaceContent.drawId,
        drawTitle: workspaceContent.drawTitle
      })
      return
    }

    if (workspaceContent.view === 'ppt') {
      updateTab(newTabId, {
        view: 'ppt',
        pptId: workspaceContent.pptId,
        pptTitle: workspaceContent.pptTitle
      })
    }
  }, [createTab, updateTab, workspaceContent, workspaceDocOpenRequest, workspacePdfOpenRequest])

  const openRelationshipInMain = useCallback(
    (fileRef: RelationshipFileRef) => {
      if (!activeTab) return
      const parsed = parseRelationshipNodeId(fileRef.id)
      if (!parsed) return
      const fallbackPath = fileRef.path ?? parsed.key

      if (fileRef.view === 'annotator') {
        updateTab(activeTab.id, {
          view: 'annotator',
          pdfPath: fallbackPath,
          pdfNonce: Date.now()
        })
      } else if (fileRef.view === 'doc') {
        updateTab(activeTab.id, {
          view: 'doc',
          docPath: fallbackPath,
          docNonce: Date.now()
        })
      } else if (fileRef.view === 'notebook') {
        updateTab(activeTab.id, {
          view: 'notebook',
          notebookId: parsed.key,
          notebookTitle: fileRef.label
        })
      } else if (fileRef.view === 'draw') {
        updateTab(activeTab.id, {
          view: 'draw',
          drawId: parsed.key,
          drawTitle: fileRef.label
        })
      } else if (fileRef.view === 'ppt') {
        updateTab(activeTab.id, {
          view: 'ppt',
          pptId: parsed.key,
          pptTitle: fileRef.label
        })
      }

      const selectedPathCandidate = normalizeKnownPath(fallbackPath)
      if (selectedPathCandidate && allFilesByPath.has(selectedPathCandidate)) {
        setSelectedPath(selectedPathCandidate)
      }
    },
    [activeTab, allFilesByPath, normalizeKnownPath, setSelectedPath, updateTab]
  )

  const openRelationshipInWorkspace = useCallback(
    (fileRef: RelationshipFileRef) => {
      const parsed = parseRelationshipNodeId(fileRef.id)
      if (!parsed) return
      const fallbackPath = fileRef.path ?? parsed.key
      setIsWorkspaceOpen(true)

      if (fileRef.view === 'annotator') {
        updateWorkspaceSession(activeWorkspaceOwnerId, previous => ({
          ...previous,
          content: { view: 'annotator' },
          activeTool: 'annotator',
          saveState: 'idle',
          savedAt: null,
          dirty: false,
          pdfOpenRequest: { path: fallbackPath, nonce: Date.now() },
          docOpenRequest: null
        }))
        return
      }
      if (fileRef.view === 'doc') {
        updateWorkspaceSession(activeWorkspaceOwnerId, previous => ({
          ...previous,
          content: { view: 'doc', docPath: fallbackPath },
          activeTool: 'doc',
          saveState: 'idle',
          savedAt: null,
          dirty: false,
          pdfOpenRequest: null,
          docOpenRequest: { path: fallbackPath, nonce: Date.now() }
        }))
        return
      }
      if (fileRef.view === 'notebook') {
        updateWorkspaceSession(activeWorkspaceOwnerId, previous => ({
          ...previous,
          content: {
            view: 'notebook',
            notebookId: parsed.key,
            notebookTitle: fileRef.label
          },
          activeTool: 'notebook',
          saveState: 'idle',
          savedAt: null,
          dirty: false,
          pdfOpenRequest: null,
          docOpenRequest: null
        }))
        return
      }
      if (fileRef.view === 'draw') {
        updateWorkspaceSession(activeWorkspaceOwnerId, previous => ({
          ...previous,
          content: {
            view: 'draw',
            drawId: parsed.key,
            drawTitle: fileRef.label
          },
          activeTool: 'draw',
          saveState: 'idle',
          savedAt: null,
          dirty: false,
          pdfOpenRequest: null,
          docOpenRequest: null
        }))
        return
      }
      if (fileRef.view === 'ppt') {
        updateWorkspaceSession(activeWorkspaceOwnerId, previous => ({
          ...previous,
          content: {
            view: 'ppt',
            pptId: parsed.key,
            pptTitle: fileRef.label
          },
          activeTool: 'ppt',
          saveState: 'idle',
          savedAt: null,
          dirty: false,
          pdfOpenRequest: null,
          docOpenRequest: null
        }))
      }
    },
    [activeWorkspaceOwnerId, setIsWorkspaceOpen, updateWorkspaceSession]
  )

  const handleGraphOpenInMain = useCallback(
    (nodeId: string) => {
      const node = graphNodeById.get(nodeId)
      if (!node) return
      if (node.path) {
        const item = allFilesByPath.get(node.path)
        if (item) {
          void openFileInTab(item)
          return
        }
      }
      if (node.fileRef) {
        openRelationshipInMain(node.fileRef)
      }
    },
    [allFilesByPath, graphNodeById, openFileInTab, openRelationshipInMain]
  )

  const handleGraphOpenInWorkspace = useCallback(
    (nodeId: string) => {
      const node = graphNodeById.get(nodeId)
      if (!node) return
      if (node.path) {
        const item = allFilesByPath.get(node.path)
        if (item) {
          setIsWorkspaceOpen(true)
          void openFileInWorkspace(activeWorkspaceOwnerId, item)
          return
        }
      }
      if (node.fileRef) {
        openRelationshipInWorkspace(node.fileRef)
      }
    },
    [
      activeWorkspaceOwnerId,
      allFilesByPath,
      graphNodeById,
      openFileInWorkspace,
      openRelationshipInWorkspace,
      setIsWorkspaceOpen
    ]
  )

  const handleGraphRenameNode = useCallback(
    async (nodeId: string, nextName: string) => {
      const node = graphNodeById.get(nodeId)
      if (!node?.path) return
      const trimmedName = nextName.trim()
      if (!trimmedName) return
      try {
        await window.api.localfolderRename({ path: node.path, name: trimmedName })
        await refreshFileTree()
      } catch (error) {
        console.error('Failed to rename file from graph:', error)
      }
    },
    [graphNodeById, refreshFileTree]
  )

  const handleGraphDeleteNode = useCallback(
    async (nodeId: string) => {
      const node = graphNodeById.get(nodeId)
      if (!node?.path) return
      try {
        await window.api.localfolderDelete(node.path)
        await refreshFileTree()
      } catch (error) {
        console.error('Failed to delete file from graph:', error)
      }
    },
    [graphNodeById, refreshFileTree]
  )

  const handleGraphNodePreview = useCallback(
    async (nodeId: string): Promise<{ snippet: string; status: 'ok' | 'unavailable' }> => {
      const node = graphNodeById.get(nodeId)
      if (!node?.path) {
        return {
          status: 'unavailable',
          snippet: 'No file path is available for this node.'
        }
      }

      const extension = inferFileExtension(node.path, node.label)
      if (!supportsTextPreview(extension)) {
        return {
          status: 'unavailable',
          snippet: 'Preview is available for text-based files only.'
        }
      }

      try {
        const looksAbsolute =
          node.path.startsWith('/') ||
          /^[a-zA-Z]:[\\/]/.test(node.path) ||
          node.path.startsWith('\\\\')
        const fullPath = looksAbsolute
          ? node.path
          : await window.api.localfolderResolvePath(node.path)
        const raw = await window.api.readFile(fullPath)
        const decoded = decodeBase64ToString(raw)
        const snippet = extractPreviewSnippet(decoded, 160)
        if (!snippet) {
          return {
            status: 'unavailable',
            snippet: 'No readable text found in this file.'
          }
        }
        return {
          status: 'ok',
          snippet
        }
      } catch (error) {
        console.error('Failed to build graph preview:', error)
        return {
          status: 'unavailable',
          snippet: 'Unable to load preview for this file.'
        }
      }
    },
    [decodeBase64ToString, graphNodeById]
  )

  const activeNotebookEntry = useMemo(() => {
    if (!activeTab?.notebookId) return null
    return allFiles.find(item => item.type === 'file' && item.id === activeTab.notebookId) ?? null
  }, [activeTab?.notebookId, allFiles])

  const isActiveNotebookBookmarked = useMemo(() => {
    if (!activeNotebookEntry) return false
    return bookmarks.has(activeNotebookEntry.path)
  }, [activeNotebookEntry, bookmarks])

  const clearWorkspaceNotice = useCallback(() => {
    if (workspaceNoticeTimerRef.current) {
      window.clearTimeout(workspaceNoticeTimerRef.current)
    }
    workspaceNoticeTimerRef.current = window.setTimeout(() => {
      setWorkspaceNotice('')
      workspaceNoticeTimerRef.current = null
    }, 1600)
  }, [])

  const handleNotebookShare = useCallback(async () => {
    if (!activeNotebookEntry) return
    try {
      const fullPath = await window.api.localfolderResolvePath(activeNotebookEntry.path)
      await navigator.clipboard.writeText(fullPath)
      setWorkspaceNotice('Path copied')
      clearWorkspaceNotice()
    } catch (error) {
      console.error('Failed to share notebook:', error)
      setWorkspaceNotice('Copy failed')
      clearWorkspaceNotice()
    }
  }, [activeNotebookEntry, clearWorkspaceNotice])

  const handleNotebookBookmark = useCallback(async () => {
    if (!activeNotebookEntry) return
    try {
      await window.api.localfolderBookmark(activeNotebookEntry.path)
      await refreshBookmarks()
      setWorkspaceNotice(isActiveNotebookBookmarked ? 'Bookmark removed' : 'Bookmarked')
      clearWorkspaceNotice()
    } catch (error) {
      console.error('Failed to toggle bookmark:', error)
      setWorkspaceNotice('Bookmark failed')
      clearWorkspaceNotice()
    }
  }, [activeNotebookEntry, clearWorkspaceNotice, isActiveNotebookBookmarked, refreshBookmarks])

  const handleNotebookExport = useCallback(async () => {
    if (!activeNotebookEntry) return
    try {
      if (typeof window.api?.saveNoteDialog !== 'function') {
        setWorkspaceNotice('Restart to enable export')
        clearWorkspaceNotice()
        return
      }
      const targetPath = await window.api.saveNoteDialog()
      if (!targetPath) return
      const fullPath = await window.api.localfolderResolvePath(activeNotebookEntry.path)
      const raw = await window.api.readFile(fullPath)
      const bytes = decodeBase64ToBytes(raw)
      await window.api.saveFile(targetPath, bytes)
      setWorkspaceNotice('Exported')
      clearWorkspaceNotice()
    } catch (error) {
      console.error('Failed to export notebook:', error)
      setWorkspaceNotice('Export failed')
      clearWorkspaceNotice()
    }
  }, [activeNotebookEntry, clearWorkspaceNotice, decodeBase64ToBytes])

  const handlePptExport = useCallback(async () => {
    if (!activeTab || activeTab.view !== 'ppt' || !activeTab.pptId) return
    try {
      if (typeof window.api?.savePptxDialog !== 'function') {
        setWorkspaceNotice('Restart to enable export')
        clearWorkspaceNotice()
        return
      }
      const targetPath = await window.api.savePptxDialog()
      if (!targetPath) return
      const deck = await loadDeck(activeTab.pptId)
      if (!deck) {
        setWorkspaceNotice('Presentation not found')
        clearWorkspaceNotice()
        return
      }
      const bytes = await exportDeckToPptxBytes(deck)
      await window.api.saveFile(targetPath, bytes)
      setWorkspaceNotice('Exported')
      clearWorkspaceNotice()
    } catch (error) {
      console.error('Failed to export presentation:', error)
      setWorkspaceNotice('Export failed')
      clearWorkspaceNotice()
    }
  }, [activeTab, clearWorkspaceNotice])

  return (
    <div className="landing-page">
      {/* Top Navigation */}
      <nav className="top-nav">
        <TabBar
          tabs={tabs}
          activeTabId={activeTabId}
          onTabSelect={setActiveTabId}
          onTabClose={handleCloseTab}
          onNewTab={handleNewTab}
        />
        <div className="right-actions">
          <button
            className="action-btn"
            type="button"
            onClick={openSettings}
            aria-label="Open preferences"
            title="Preferences (Cmd+,)"
          >
            <Settings size={18} />
          </button>
        </div>
      </nav>

      {/* Main Area */}
      <div className="main-area">
        <UtilityRibbon
          isCalendarActive={activeView === 'calendar'}
          isGraphActive={activeView === 'graph'}
          isSidebarOpen={isSidebarOpen}
          isWorkspaceOpen={isWorkspaceOpen}
          isTagsOpen={isTagsOpen}
          isSkillsOpen={isSkillsOpen}
          theme={theme}
          onToggleCalendar={handleToggleCalendar}
          onToggleGraph={handleToggleGraph}
          onToggleSidebar={() => setIsSidebarOpen(prev => !prev)}
          onToggleTags={() => setIsTagsOpen(prev => !prev)}
          onToggleWorkspace={toggleWorkspace}
          onToggleSkills={toggleSkills}
          onToggleTheme={toggleTheme}
        />

        <FileTreeSidebar
          isOpen={isSidebarOpen}
          isLoading={isLoading}
          fileTree={fileTree}
          flattenedFiles={flattenedFiles}
          expandedPaths={expandedPaths}
          selectedPath={
            activeView === 'landing' || activeView === 'calendar' || activeView === 'graph'
              ? null
              : selectedPath
          }
          bookmarks={bookmarks}
          onToggleSidebar={() => setIsSidebarOpen(prev => !prev)}
          onToggleFolder={toggleFolder}
          onSelectFile={handleSelectFile}
          onSplitRight={handleSplitRight}
          onOpenInNewTab={handleOpenInNewTab}
          onBookmark={handleBookmarkFile}
          onRename={handleRenameFile}
          onDelete={handleDeleteFile}
          onCreateFolder={handleCreateFolder}
          onCollapseAll={collapseAll}
          onMoveItem={handleMoveItem}
          autoRevealFiles={autoRevealFiles}
          onToggleAutoReveal={() => setAutoRevealFiles(prev => !prev)}
        />

        <TagsPanel
          isOpen={isTagsOpen}
          items={bookmarkedItems}
          onSelectFile={handleSelectFile}
        />

        {/* Content Area */}
        <main
          className={`content-area ${
            activeView === 'annotator' ||
            activeView === 'doc' ||
            activeView === 'ppt' ||
            activeView === 'notebook' ||
            activeView === 'draw'
              ? 'viewer-mode'
              : ''
          } ${
            activeView === 'notebook' ? 'notebook-mode' : ''
          } ${activeView === 'calendar' ? 'calendar-mode' : ''} ${
            activeView === 'graph' ? 'graph-mode' : ''
          }`}
          ref={contentAreaRef}
        >
          <div className={`content-split ${isWorkspaceOpen ? 'with-workspace' : ''}`}>
            <div className={`content-main ${isWorkspaceOpen ? 'with-workspace' : ''}`}>
              {activeView === 'landing' && (
                <WelcomeView
                  onSelectView={handleSetActiveView}
                  onOpenAnnotator={openAnnotatorPicker}
                  onOpenDoc={openDocPicker}
                />
              )}
              {activeView === 'calendar' && (
                <CalendarView
                  files={allFiles}
                  onOpenFile={item => {
                    void openFileInTab(item)
                  }}
                />
              )}
              {activeView === 'graph' && (
                <GraphView
                  nodes={graphNodes}
                  edges={graphEdges}
                  onOpenInMain={handleGraphOpenInMain}
                  onOpenInWorkspace={handleGraphOpenInWorkspace}
                  onRenameNode={handleGraphRenameNode}
                  onDeleteNode={handleGraphDeleteNode}
                  onRequestNodePreview={handleGraphNodePreview}
                />
              )}
              {activeView === 'annotator' && (
                <PDFViewer
                  onFilesystemChange={queueFileTreeRefresh}
                  openRequest={
                    activeTab?.pdfPath
                      ? { path: activeTab.pdfPath, nonce: activeTab.pdfNonce ?? 0 }
                      : null
                  }
                />
              )}
              {activeView === 'doc' && (
                <div className="main-workspace-card">
                  <DocEditor
                    onFilesystemChange={queueFileTreeRefresh}
                    openRequest={
                      activeTab?.docPath
                        ? { path: activeTab.docPath, nonce: activeTab.docNonce ?? 0 }
                        : null
                    }
                    onOpenPath={handleOpenDocPath}
                  />
                </div>
              )}
              {activeView === 'ppt' && (
                <div className="main-workspace-card">
                  <PPTEditor
                    deckId={activeTab?.pptId}
                    deckTitle={activeTab?.pptTitle}
                    onDeckReady={handlePptReady}
                    onDeckTitleChange={handlePptTitleChange}
                    onDeckStatsChange={handlePptStatsChange}
                    onSaveStateChange={handlePptSaveStateChange}
                    onFilesystemChange={queueFileTreeRefresh}
                  />
                </div>
              )}
              {activeView === 'notebook' && activeTab && (
                <div className="main-workspace-card">
                  <Notebook
                    noteId={activeTab.notebookId}
                    noteTitle={activeTab.notebookTitle}
                    onNoteReady={handleNotebookReady}
                    onNoteTitleChange={handleNotebookTitleChange}
                    onSaveStateChange={handleNotebookSaveStateChange}
                    onSaveMeta={handleNotebookSaveMeta}
                    onStatsChange={handleNotebookStatsChange}
                    onFilesystemChange={queueFileTreeRefresh}
                  />
                </div>
              )}
              {activeView === 'draw' && activeTab && (
                <div className="draw-host">
                  <div className="main-workspace-card">
                    <Draw
                      drawId={activeTab.drawId}
                      onDrawReady={handleDrawReady}
                      onDrawTitleChange={handleDrawTitleChange}
                      onFilesystemChange={queueFileTreeRefresh}
                    />
                  </div>
                </div>
              )}
            </div>
            <WorkspacePanel
              isOpen={isWorkspaceOpen}
              width={workspaceWidth}
              isResizing={isResizing}
              onStartResize={startResize}
              onClose={() => setIsWorkspaceOpen(false)}
              contextView={activeView}
              workspacePdfPath={activeView === 'annotator' ? (activeTab?.pdfPath ?? null) : null}
              workspaceLinkedNotes={workspaceLinkedNotes}
              onCreateWorkspaceNote={handleWorkspaceCreateNote}
              onSelectWorkspaceNote={handleWorkspaceSelectNoteFromFolder}
              onOpenLinkedNoteInPanel={handleOpenLinkedNoteInPanel}
              onReturnHome={handleWorkspaceReturnHome}
              onOpenWorkspaceInNewTab={handleWorkspaceOpenInNewTab}
              notebookSaveState={notebookSaveState}
              notebookSavedAt={notebookSavedAt}
              notebookTitle={activeTab?.notebookTitle ?? ''}
              notebookWordCount={notebookStats.wordCount}
              notebookCharCount={notebookStats.charCount}
              notebookBookmarked={isActiveNotebookBookmarked}
              pptTitle={activeTab?.pptTitle ?? ''}
              pptSlideCount={activeTab?.pptSlideCount ?? 0}
              pptPageWidth={activeTab?.pptPageWidth ?? 0}
              pptPageHeight={activeTab?.pptPageHeight ?? 0}
              pptSaveState={activeTab?.pptSaveState ?? 'idle'}
              pptSavedAt={activeTab?.pptSavedAt ?? null}
              workspaceContentView={workspaceContentView}
              workspaceToolSaveState={workspaceToolSaveState}
              workspaceToolSavedAt={workspaceToolSavedAt}
              workspaceNotice={workspaceNotice}
              onNotebookShare={handleNotebookShare}
              onNotebookBookmark={handleNotebookBookmark}
              onNotebookExport={handleNotebookExport}
              onPptExport={handlePptExport}
            >
              {workspaceContent && (
                <div className="workspace-content">
                  {workspaceContent.view === 'annotator' && (
                    <PDFViewer
                      onFilesystemChange={queueFileTreeRefresh}
                      openRequest={workspacePdfOpenRequest}
                    />
                  )}
                  {workspaceContent.view === 'doc' && (
                    <DocEditor
                      onFilesystemChange={queueFileTreeRefresh}
                      openRequest={workspaceDocOpenRequest}
                      onOpenPath={handleWorkspaceOpenDocPath}
                    />
                  )}
                  {workspaceContent.view === 'ppt' && (
                    <PPTEditor
                      deckId={workspaceContent.pptId}
                      deckTitle={workspaceContent.pptTitle}
                      onDeckReady={handleWorkspacePptReady}
                      onDeckTitleChange={handleWorkspacePptTitleChange}
                      onSaveStateChange={handleWorkspacePptSaveStateChange}
                      onFilesystemChange={queueFileTreeRefresh}
                    />
                  )}
                  {workspaceContent.view === 'notebook' && (
                    <Notebook
                      noteId={workspaceContent.notebookId}
                      noteTitle={workspaceContent.notebookTitle}
                      onNoteReady={handleWorkspaceNotebookReady}
                      onNoteTitleChange={handleWorkspaceNotebookTitleChange}
                      onSaveStateChange={handleWorkspaceNotebookSaveStateChange}
                      onSaveMeta={handleWorkspaceNotebookSaveMeta}
                      onFilesystemChange={queueFileTreeRefresh}
                      showOutline={false}
                    />
                  )}
                  {workspaceContent.view === 'draw' && (
                    <Draw
                      drawId={workspaceContent.drawId}
                      onDrawReady={handleWorkspaceDrawReady}
                      onDrawTitleChange={handleWorkspaceDrawTitleChange}
                      onFilesystemChange={queueFileTreeRefresh}
                    />
                  )}
                </div>
              )}
            </WorkspacePanel>
          </div>
        </main>
      </div>
      {isSettingsOpen && (
        <div className="settings-modal-backdrop" onMouseDown={closeSettings}>
          <div
            className="settings-modal-card"
            role="dialog"
            aria-modal="true"
            aria-label="Preferences"
            onMouseDown={event => event.stopPropagation()}
          >
            <div className="settings-modal-header">
              <div>
                <h2>Preferences</h2>
                <p>Tune density, motion, and navigation behavior for your workflow.</p>
              </div>
              <button
                type="button"
                className="settings-modal-close"
                onClick={closeSettings}
                aria-label="Close preferences"
              >
                <X size={16} />
              </button>
            </div>
            <div className="settings-toggle-list">
              <label className="settings-toggle-row">
                <div className="settings-toggle-copy">
                  <span>Compact density</span>
                  <small>Tighter tabs, file rows, and controls for high-information layouts.</small>
                </div>
                <input
                  className="settings-toggle"
                  type="checkbox"
                  checked={compactDensity}
                  onChange={event =>
                    updateUiPreferences({ compactDensity: event.target.checked })
                  }
                />
              </label>
              <label className="settings-toggle-row">
                <div className="settings-toggle-copy">
                  <span>Reduce motion</span>
                  <small>Minimizes animation and transition effects.</small>
                </div>
                <input
                  className="settings-toggle"
                  type="checkbox"
                  checked={reducedMotion}
                  onChange={event =>
                    updateUiPreferences({ reducedMotion: event.target.checked })
                  }
                />
              </label>
              <label className="settings-toggle-row">
                <div className="settings-toggle-copy">
                  <span>Auto reveal files</span>
                  <small>Keeps the file tree expanded to the active document.</small>
                </div>
                <input
                  className="settings-toggle"
                  type="checkbox"
                  checked={autoRevealFiles}
                  onChange={() => setAutoRevealFiles(prev => !prev)}
                />
              </label>
            </div>
            <div className="settings-shortcuts">
              <span>Shortcuts:</span>
              <code>Cmd/Ctrl+T</code>
              <code>Cmd/Ctrl+W</code>
              <code>Cmd/Ctrl+B</code>
              <code>Cmd/Ctrl+J</code>
              <code>Cmd/Ctrl+1..9</code>
            </div>
            <div className="settings-modal-actions">
              <button type="button" className="doc-modal-btn secondary" onClick={closeSettings}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}
      <SkillsPanel
        isOpen={isSkillsOpen}
        skills={defaultSkills}
        pinnedSkillIds={installedSkillIds}
        onClose={() => setIsSkillsOpen(false)}
        onPin={handlePinSkill}
        onUnpin={handleUnpinSkill}
      />
      {isAnnotatorPickerOpen && (
        <div
          className="annotator-modal-backdrop"
          onMouseDown={closeAnnotatorPicker}
        >
          <div
            className="annotator-modal-card"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="annotator-modal-header">
              <h2>Open a PDF</h2>
              <p>Drag a PDF here or choose one from your computer.</p>
            </div>
            <div
              className={`annotator-dropzone ${annotatorDragOver ? 'drag-over' : ''}`}
              onDragOver={handleAnnotatorDragOver}
              onDragLeave={handleAnnotatorDragLeave}
              onDrop={handleAnnotatorDrop}
            >
              <div className="annotator-dropzone-title">Drop PDF file</div>
              <div className="annotator-dropzone-subtitle">Only .pdf files are supported</div>
            </div>
            <div className="annotator-modal-actions">
              <button
                type="button"
                className="annotator-modal-btn secondary"
                onClick={closeAnnotatorPicker}
              >
                Cancel
              </button>
              <button
                type="button"
                className="annotator-modal-btn primary"
                onClick={handleAnnotatorPickFile}
              >
                Select File
              </button>
            </div>
          </div>
        </div>
      )}
      {isDocPickerOpen && (
        <div
          className="doc-modal-backdrop"
          onMouseDown={closeDocPicker}
        >
          <div
            className="doc-modal-card"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="doc-modal-header">
              <h2>Open a DOCX</h2>
              <p>Drag a DOCX here or choose one from your computer.</p>
            </div>
            <div
              className={`doc-modal-dropzone ${docDragOver ? 'drag-over' : ''}`}
              onDragOver={handleDocDragOver}
              onDragLeave={handleDocDragLeave}
              onDrop={handleDocDrop}
            >
              <div className="doc-modal-dropzone-title">Drop DOCX file</div>
              <div className="doc-modal-dropzone-subtitle">Only .docx files are supported</div>
            </div>
            <div className="doc-modal-actions">
              <button
                type="button"
                className="doc-modal-btn secondary"
                onClick={closeDocPicker}
              >
                Cancel
              </button>
              <button
                type="button"
                className="doc-modal-btn primary"
                onClick={handleDocPickFile}
              >
                Select File
              </button>
            </div>
          </div>
        </div>
      )}
      {isNotePickerOpen && (
        <div className="note-picker-modal-backdrop" onMouseDown={() => setIsNotePickerOpen(false)}>
          <div
            className="note-picker-modal-card"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="note-picker-modal-header">
              <h2>Select a note</h2>
              <p>Choose an existing note from your local folder.</p>
            </div>
            <div className="note-picker-search">
              <input
                value={notePickerQuery}
                onChange={event => setNotePickerQuery(event.target.value)}
                placeholder="Search notes"
                autoFocus
              />
            </div>
            <div className="note-picker-list">
              {notePickerOptions.length === 0 ? (
                <div className="note-picker-empty">No notes found.</div>
              ) : (
                notePickerOptions.map(item => (
                  <button
                    key={item.path}
                    type="button"
                    className="note-picker-item"
                    onClick={() => {
                      void handleWorkspacePickExistingNote(item)
                    }}
                  >
                    <span className="note-picker-item-title">{item.title || item.name}</span>
                    <span className="note-picker-item-path">{item.path}</span>
                  </button>
                ))
              )}
            </div>
            <div className="note-picker-actions">
              <button
                type="button"
                className="doc-modal-btn secondary"
                onClick={() => setIsNotePickerOpen(false)}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export default LandingPage
