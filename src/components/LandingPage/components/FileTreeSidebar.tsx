import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Folder,
  ChevronLeft,
  ChevronDown,
  ChevronRight,
  FolderPlus,
  ChevronsDownUp,
  Search,
  Target,
  X,
  Check,
  Flag,
  File,
  FileText,
  Image,
  Pencil,
  Layers,
  Presentation,
  Bookmark,
  CheckSquare,
  ListChecks,
  Trash2,
  ExternalLink
} from 'lucide-react'
import type { LocalFolderEntry } from '@/types'
import type { FlatFileItem } from '../hooks'

interface FileTreeSidebarProps {
  isOpen: boolean
  isLoading: boolean
  fileTree: LocalFolderEntry[]
  flattenedFiles: FlatFileItem[]
  expandedPaths: Set<string>
  selectedPath: string | null
  bookmarks: Set<string>
  onToggleSidebar: () => void
  onToggleFolder: (path: string) => void
  onSelectFile: (item: LocalFolderEntry) => void
  onSplitRight: (item: LocalFolderEntry) => void
  onOpenInNewTab: (item: LocalFolderEntry) => void
  onBookmark: (item: LocalFolderEntry) => void
  onRename: (item: LocalFolderEntry, name: string) => void
  onDelete: (item: LocalFolderEntry) => void
  onCreateFolder: (name: string, parentPath: string | null) => void
  onCollapseAll: () => void
  onMoveItem: (item: LocalFolderEntry, destinationPath: string | null) => void
  autoRevealFiles: boolean
  onToggleAutoReveal: () => void
}

function getFileIcon(item: LocalFolderEntry) {
  if (item.type === 'folder') {
    return <Folder size={16} />
  }
  const lower = item.name.toLowerCase()
  if (lower.endsWith('.bookmark.json')) {
    return <Bookmark size={16} />
  }
  if (lower.endsWith('.png') || lower.endsWith('.jpg') || lower.endsWith('.jpeg')) {
    return <Image size={16} />
  }
  if (lower.endsWith('.pdf') || lower.endsWith('.md') || lower.endsWith('.txt')) {
    return <FileText size={16} />
  }
  if (lower.endsWith('.docx')) {
    return <FileText size={16} />
  }
  if (lower.endsWith('.pptdeck.json') || lower.endsWith('.pptx')) {
    return <Presentation size={16} />
  }
  if (lower.endsWith('.json')) {
    return <Pencil size={16} />
  }
  if (lower.endsWith('.excalidraw')) {
    return <Layers size={16} />
  }
  return <File size={16} />
}

function renderFileName(item: LocalFolderEntry) {
  if (item.type === 'file') {
    const lower = item.name.toLowerCase()
    if (lower.endsWith('.bookmark.json')) {
      const baseName = item.name.slice(0, -'.bookmark.json'.length) || 'Bookmark'
      return (
        <span className="file-name">
          <span className="file-base">{baseName}</span>
          <span className="file-ext">.bookmark</span>
        </span>
      )
    }
    if (lower.endsWith('.pptdeck.json')) {
      const baseName = item.name.slice(0, -'.pptdeck.json'.length) || 'Untitled'
      return (
        <span className="file-name">
          <span className="file-base">{baseName}</span>
          <span className="file-ext">.pptdeck</span>
        </span>
      )
    }
    if (lower.endsWith('.pptx')) {
      const baseName = item.name.slice(0, -'.pptx'.length) || 'Untitled'
      return (
        <span className="file-name">
          <span className="file-base">{baseName}</span>
          <span className="file-ext">.pptx</span>
        </span>
      )
    }
    if (lower.endsWith('.json')) {
      const baseName = item.name.slice(0, -5) || 'Untitled'
      return (
        <span className="file-name">
          <span className="file-base">{baseName}</span>
          <span className="file-ext">.json</span>
        </span>
      )
    }
    if (lower.endsWith('.excalidraw')) {
      const baseName = item.name.slice(0, -11) || 'Untitled'
      return (
        <span className="file-name">
          <span className="file-base">{baseName}</span>
          <span className="file-ext">.excalidraw</span>
        </span>
      )
    }
  }
  return <span className="file-name">{item.name}</span>
}

function flattenAll(nodes: LocalFolderEntry[], depth = 0, acc: FlatFileItem[] = []) {
  nodes.forEach(node => {
    acc.push({ ...node, depth })
    if (node.type === 'folder' && node.children?.length) {
      flattenAll(node.children, depth + 1, acc)
    }
  })
  return acc
}

