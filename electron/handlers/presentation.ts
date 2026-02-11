import { ipcMain } from 'electron'
import { readFile, readdir, stat, unlink } from 'fs/promises'
import { join } from 'path'
import { randomUUID } from 'crypto'
import type { Dirent } from 'fs'
import { NOTEBOOK_ROOT, LOCALFOLDER_IGNORE, writeJsonAtomic, sanitizeTitle } from '../lib'
import type { PptDeckFile } from '../types'
import { ensureNotebookRoot, findAvailableFilename } from './filesystem'

const DECK_EXT = '.pptdeck.json'
const INDEX_MAX_AGE_MS = 10_000

type DeckIndexEntry = {
  path: string
  data: PptDeckFile
}

type DeckIndexState = {
  byId: Map<string, DeckIndexEntry>
  byPath: Map<string, string>
  directoryMtimeMs: number
  refreshedAt: number
}

const createEmptyIndex = (): DeckIndexState => ({
  byId: new Map<string, DeckIndexEntry>(),
  byPath: new Map<string, string>(),
  directoryMtimeMs: 0,
  refreshedAt: 0
})

let deckIndexState: DeckIndexState = createEmptyIndex()
let deckIndexRefreshPromise: Promise<void> | null = null

function isDeckFile(entry: Dirent): boolean {
  if (!entry.isFile()) return false
  return entry.name.toLowerCase().endsWith(DECK_EXT)
}

async function readDeckFile(filePath: string): Promise<PptDeckFile | null> {
  try {
    const raw = await readFile(filePath, 'utf-8')
    const parsed = JSON.parse(raw) as PptDeckFile
    if (!parsed || typeof parsed !== 'object') return null
    if (!parsed.id) return null
    return parsed
  } catch {
    return null
  }
}

async function getDirectoryMtimeMs(): Promise<number> {
  try {
    const info = await stat(NOTEBOOK_ROOT)
    return info.mtimeMs
  } catch {
    return 0
  }
}

function choosePreferredEntry(current: DeckIndexEntry | undefined, incoming: DeckIndexEntry): DeckIndexEntry {
  if (!current) return incoming
  const currentUpdatedAt = current.data.updatedAt ?? 0
  const incomingUpdatedAt = incoming.data.updatedAt ?? 0
  if (incomingUpdatedAt > currentUpdatedAt) return incoming
  if (incomingUpdatedAt < currentUpdatedAt) return current
  // Stable tie-breaker keeps behavior deterministic.
  return incoming.path.localeCompare(current.path) < 0 ? incoming : current
}

async function rebuildDeckIndex(): Promise<void> {
  await ensureNotebookRoot()
  let entries: Dirent[]
  try {
    entries = await readdir(NOTEBOOK_ROOT, { withFileTypes: true })
  } catch {
    deckIndexState = createEmptyIndex()
    return
  }

  const byId = new Map<string, DeckIndexEntry>()
  const byPath = new Map<string, string>()
  for (const entry of entries) {
    if (entry.name.startsWith('.') || LOCALFOLDER_IGNORE.has(entry.name)) continue
    if (!isDeckFile(entry)) continue
    const fullPath = join(NOTEBOOK_ROOT, entry.name)
    const data = await readDeckFile(fullPath)
    if (!data) continue
    const candidate: DeckIndexEntry = { path: fullPath, data }
    const preferred = choosePreferredEntry(byId.get(data.id), candidate)
    byId.set(data.id, preferred)
    byPath.set(preferred.path, data.id)
  }

  // Keep byPath in sync with deduplicated byId.
  byPath.clear()
  for (const [id, value] of byId.entries()) {
    byPath.set(value.path, id)
  }

  deckIndexState = {
    byId,
    byPath,
    directoryMtimeMs: await getDirectoryMtimeMs(),
    refreshedAt: Date.now()
  }
}

async function ensureDeckIndexFresh(options?: { force?: boolean }): Promise<void> {
  await ensureNotebookRoot()
  if (deckIndexRefreshPromise) {
    await deckIndexRefreshPromise
    return
  }

  const now = Date.now()
  const tooOld = now - deckIndexState.refreshedAt > INDEX_MAX_AGE_MS
  const force = options?.force === true
  if (!force && !tooOld) return

  const directoryMtimeMs = await getDirectoryMtimeMs()
  if (!force && deckIndexState.refreshedAt > 0 && directoryMtimeMs <= deckIndexState.directoryMtimeMs && !tooOld) {
    return
  }

  deckIndexRefreshPromise = rebuildDeckIndex()
  try {
    await deckIndexRefreshPromise
  } finally {
    deckIndexRefreshPromise = null
  }
}

