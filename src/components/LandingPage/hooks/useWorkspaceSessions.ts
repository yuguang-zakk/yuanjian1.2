import { useCallback, useEffect, useState } from 'react'
import type { TabView } from './useTabManager'

const WORKSPACE_SESSIONS_STORAGE_KEY = 'pdfviewer.workspaceSessions.v1'

export type WorkspaceOpenRequest = {
  path: string
  nonce: number
}

export type WorkspaceSessionContent = {
  view: TabView
  notebookId?: string
  notebookTitle?: string
  drawId?: string
  drawTitle?: string
  docPath?: string
  pptId?: string
  pptTitle?: string
}

export type WorkspaceSession = {
  ownerId: string
  content: WorkspaceSessionContent | null
  pdfOpenRequest: WorkspaceOpenRequest | null
  docOpenRequest: WorkspaceOpenRequest | null
  activeTool: 'auto' | 'notebook' | 'annotator' | 'doc' | 'draw' | 'ppt'
  saveState: 'idle' | 'saving' | 'saved' | 'error'
  dirty: boolean
  savedAt: number | null
  updatedAt: number
}

export type WorkspaceSessionsMap = Record<string, WorkspaceSession>

export interface UseWorkspaceSessionsReturn {
  workspaceSessions: WorkspaceSessionsMap
  updateWorkspaceSession: (
    ownerId: string,
    updater: (previous: WorkspaceSession) => WorkspaceSession
  ) => void
  clearWorkspaceSession: (ownerId: string) => void
}

export function createWorkspaceSession(ownerId: string): WorkspaceSession {
  return {
    ownerId,
    content: null,
    pdfOpenRequest: null,
    docOpenRequest: null,
    activeTool: 'auto',
    saveState: 'idle',
    dirty: false,
    savedAt: null,
    updatedAt: Date.now()
  }
}

function sanitizeSession(ownerId: string, raw: unknown): WorkspaceSession {
  const base = createWorkspaceSession(ownerId)
  if (!raw || typeof raw !== 'object') return base
  const candidate = raw as Partial<WorkspaceSession>
  const content =
    candidate.content && typeof candidate.content === 'object'
      ? (candidate.content as WorkspaceSessionContent)
      : null
  const pdfOpenRequest =
    candidate.pdfOpenRequest &&
    typeof candidate.pdfOpenRequest.path === 'string' &&
    typeof candidate.pdfOpenRequest.nonce === 'number'
      ? candidate.pdfOpenRequest
      : null
  const docOpenRequest =
    candidate.docOpenRequest &&
    typeof candidate.docOpenRequest.path === 'string' &&
    typeof candidate.docOpenRequest.nonce === 'number'
      ? candidate.docOpenRequest
      : null
  return {
    ownerId,
    content,
    pdfOpenRequest,
    docOpenRequest,
    activeTool:
      candidate.activeTool === 'notebook' ||
      candidate.activeTool === 'annotator' ||
      candidate.activeTool === 'doc' ||
      candidate.activeTool === 'draw' ||
      candidate.activeTool === 'ppt'
        ? candidate.activeTool
        : 'auto',
    saveState:
      candidate.saveState === 'saving' ||
      candidate.saveState === 'saved' ||
      candidate.saveState === 'error'
        ? candidate.saveState
        : 'idle',
    dirty: Boolean(candidate.dirty),
    savedAt: typeof candidate.savedAt === 'number' ? candidate.savedAt : null,
    updatedAt:
      typeof candidate.updatedAt === 'number' && Number.isFinite(candidate.updatedAt)
        ? candidate.updatedAt
        : Date.now()
  }
}

function loadWorkspaceSessions(): WorkspaceSessionsMap {
  try {
    const raw = window.localStorage.getItem(WORKSPACE_SESSIONS_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (!parsed || typeof parsed !== 'object') return {}
    const next: WorkspaceSessionsMap = {}
    Object.entries(parsed).forEach(([ownerId, value]) => {
      if (!ownerId) return
      next[ownerId] = sanitizeSession(ownerId, value)
    })
    return next
  } catch {
    return {}
  }
}

export function useWorkspaceSessions(): UseWorkspaceSessionsReturn {
  const [workspaceSessions, setWorkspaceSessions] = useState<WorkspaceSessionsMap>(() =>
    loadWorkspaceSessions()
  )

  const updateWorkspaceSession = useCallback(
    (ownerId: string, updater: (previous: WorkspaceSession) => WorkspaceSession) => {
      setWorkspaceSessions(previous => {
        const current = previous[ownerId] ?? createWorkspaceSession(ownerId)
        const candidate = updater(current)
        if (candidate === current) return previous
        const nextSession: WorkspaceSession = {
          ...candidate,
          ownerId,
          updatedAt: Date.now()
        }
        return {
          ...previous,
          [ownerId]: nextSession
        }
      })
    },
    []
  )

  const clearWorkspaceSession = useCallback((ownerId: string) => {
    setWorkspaceSessions(previous => ({
      ...previous,
      [ownerId]: createWorkspaceSession(ownerId)
    }))
  }, [])

  useEffect(() => {
    try {
      window.localStorage.setItem(
        WORKSPACE_SESSIONS_STORAGE_KEY,
        JSON.stringify(workspaceSessions)
      )
    } catch {
      // Ignore storage failures.
    }
  }, [workspaceSessions])

  return {
    workspaceSessions,
    updateWorkspaceSession,
    clearWorkspaceSession
  }
}