function flattenVisible(
  nodes: LocalFolderEntry[],
  expandedPaths: Set<string>,
  depth = 0,
  acc: FlatFileItem[] = []
) {
  nodes.forEach(node => {
    acc.push({ ...node, depth })
    if (node.type === 'folder' && node.children?.length && expandedPaths.has(node.path)) {
      flattenVisible(node.children, expandedPaths, depth + 1, acc)
    }
  })
  return acc
}

function applyOrder(
  nodes: LocalFolderEntry[],
  orderMap: Record<string, string[]>,
  parentPath: string
): LocalFolderEntry[] {
  const order = orderMap[parentPath] ?? []
  const byPath = new Map(nodes.map(node => [node.path, node]))
  const ordered: LocalFolderEntry[] = []
  order.forEach(path => {
    const node = byPath.get(path)
    if (node) {
      ordered.push(node)
      byPath.delete(path)
    }
  })
  const remaining = Array.from(byPath.values())
  remaining.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'folder' ? -1 : 1
    return a.name.localeCompare(b.name)
  })
  return [...ordered, ...remaining].map(node =>
    node.type === 'folder' && node.children
      ? { ...node, children: applyOrder(node.children, orderMap, node.path) }
      : node
  )
}

function buildChildrenMap(
  nodes: LocalFolderEntry[],
  parentPath: string,
  map: Map<string, LocalFolderEntry[]>
) {
  map.set(parentPath, nodes)
  nodes.forEach(node => {
    if (node.type === 'folder' && node.children) {
      buildChildrenMap(node.children, node.path, map)
    }
  })
}