async function listDeckFiles(): Promise<{ path: string; data: PptDeckFile }[]> {
  await ensureDeckIndexFresh()
  return Array.from(deckIndexState.byId.values()).map(entry => ({ path: entry.path, data: entry.data }))
}

async function findDeckFileById(id: string): Promise<{ path: string; data: PptDeckFile } | null> {
  await ensureDeckIndexFresh()
  const entry = deckIndexState.byId.get(id)
  if (entry) return { path: entry.path, data: entry.data }

  // Slow-path fallback in case of stale external change.
  await ensureDeckIndexFresh({ force: true })
  const forcedEntry = deckIndexState.byId.get(id)
  if (!forcedEntry) return null
  return { path: forcedEntry.path, data: forcedEntry.data }
}

function upsertDeckIndexEntry(id: string, path: string, data: PptDeckFile): void {
  const next: DeckIndexEntry = { path, data }
  const preferred = choosePreferredEntry(deckIndexState.byId.get(id), next)
  deckIndexState.byId.set(id, preferred)
  deckIndexState.byPath.set(preferred.path, id)
  if (preferred.path !== path) {
    deckIndexState.byPath.delete(path)
  }
  deckIndexState.refreshedAt = Date.now()
}

function removeDeckIndexEntry(id: string, path?: string): void {
  const existing = deckIndexState.byId.get(id)
  if (existing) {
    deckIndexState.byPath.delete(existing.path)
  }
  if (path) {
    deckIndexState.byPath.delete(path)
  }
  deckIndexState.byId.delete(id)
  deckIndexState.refreshedAt = Date.now()
}

async function writeDeckFile(id: string, data: PptDeckFile): Promise<PptDeckFile> {
  await ensureNotebookRoot()
  await ensureDeckIndexFresh()
  const existing = await findDeckFileById(id)
  const requestedTitle = sanitizeTitle(data.title || 'Untitled')
  const targetName = await findAvailableFilename(
    NOTEBOOK_ROOT,
    requestedTitle,
    DECK_EXT,
    existing?.path
  )
  const safeTitle = targetName.replace(/\.pptdeck\.json$/i, '')
  const targetPath = join(NOTEBOOK_ROOT, targetName)

  let createdAt = data.createdAt || Date.now()
  if (existing) {
    createdAt = existing.data.createdAt ?? createdAt
  }

  const fileData: PptDeckFile = {
    id,
    title: safeTitle,
    createdAt,
    updatedAt: Date.now(),
    deckData: data.deckData ?? {}
  }

  if (existing && existing.path !== targetPath) {
    await writeJsonAtomic(targetPath, fileData)
    await unlink(existing.path).catch(() => {})
    removeDeckIndexEntry(id, existing.path)
  } else {
    await writeJsonAtomic(targetPath, fileData)
  }
  upsertDeckIndexEntry(id, targetPath, fileData)
  return fileData
}

export function registerPresentationHandlers(): void {
  ipcMain.handle('ppt:list', async () => {
    const files = await listDeckFiles()
    return files
      .map(file => ({
        id: file.data.id,
        title: file.data.title,
        createdAt: file.data.createdAt,
        updatedAt: file.data.updatedAt
      }))
      .sort((a, b) => b.updatedAt - a.updatedAt)
  })

  ipcMain.handle('ppt:path', async (_, deckId: string) => {
    const file = await findDeckFileById(deckId)
    return file?.path ?? null
  })

  ipcMain.handle('ppt:read', async (_, deckId: string) => {
    const file = await findDeckFileById(deckId)
    return file?.data ?? null
  })

  ipcMain.handle('ppt:write', async (_, deckId: string, data: PptDeckFile) => {
    return writeDeckFile(deckId, data)
  })

  ipcMain.handle('ppt:create', async (_, title: string) => {
    const id = randomUUID()
    const now = Date.now()
    const deckFile: PptDeckFile = {
      id,
      title: sanitizeTitle(title || 'Untitled Presentation'),
      createdAt: now,
      updatedAt: now,
      deckData: {
        version: 1,
        page: { width: 960, height: 540 },
        slides: [
          {
            id: randomUUID(),
            name: 'Slide 1',
            notes: '',
            transition: 'none',
            elements: []
          }
        ]
      }
    }
    return writeDeckFile(id, deckFile)
  })

  ipcMain.handle('ppt:delete', async (_, deckId: string) => {
    const existing = await findDeckFileById(deckId)
    if (existing) {
      await unlink(existing.path).catch(() => {})
      removeDeckIndexEntry(deckId, existing.path)
    }
    return true
  })
}
