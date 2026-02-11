import { useState, useRef, useCallback, useMemo } from 'react'

export type TabView =
  | 'landing'
  | 'calendar'
  | 'graph'
  | 'annotator'
  | 'notebook'
  | 'draw'
  | 'doc'
  | 'ppt'

export interface Tab {
  id: string
  view: TabView
  calendarReturnView?: Exclude<TabView, 'calendar'>
  graphReturnView?: Exclude<TabView, 'graph'>
  notebookId?: string
  notebookTitle?: string
  drawId?: string
  drawTitle?: string
  pdfPath?: string
  pdfNonce?: number
  docPath?: string
  docNonce?: number
  pptId?: string
  pptTitle?: string
  pptSlideCount?: number
  pptPageWidth?: number
  pptPageHeight?: number
  pptSaveState?: 'idle' | 'saving' | 'saved' | 'error'
  pptSavedAt?: number | null
}

export interface UseTabManagerReturn {
  tabs: Tab[]
  activeTabId: string
  activeTab: Tab
  activeView: TabView
  setActiveTabId: (id: string) => void
  createTab: (view?: TabView, activate?: boolean) => string
  handleNewTab: () => void
  handleCloseTab: (tabId: string) => void
  updateTab: (tabId: string, updates: Partial<Tab>) => void
  updateActiveTab: (updates: Partial<Tab>) => void
}

export function useTabManager(): UseTabManagerReturn {
  const initialTabIdRef = useRef<string>(crypto.randomUUID())

  const [tabs, setTabs] = useState<Tab[]>(() => [
    { id: initialTabIdRef.current, view: 'landing' }
  ])
  const [activeTabId, setActiveTabId] = useState<string>(initialTabIdRef.current)

  const activeTab = useMemo(
    () => tabs.find(tab => tab.id === activeTabId) ?? tabs[0],
    [tabs, activeTabId]
  )

  const activeView = activeTab?.view ?? 'landing'

  const createTab = useCallback((view: TabView = 'landing', activate = true) => {
    const id = crypto.randomUUID()
    setTabs(prev => [...prev, { id, view }])
    if (activate) setActiveTabId(id)
    return id
  }, [])

  const handleNewTab = useCallback(() => {
    createTab('landing', true)
  }, [createTab])

  const handleCloseTab = useCallback((tabId: string) => {
    setTabs(prev => {
      if (prev.length === 1) {
        const id = crypto.randomUUID()
        setActiveTabId(id)
        return [{ id, view: 'landing' }]
      }

      const nextTabs = prev.filter(tab => tab.id !== tabId)

      if (activeTabId === tabId) {
        const closingIndex = prev.findIndex(tab => tab.id === tabId)
        const nextActive = nextTabs[closingIndex - 1] ?? nextTabs[0]
        if (nextActive) setActiveTabId(nextActive.id)
      }

      return nextTabs
    })
  }, [activeTabId])

  const updateTab = useCallback((tabId: string, updates: Partial<Tab>) => {
    setTabs(prev =>
      prev.map(tab => (tab.id === tabId ? { ...tab, ...updates } : tab))
    )
  }, [])

  const updateActiveTab = useCallback((updates: Partial<Tab>) => {
    if (!activeTab) return
    updateTab(activeTab.id, updates)
  }, [activeTab, updateTab])

  return {
    tabs,
    activeTabId,
    activeTab,
    activeView,
    setActiveTabId,
    createTab,
    handleNewTab,
    handleCloseTab,
    updateTab,
    updateActiveTab
  }
}
