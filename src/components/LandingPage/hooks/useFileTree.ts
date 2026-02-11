import { useState, useCallback, useEffect, useMemo } from 'react'
import type { LocalFolderEntry } from '@/types'

export type FlatFileItem = LocalFolderEntry & { depth: number }

export interface UseFileTreeReturn {
  fileTree: LocalFolderEntry[]
  flattenedFiles: FlatFileItem[]
  expandedPaths: Set<string>
  selectedPath: string | null
  isLoading: boolean
  bookmarks: Set<string>
  setSelectedPath: (path: string | null) => void
  toggleFolder: (path: string) => void
  collapseAll: () => void
  expandToPath: (path: string | null) => void
  refreshBookmarks: () => Promise<void>
  refreshFileTree: (options?: { silent?: boolean }) => Promise<void>
}

function flattenTree(
  nodes: LocalFolderEntry[],
  expandedPaths: Set<string>,
  depth = 0,
  acc: FlatFileItem[] = []
): FlatFileItem[] {
  nodes.forEach(node => {
    acc.push({ ...node, depth })
    if (node.type === 'folder' && node.children?.length && expandedPaths.has(node.path)) {
      flattenTree(node.children, expandedPaths, depth + 1, acc)
    }
  })
  return acc
}

export function useFileTree(): UseFileTreeReturn {
  const [fileTree, setFileTree] = useState<LocalFolderEntry[]>([])
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(new Set())
  const [selectedPath, setSelectedPath] = useState<string | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [bookmarks, setBookmarks] = useState<Set<string>>(new Set())

  const refreshBookmarks = useCallback(async () => {
    try {
      const items = await window.api.localfolderBookmarksList()
      setBookmarks(new Set(items))
    } catch (error) {
      console.error('Failed to load bookmarks', error)
      setBookmarks(new Set())
    }
  }, [])

  const refreshFileTree = useCallback(async (options?: { silent?: boolean }) => {
    if (!options?.silent) {
      setIsLoading(true)
    }
    try {
      const entries = await window.api.localfolderList()
      setFileTree(entries)
      await refreshBookmarks()
    } catch (error) {
      console.error('Failed to load localfolder files', error)
      if (!options?.silent) {
        setFileTree([])
      }
    } finally {
      if (!options?.silent) {
        setIsLoading(false)
      }
    }
  }, [refreshBookmarks])

  const toggleFolder = useCallback((path: string) => {
    setExpandedPaths(prev => {
      const next = new Set(prev)
      if (next.has(path)) {
        next.delete(path)
      } else {
        next.add(path)
      }
      return next
    })
  }, [])

  const collapseAll = useCallback(() => {
    setExpandedPaths(new Set())
  }, [])

  const expandToPath = useCallback((path: string | null) => {
    if (!path) return
    const segments = path.split('/').filter(Boolean)
    if (segments.length <= 1) return
    setExpandedPaths(prev => {
      const next = new Set(prev)
      let current = ''
      for (let i = 0; i < segments.length - 1; i += 1) {
        current = current ? `${current}/${segments[i]}` : segments[i]
        next.add(current)
      }
      return next
    })
  }, [])

  const flattenedFiles = useMemo(
    () => flattenTree(fileTree, expandedPaths),
    [fileTree, expandedPaths]
  )

  // Initial load
  useEffect(() => {
    let active = true
    const loadFiles = async () => {
      if (!active) return
      await refreshFileTree()
    }
    loadFiles()
    return () => {
      active = false
    }
  }, [refreshFileTree])

  return {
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
  }
}