export const FileTreeSidebar: React.FC<FileTreeSidebarProps> = ({
  isOpen,
  isLoading,
  fileTree,
  flattenedFiles,
  expandedPaths,
  selectedPath,
  bookmarks,
  onToggleSidebar,
  onToggleFolder,
  onSelectFile,
  onSplitRight,
  onOpenInNewTab,
  onBookmark,
  onRename,
  onDelete,
  onCreateFolder,
  onCollapseAll,
  onMoveItem,
  autoRevealFiles,
  onToggleAutoReveal
}) => {
  const [searchQuery, setSearchQuery] = useState('')
  const [isSearchOpen, setIsSearchOpen] = useState(false)
  const [localFolderPath, setLocalFolderPath] = useState<string>('')
  const [inlineAction, setInlineAction] = useState<{
    type: 'create-folder' | 'rename'
    item?: LocalFolderEntry
    parentPath?: string | null
  } | null>(null)
  const [inlineValue, setInlineValue] = useState('')
  const [contextMenu, setContextMenu] = useState<{
    x: number
    y: number
    mode: 'single' | 'multi'
    item?: LocalFolderEntry
    items?: LocalFolderEntry[]
  } | null>(null)
  const [dragOverPath, setDragOverPath] = useState<string | null>(null)
  const [draggingPath, setDraggingPath] = useState<string | null>(null)
  const [draggingPaths, setDraggingPaths] = useState<string[] | null>(null)
  const [dragOverTrash, setDragOverTrash] = useState(false)
  const [selectionMode, setSelectionMode] = useState(false)
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(() => new Set())
  const lastSelectedIndexRef = useRef<number | null>(null)
  const selectionStateRef = useRef<{
    startX: number
    startY: number
    additive: boolean
    baseSelection: Set<string>
    active: boolean
  } | null>(null)
  const suppressClickRef = useRef(false)
  const inlineInputRef = useRef<HTMLInputElement | null>(null)
  const treeRef = useRef<HTMLDivElement | null>(null)
  const scrollTopRef = useRef(0)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const [selectionBox, setSelectionBox] = useState<{
    left: number
    top: number
    width: number
    height: number
  } | null>(null)
  const [orderMap, setOrderMap] = useState<Record<string, string[]>>(() => {
    try {
      const raw = window.localStorage.getItem('pdfviewer.fileOrder')
      return raw ? (JSON.parse(raw) as Record<string, string[]>) : {}
    } catch {
      return {}
    }
  })

  const closeContextMenu = useCallback(() => {
    setContextMenu(null)
  }, [])

  useEffect(() => {
    if (!inlineAction) return
    const frame = requestAnimationFrame(() => {
      inlineInputRef.current?.focus()
      inlineInputRef.current?.select()
    })
    return () => cancelAnimationFrame(frame)
  }, [inlineAction])

  useEffect(() => {
    try {
      window.localStorage.setItem('pdfviewer.fileOrder', JSON.stringify(orderMap))
    } catch {
      // Ignore storage failures.
    }
  }, [orderMap])

  useEffect(() => {
    let active = true
    window.api
      .notebookGetRoot()
      .then(path => {
        if (active) setLocalFolderPath(path)
      })
      .catch(error => {
        console.error('Failed to read local folder path:', error)
      })
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    if (selectionMode) return
    if (selectedPaths.size === 0) return
    setSelectedPaths(new Set())
    lastSelectedIndexRef.current = null
  }, [selectionMode, selectedPaths.size])

  useEffect(() => {
    if (!contextMenu) return
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (menuRef.current && target && menuRef.current.contains(target)) return
      setContextMenu(null)
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setContextMenu(null)
    }
    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [contextMenu])

  const orderedTree = useMemo(
    () => applyOrder(fileTree, orderMap, ''),
    [fileTree, orderMap]
  )

  const orderedFlattened = useMemo(
    () => flattenVisible(orderedTree, expandedPaths),
    [orderedTree, expandedPaths]
  )

  const pathLookup = useMemo(() => {
    const entries = flattenAll(orderedTree)
    return new Map(entries.map(item => [item.path, item]))
  }, [orderedTree])

  const orderedChildrenMap = useMemo(() => {
    const map = new Map<string, LocalFolderEntry[]>()
    buildChildrenMap(orderedTree, '', map)
    return map
  }, [orderedTree])

  const localFolderName = useMemo(() => {
    if (!localFolderPath) return 'localfolder'
    const normalized = localFolderPath.replace(/\\/g, '/').replace(/\/$/, '')
    const parts = normalized.split('/')
    return parts[parts.length - 1] || 'localfolder'
  }, [localFolderPath])

  const openLocalFolder = useCallback(async () => {
    if (typeof window.api.localfolderOpen === 'function') {
      await window.api.localfolderOpen()
      return
    }
    console.warn('localfolderOpen API not available; restart required.')
    alert('Please restart the app to enable opening the local folder in Finder.')
  }, [])

  const visibleFiles = useMemo(() => {
    if (!searchQuery.trim()) return orderedFlattened
    const query = searchQuery.trim().toLowerCase()
    return flattenAll(orderedTree).filter(item => item.name.toLowerCase().includes(query))
  }, [orderedFlattened, orderedTree, searchQuery])

  const selectedFileItem = useMemo(() => {
    if (!selectedPath) return null
    const entry = pathLookup.get(selectedPath)
    if (!entry || entry.type !== 'file') return null
    return entry
  }, [pathLookup, selectedPath])

  const selectAllVisible = useCallback(() => {
    const next = new Set<string>()
    visibleFiles.forEach(item => next.add(item.path))
    setSelectedPaths(next)
  }, [visibleFiles])

  const clearSelection = useCallback(() => {
    setSelectedPaths(new Set())
    lastSelectedIndexRef.current = null
  }, [])

  const getDragPaths = useCallback(
    (event?: React.DragEvent) => {
      if (draggingPaths && draggingPaths.length > 0) return draggingPaths
      if (event) {
        const raw = event.dataTransfer.getData('application/x-pdfviewer-items')
        if (raw) {
          try {
            const parsed = JSON.parse(raw)
            if (Array.isArray(parsed) && parsed.length > 0) return parsed
          } catch {
            // Ignore parse errors.
          }
        }
        const fallback = event.dataTransfer.getData('text/plain')
        if (fallback) return [fallback]
      }
      return []
    },
    [draggingPaths]
  )

  const updateSelectionFromBox = useCallback(
    (clientX: number, clientY: number) => {
      const state = selectionStateRef.current
      const tree = treeRef.current
      if (!state || !tree) return

      const minX = Math.min(state.startX, clientX)
      const maxX = Math.max(state.startX, clientX)
      const minY = Math.min(state.startY, clientY)
      const maxY = Math.max(state.startY, clientY)

      const treeRect = tree.getBoundingClientRect()
      const left = minX - treeRect.left + tree.scrollLeft
      const top = minY - treeRect.top + tree.scrollTop
      const width = Math.max(0, maxX - minX)
      const height = Math.max(0, maxY - minY)
      setSelectionBox({ left, top, width, height })

      const items = tree.querySelectorAll<HTMLElement>('.file-item[data-path]')
      const boxSelection = new Set<string>()
      items.forEach(node => {
        const rect = node.getBoundingClientRect()
        const overlaps =
          rect.right >= minX &&
          rect.left <= maxX &&
          rect.bottom >= minY &&
          rect.top <= maxY
        if (!overlaps) return
        const path = node.dataset.path
        if (path) boxSelection.add(path)
      })

      if (state.additive) {
        const merged = new Set(state.baseSelection)
        boxSelection.forEach(path => merged.add(path))
        setSelectedPaths(merged)
      } else {
        setSelectedPaths(boxSelection)
      }
    },
    [setSelectedPaths]
  )

  const handleSelectionPointerMove = useCallback(
    (event: PointerEvent) => {
      const state = selectionStateRef.current
      if (!state) return
      const dx = event.clientX - state.startX
      const dy = event.clientY - state.startY
      if (!state.active) {
        if (Math.hypot(dx, dy) < 4) return
        state.active = true
        suppressClickRef.current = true
        if (!state.additive) {
          setSelectedPaths(new Set())
        }
      }
      updateSelectionFromBox(event.clientX, event.clientY)
    },
    [updateSelectionFromBox]
  )

  const handleSelectionPointerUp = useCallback(
    (event: PointerEvent) => {
      const state = selectionStateRef.current
      if (state?.active) {
        updateSelectionFromBox(event.clientX, event.clientY)
      }
      selectionStateRef.current = null
      setSelectionBox(null)
      window.removeEventListener('pointermove', handleSelectionPointerMove)
      window.removeEventListener('pointerup', handleSelectionPointerUp)
      if (suppressClickRef.current) {
        requestAnimationFrame(() => {
          suppressClickRef.current = false
        })
      }
    },
    [handleSelectionPointerMove, updateSelectionFromBox]
  )

  const beginBoxSelection = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (!selectionMode || event.button !== 0) return
      if (inlineAction) return
      const target = event.target as HTMLElement | null
      if (!target) return
      if (target.closest('button, input, textarea, .file-inline-editor')) return
      selectionStateRef.current = {
        startX: event.clientX,
        startY: event.clientY,
        additive: event.shiftKey,
        baseSelection: new Set(selectedPaths),
        active: false
      }
      window.addEventListener('pointermove', handleSelectionPointerMove)
      window.addEventListener('pointerup', handleSelectionPointerUp)
      event.preventDefault()
    },
    [
      selectionMode,
      inlineAction,
      selectedPaths,
      handleSelectionPointerMove,
      handleSelectionPointerUp
    ]
  )

  useEffect(() => {
    const node = treeRef.current
    if (!node) return
    node.scrollTop = scrollTopRef.current
  }, [visibleFiles])

  const contextMenuItems = useMemo(() => {
    if (!contextMenu) return []
    if (contextMenu.mode === 'multi') {
      const items = contextMenu.items ?? []
      const fileItems = items.filter(
        entry =>
          entry.type === 'file' && !entry.name.toLowerCase().endsWith('.bookmark.json')
      )
      return [
        ...(fileItems.length > 0
          ? [
              {
                id: 'bookmark-selected',
                label: `Bookmark ${fileItems.length} file${fileItems.length === 1 ? '' : 's'}`,
                action: 'bookmark-selected'
              }
            ]
          : []),
        {
          id: 'delete-selected',
          label: `Delete ${items.length} item${items.length === 1 ? '' : 's'}`,
          action: 'delete-selected'
        }
      ]
    }
    const item = contextMenu.item
    if (!item) return []
    const lower = item.name.toLowerCase()
    const isBookmark = lower.endsWith('.bookmark.json')
    if (item.type === 'folder') {
      return [
        { id: 'rename', label: 'Rename', action: 'rename' },
        { id: 'delete', label: 'Delete', action: 'delete' }
      ]
    }
    return [
      { id: 'split', label: 'Split to right', action: 'split' },
      { id: 'new-tab', label: 'Open in new tab', action: 'new-tab' },
      ...(isBookmark ? [] : [{ id: 'bookmark', label: 'Bookmark', action: 'bookmark' }]),
      { id: 'rename', label: 'Rename', action: 'rename' },
      { id: 'delete', label: 'Delete', action: 'delete' }
    ]
  }, [contextMenu])

  const getRenameDefault = useCallback((item: LocalFolderEntry) => {
    const lower = item.name.toLowerCase()
    if (item.type === 'folder') return item.name
    if (lower.endsWith('.bookmark.json')) {
      return item.name.slice(0, -'.bookmark.json'.length)
    }
    const lastDot = item.name.lastIndexOf('.')
    if (lastDot > 0) return item.name.slice(0, lastDot)
    return item.name
  }, [])

  const beginCreateFolder = useCallback(() => {
    const selectedItem = selectedPath
      ? orderedFlattened.find(item => item.path === selectedPath)
      : null
    let parentPath: string | null = null
    if (selectedItem) {
      if (selectedItem.type === 'folder') {
        parentPath = selectedItem.path
      } else {
        const lastSlash = selectedItem.path.lastIndexOf('/')
        if (lastSlash > 0) parentPath = selectedItem.path.slice(0, lastSlash)
      }
    }
    setInlineAction({ type: 'create-folder', parentPath })
    setInlineValue('New Folder')
  }, [orderedFlattened, selectedPath])

  const commitInlineAction = useCallback(() => {
    if (!inlineAction) return
    const name = inlineValue.trim()
    if (!name) {
      setInlineAction(null)
      return
    }
    if (inlineAction.type === 'rename' && inlineAction.item) {
      onRename(inlineAction.item, name)
    }
    if (inlineAction.type === 'create-folder') {
      onCreateFolder(name, inlineAction.parentPath ?? null)
    }
    setInlineAction(null)
  }, [inlineAction, inlineValue, onCreateFolder, onRename])

  const cancelInlineAction = useCallback(() => {
    setInlineAction(null)
  }, [])

  const handleContextAction = useCallback(
    async (action: string, item?: LocalFolderEntry, items?: LocalFolderEntry[]) => {
      switch (action) {
        case 'split':
          if (item) onSplitRight(item)
          break
        case 'new-tab':
          if (item) onOpenInNewTab(item)
          break
        case 'bookmark':
          if (item) onBookmark(item)
          break
        case 'rename': {
          if (item) {
            const defaultName = getRenameDefault(item)
            setInlineAction({ type: 'rename', item })
            setInlineValue(defaultName)
          }
          break
        }
        case 'delete': {
          if (item) {
            const confirmed = window.confirm(`Delete ${item.name}?`)
            if (confirmed) onDelete(item)
          }
          break
        }
        case 'bookmark-selected': {
          const targets = (items ?? []).filter(
            entry =>
              entry.type === 'file' && !entry.name.toLowerCase().endsWith('.bookmark.json')
          )
          for (const entry of targets) {
            await onBookmark(entry)
          }
          break
        }
        case 'delete-selected': {
          const targets = items ?? []
          if (targets.length === 0) break
          const confirmed = window.confirm(
            `Delete ${targets.length} item${targets.length === 1 ? '' : 's'}?`
          )
          if (!confirmed) break
          targets.forEach(entry => onDelete(entry))
          break
        }
        default:
          break
      }
      closeContextMenu()
    },
    [closeContextMenu, getRenameDefault, onBookmark, onDelete, onOpenInNewTab, onSplitRight]
  )

  return (
    <aside className={`secondary-sidebar ${isOpen ? '' : 'collapsed'}`}>
      <div className="sidebar-header">
        <div className="sidebar-toolbar">
          <button
            className={`sidebar-icon-btn ${selectionMode ? 'active' : ''}`}
            onClick={() => setSelectionMode(prev => !prev)}
            title={selectionMode ? 'Selection mode on' : 'Selection mode off'}
            aria-pressed={selectionMode}
            type="button"
          >
            <CheckSquare size={16} />
          </button>
          {selectionMode && (
            <>
              <button
                className="sidebar-icon-btn"
                onClick={selectAllVisible}
                title="Select all"
                type="button"
              >
                <ListChecks size={16} />
              </button>
              <button
                className="sidebar-icon-btn"
                onClick={clearSelection}
                title="Clear selection"
                type="button"
              >
                <X size={16} />
              </button>
            </>
          )}
          <button
            className="sidebar-icon-btn"
            onClick={beginCreateFolder}
            title="Create folder"
            type="button"
          >
            <FolderPlus size={16} />
          </button>
          <button
            className="sidebar-icon-btn"
            onClick={onCollapseAll}
            title="Collapse all"
            type="button"
          >
            <ChevronsDownUp size={16} />
          </button>
          <button
            className={`sidebar-icon-btn ${autoRevealFiles ? 'active' : ''}`}
            onClick={onToggleAutoReveal}
            title={autoRevealFiles ? 'Auto reveal on' : 'Auto reveal off'}
            aria-pressed={autoRevealFiles}
            type="button"
          >
            <Target size={16} />
          </button>
          <button
            className={`sidebar-icon-btn ${isSearchOpen ? 'active' : ''}`}
            onClick={() => setIsSearchOpen(prev => !prev)}
            title="Search files"
            aria-pressed={isSearchOpen}
            type="button"
          >
            <Search size={16} />
          </button>
        </div>
        <button
          className="collapse-btn"
          onClick={onToggleSidebar}
          aria-label={isOpen ? 'Collapse sidebar' : 'Expand sidebar'}
        >
          {isOpen ? <ChevronLeft size={16} /> : <ChevronRight size={16} />}
        </button>
      </div>
      {isSearchOpen && (
        <div className="sidebar-search">
          <Search size={14} />
          <input
            value={searchQuery}
            onChange={event => setSearchQuery(event.target.value)}
            placeholder="Search files"
            aria-label="Search files"
          />
          {searchQuery && (
            <button
              type="button"
              className="sidebar-search-clear"
              onClick={() => setSearchQuery('')}
              title="Clear search"
            >
              <X size={14} />
            </button>
          )}
        </div>
      )}
      <div
        className="file-tree"
        ref={treeRef}
        onPointerDown={beginBoxSelection}
        onScroll={event => {
          scrollTopRef.current = event.currentTarget.scrollTop
        }}
        onContextMenu={event => {
          if (!selectionMode || selectedPaths.size === 0) return
          event.preventDefault()
          const items = Array.from(selectedPaths)
            .map(path => pathLookup.get(path))
            .filter((entry): entry is LocalFolderEntry => Boolean(entry))
          if (items.length === 0) return
          setContextMenu({
            x: event.clientX,
            y: event.clientY,
            mode: 'multi',
            items
          })
        }}
        onDragOver={event => {
          event.preventDefault()
          event.dataTransfer.dropEffect = 'move'
        }}
        onDrop={event => {
          event.preventDefault()
          const dragPaths = getDragPaths(event)
          if (dragPaths.length === 0) return
          dragPaths.forEach(path => {
            const sourceItem = pathLookup.get(path)
            if (!sourceItem) return
            onMoveItem(sourceItem, null)
          })
          setDragOverPath(null)
        }}
      >
        {selectionBox && (
          <div
            className="file-tree-selection-box"
            style={{
              left: `${selectionBox.left}px`,
              top: `${selectionBox.top}px`,
              width: `${selectionBox.width}px`,
              height: `${selectionBox.height}px`
            }}
          />
        )}
        {inlineAction?.type === 'create-folder' && (
          <div
            className="file-item file-inline-editor"
            style={{
              paddingLeft: (() => {
                if (!inlineAction.parentPath) return '8px'
                const parent = flattenedFiles.find(item => item.path === inlineAction.parentPath)
                const depth = parent ? parent.depth + 1 : 0
                return `${depth * 22 + 8}px`
              })()
            }}
          >
            <span className="chevron" />
            <span className="file-icon">
              <Folder size={16} />
            </span>
            <input
              ref={inlineInputRef}
              value={inlineValue}
              onChange={event => setInlineValue(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Enter') commitInlineAction()
                if (event.key === 'Escape') cancelInlineAction()
              }}
              onBlur={commitInlineAction}
            />
            <div className="file-inline-actions">
              <button
                type="button"
                onMouseDown={event => {
                  event.preventDefault()
                  commitInlineAction()
                }}
              >
                <Check size={14} />
              </button>
              <button
                type="button"
                onMouseDown={event => {
                  event.preventDefault()
                  cancelInlineAction()
                }}
              >
                <X size={14} />
              </button>
            </div>
          </div>
        )}
        {isLoading && <div className="file-tree-empty">Loading files...</div>}
        {!isLoading && visibleFiles.length === 0 && (
          <div className="file-tree-empty">
            {searchQuery.trim() ? 'No matches found.' : 'No files in localfolder yet.'}
          </div>
        )}
        {!isLoading &&
          visibleFiles.map((item, index) => {
            const isExpanded = expandedPaths.has(item.path)
            const isMultiSelected = selectionMode && selectedPaths.has(item.path)
            const isSelected = selectionMode
              ? isMultiSelected
              : item.type === 'file' && selectedPath === item.path
            if (inlineAction?.type === 'rename' && inlineAction.item?.path === item.path) {
              return (
                <div
                  key={item.path}
                  className={`file-item ${item.type} file-inline-editor`}
                  style={{ paddingLeft: `${item.depth * 22 + 8}px` }}
                >
                  <span className="chevron" />
                  <span className="file-icon">{getFileIcon(item)}</span>
                  <input
                    ref={inlineInputRef}
                    value={inlineValue}
                    onChange={event => setInlineValue(event.target.value)}
                    onKeyDown={event => {
                      if (event.key === 'Enter') commitInlineAction()
                      if (event.key === 'Escape') cancelInlineAction()
                    }}
                    onBlur={commitInlineAction}
                  />
                  <div className="file-inline-actions">
                    <button
                      type="button"
                      onMouseDown={event => {
                        event.preventDefault()
                        commitInlineAction()
                      }}
                    >
                      <Check size={14} />
                    </button>
                    <button
                      type="button"
                      onMouseDown={event => {
                        event.preventDefault()
                        cancelInlineAction()
                      }}
                    >
                      <X size={14} />
                    </button>
                  </div>
                </div>
              )
            }
            return (
              <div
                  key={item.path}
                  className={`file-item ${item.type} ${
                  isSelected ? 'selected' : ''
                } ${dragOverPath === item.path ? 'drag-over' : ''} ${
                  draggingPath === item.path ? 'dragging' : ''
                }`}
                  data-path={item.path}
                  style={{ paddingLeft: `${item.depth * 22 + 8}px` }}
                  tabIndex={0}
                role="treeitem"
                aria-expanded={item.type === 'folder' ? isExpanded : undefined}
                aria-label={`${item.type === 'folder' ? 'Folder' : 'File'}: ${item.name}`}
                onClick={event => {
                  if (suppressClickRef.current) {
                    suppressClickRef.current = false
                    return
                  }
                  if (selectionMode) {
                    setSelectedPaths(prev => {
                      const next = new Set(prev)
                      if (event.shiftKey && lastSelectedIndexRef.current !== null) {
                        const start = Math.min(lastSelectedIndexRef.current, index)
                        const end = Math.max(lastSelectedIndexRef.current, index)
                        for (let i = start; i <= end; i += 1) {
                          const target = visibleFiles[i]
                          if (target) next.add(target.path)
                        }
                      } else if (next.has(item.path)) {
                        next.delete(item.path)
                      } else {
                        next.add(item.path)
                      }
                      return next
                    })
                    lastSelectedIndexRef.current = index
                    return
                  }
                  if (item.type === 'folder') {
                    onToggleFolder(item.path)
                  } else {
                    onSelectFile(item)
                  }
                }}
                draggable
                onDragStart={event => {
                  const dragSet =
                    selectionMode && selectedPaths.has(item.path) && selectedPaths.size > 0
                      ? Array.from(selectedPaths)
                      : [item.path]
                  event.dataTransfer.setData(
                    'application/x-pdfviewer-items',
                    JSON.stringify(dragSet)
                  )
                  event.dataTransfer.setData('text/plain', item.path)
                  event.dataTransfer.effectAllowed = 'move'
                  setDraggingPath(item.path)
                  setDraggingPaths(dragSet)
                }}
                onDragEnd={() => {
                  setDraggingPath(null)
                  setDragOverPath(null)
                  setDraggingPaths(null)
                  setDragOverTrash(false)
                }}
                onDragOver={event => {
                  event.preventDefault()
                  event.stopPropagation()
                  event.dataTransfer.dropEffect = 'move'
                  setDragOverPath(item.path)
                }}
                onDragLeave={() => {
                  if (dragOverPath === item.path) setDragOverPath(null)
                }}
                onDrop={event => {
                  event.preventDefault()
                  event.stopPropagation()
                  const dragPaths = getDragPaths(event)
                  if (dragPaths.length === 0) return

                  const dragItems = dragPaths
                    .map(path => pathLookup.get(path))
                    .filter((entry): entry is LocalFolderEntry => Boolean(entry))

                  if (dragItems.length === 0) return

                  if (item.type === 'folder') {
                    dragItems.forEach(sourceItem => {
                      if (item.path.startsWith(`${sourceItem.path}/`)) return
                      onMoveItem(sourceItem, item.path)
                    })
                    setDragOverPath(null)
                    return
                  }

                  const getParentPath = (path: string) => {
                    const lastSlash = path.lastIndexOf('/')
                    return lastSlash > 0 ? path.slice(0, lastSlash) : ''
                  }

                  const targetParent = getParentPath(item.path)

                  if (dragItems.length > 1) {
                    dragItems.forEach(sourceItem => {
                      if (sourceItem.path === item.path) return
                      onMoveItem(sourceItem, targetParent || null)
                    })
                    setDragOverPath(null)
                    return
                  }

                  const sourceItem = dragItems[0]
                  if (!sourceItem || sourceItem.path === item.path) return

                  const sourceParent = getParentPath(sourceItem.path)
                  if (sourceParent !== targetParent) {
                    onMoveItem(sourceItem, targetParent || null)
                    setDragOverPath(null)
                    return
                  }

                  const siblings = orderedChildrenMap.get(targetParent) ?? []
                  const orderedPaths = siblings.map(entry => entry.path)
                  const filtered = orderedPaths.filter(path => path !== sourceItem.path)
                  const targetIndex = filtered.indexOf(item.path)
                  if (targetIndex === -1) return
                  filtered.splice(targetIndex, 0, sourceItem.path)
                  setOrderMap(prev => ({
                    ...prev,
                    [targetParent]: filtered
                  }))
                  setDragOverPath(null)
                }}
                onContextMenu={event => {
                  event.preventDefault()
                  if (selectionMode && selectedPaths.has(item.path)) {
                    const items = Array.from(selectedPaths)
                      .map(path => pathLookup.get(path))
                      .filter((entry): entry is LocalFolderEntry => Boolean(entry))
                    setContextMenu({
                      x: event.clientX,
                      y: event.clientY,
                      mode: 'multi',
                      items
                    })
                  } else {
                    setContextMenu({
                      x: event.clientX,
                      y: event.clientY,
                      mode: 'single',
                      item
                    })
                  }
                }}
                onKeyDown={e => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    if (selectionMode) {
                      setSelectedPaths(prev => {
                        const next = new Set(prev)
                        if (next.has(item.path)) {
                          next.delete(item.path)
                        } else {
                          next.add(item.path)
                        }
                        return next
                      })
                      lastSelectedIndexRef.current = index
                      return
                    }
                    if (item.type === 'folder') onToggleFolder(item.path)
                    else onSelectFile(item)
                  }
                }}
              >
                {selectionMode && (
                  <span className={`selection-box ${isMultiSelected ? 'checked' : ''}`}>
                    {isMultiSelected && <Check size={12} />}
                  </span>
                )}
                <span
                  className="chevron"
                  onClick={event => {
                    if (item.type !== 'folder') return
                    event.stopPropagation()
                    onToggleFolder(item.path)
                  }}
                >
                  {item.type === 'folder' &&
                    (isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />)}
                </span>
                <span className="file-icon">{getFileIcon(item)}</span>
                {renderFileName(item)}
                {item.type === 'file' && bookmarks.has(item.path) && (
                  <span className="bookmark-flag" title="Bookmarked">
                    <Flag size={12} />
                  </span>
                )}
              </div>
            )
          })}
      </div>
      {contextMenu && (
        <div
          className="file-context-menu"
          style={{ top: contextMenu.y, left: contextMenu.x }}
          ref={menuRef}
        >
          {contextMenuItems.map(option => (
            <button
              key={option.id}
              className="file-context-item"
              onClick={() =>
                handleContextAction(option.action, contextMenu.item, contextMenu.items)
              }
              type="button"
            >
              {option.label}
            </button>
          ))}
        </div>
      )}
      <div className="sidebar-bottom-actions">
        <button
          type="button"
          className={`quick-open-card ${selectedFileItem ? '' : 'disabled'}`}
          disabled={!selectedFileItem}
          onClick={() => {
            if (selectedFileItem) onOpenInNewTab(selectedFileItem)
          }}
          title={selectedFileItem ? 'Open selected file in new tab' : 'Select a file first'}
        >
          <ExternalLink size={16} />
          <span>Open tab</span>
        </button>
        <div
          className={`trash-card ${dragOverTrash ? 'drag-over' : ''}`}
          onDragOver={event => {
            event.preventDefault()
            event.dataTransfer.dropEffect = 'move'
            setDragOverTrash(true)
          }}
          onDragLeave={() => setDragOverTrash(false)}
          onDrop={event => {
            event.preventDefault()
            const dragPaths = getDragPaths(event)
            if (dragPaths.length === 0) return
            const dragItems = dragPaths
              .map(path => pathLookup.get(path))
              .filter((entry): entry is LocalFolderEntry => Boolean(entry))
            if (dragItems.length === 0) return
            const confirmed = window.confirm(
              `Delete ${dragItems.length} item${dragItems.length === 1 ? '' : 's'}?`
            )
            if (!confirmed) {
              setDragOverTrash(false)
              return
            }
            dragItems.forEach(item => onDelete(item))
            clearSelection()
            setDragOverTrash(false)
          }}
        >
          <Trash2 size={16} />
          <span>Trash</span>
        </div>
      </div>
      <div
        className="localfolder-card"
        role="button"
        tabIndex={0}
        title={localFolderPath || 'Open localfolder'}
        onClick={() => {
          void openLocalFolder()
        }}
        onKeyDown={event => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            void openLocalFolder()
          }
        }}
      >
        <Folder size={16} />
        <span>{localFolderName}</span>
      </div>
    </aside>
  )
}
