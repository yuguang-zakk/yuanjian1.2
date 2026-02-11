import { readdir, readFile, writeFile, rm, rename } from 'fs/promises'
import { join, relative, parse } from 'path'
import type { Dirent } from 'fs'
import type { NotebookFile, NotebookIndexEntry } from '../types'

const NOTEBOOK_INDEX_VERSION = 1

type NotebookIndexedEntry = NotebookIndexEntry & {
  path: string
}

type NotebookIndexStore = {
  version: number
  updatedAt: number
  entries: NotebookIndexedEntry[]
}

type NotebookFileWithPath = {
  path: string
  data: NotebookFile
}

export type NotebookIndexManagerStats = {
  rebuildCount: number
  staleEntryPruneCount: number
}

type NotebookIndexManagerOptions = {
  rootDir: string
  indexFilePath: string
  ignoreNames?: ReadonlySet<string>
}

const toPosixPath = (value: string) => value.replace(/\\/g, '/')

const normalizeIndexedPath = (rootDir: string, fullPath: string) => {
  const relPath = toPosixPath(relative(rootDir, fullPath))
  return relPath.replace(/^\.\//, '')
}

const normalizeFiniteNumber = (value: unknown, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback

const hasOwn = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value, key)

const writeJsonAtomic = async (filePath: string, data: Record<string, unknown>) => {
  const directory = parse(filePath).dir
  const baseName = parse(filePath).base
  const tempPath = join(
    directory,
    `.${baseName}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`
  )
  try {
    await writeFile(tempPath, JSON.stringify(data, null, 2))
    await rename(tempPath, filePath)
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => {})
    throw error
  }
}

export function normalizeNotebookFile(payload: unknown): NotebookFile | null {
  if (!payload || typeof payload !== 'object') return null
  const record = payload as Record<string, unknown>
  const id = typeof record.id === 'string' ? record.id.trim() : ''
  if (!id) return null

  // Distinguish notebook payloads from other JSON files (e.g. .pptdeck.json).
  if (!hasOwn(record, 'snapshot') && !hasOwn(record, 'yjsUpdate')) return null

  const now = Date.now()
  const createdAt = normalizeFiniteNumber(record.createdAt, now)
  const updatedAt = normalizeFiniteNumber(record.updatedAt, createdAt)

  return {
    id,
    title: typeof record.title === 'string' ? record.title : '',
    createdAt,
    updatedAt,
    snapshot: hasOwn(record, 'snapshot') ? (record.snapshot ?? null) : null,
    yjsUpdate: typeof record.yjsUpdate === 'string' || record.yjsUpdate === null
      ? record.yjsUpdate
      : null
  }
}

const normalizeIndexEntry = (entry: unknown): NotebookIndexedEntry | null => {
  if (!entry || typeof entry !== 'object') return null
  const record = entry as Record<string, unknown>
  const id = typeof record.id === 'string' ? record.id.trim() : ''
  const path = typeof record.path === 'string' ? toPosixPath(record.path).replace(/^\.\//, '') : ''
  if (!id || !path) return null

  const now = Date.now()
  const createdAt = normalizeFiniteNumber(record.createdAt, now)
  const updatedAt = normalizeFiniteNumber(record.updatedAt, createdAt)

  return {
    id,
    title: typeof record.title === 'string' ? record.title : '',
    createdAt,
    updatedAt,
    path
  }
}

const dedupeIndexEntries = (entries: NotebookIndexedEntry[]): NotebookIndexedEntry[] => {
  const byId = new Map<string, NotebookIndexedEntry>()
  for (const entry of entries) {
    const current = byId.get(entry.id)
    if (!current) {
      byId.set(entry.id, entry)
      continue
    }

    if (entry.updatedAt > current.updatedAt) {
      byId.set(entry.id, entry)
      continue
    }

    if (entry.updatedAt === current.updatedAt && entry.path.localeCompare(current.path) < 0) {
      byId.set(entry.id, entry)
    }
  }

  return [...byId.values()].sort((a, b) => {
    if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt
    return a.id.localeCompare(b.id)
  })
}

const normalizeIndexStore = (payload: unknown): NotebookIndexStore | null => {
  if (!payload || typeof payload !== 'object') return null
  const record = payload as Record<string, unknown>
  if (!Array.isArray(record.entries)) return null

  const entries = dedupeIndexEntries(
    record.entries
      .map(entry => normalizeIndexEntry(entry))
      .filter((entry): entry is NotebookIndexedEntry => Boolean(entry))
  )

  const now = Date.now()
  return {
    version: normalizeFiniteNumber(record.version, NOTEBOOK_INDEX_VERSION),
    updatedAt: normalizeFiniteNumber(record.updatedAt, now),
    entries
  }
}

const isNotebookJsonFile = (entry: Dirent): boolean => {
  if (!entry.isFile()) return false
  const lowerName = entry.name.toLowerCase()
  if (!lowerName.endsWith('.json')) return false
  return lowerName !== 'index.json'
}

const toIndexEntry = (rootDir: string, path: string, data: NotebookFile): NotebookIndexedEntry => ({
  id: data.id,
  title: data.title,
  createdAt: data.createdAt,
  updatedAt: data.updatedAt,
  path: normalizeIndexedPath(rootDir, path)
})

const listNotebookFilesRecursive = async (
  dirPath: string,
  ignoreNames: ReadonlySet<string>
): Promise<string[]> => {
  let entries: Dirent[]
  try {
    entries = await readdir(dirPath, { withFileTypes: true })
  } catch {
    return []
  }

  const results: string[] = []
  for (const entry of entries) {
    if (entry.name.startsWith('.') || ignoreNames.has(entry.name)) continue
    const fullPath = join(dirPath, entry.name)
    if (entry.isDirectory()) {
      results.push(...(await listNotebookFilesRecursive(fullPath, ignoreNames)))
      continue
    }
    if (isNotebookJsonFile(entry)) {
      results.push(fullPath)
    }
  }

  return results
}

export function createNotebookIndexManager(options: NotebookIndexManagerOptions) {
  const { rootDir, indexFilePath, ignoreNames = new Set<string>() } = options

  let indexCache: NotebookIndexStore | null = null
  let loadPromise: Promise<NotebookIndexStore> | null = null
  let rebuildPromise: Promise<NotebookIndexStore> | null = null
  const stats: NotebookIndexManagerStats = {
    rebuildCount: 0,
    staleEntryPruneCount: 0
  }

  const readNotebookFile = async (filePath: string): Promise<NotebookFile | null> => {
    try {
      const raw = await readFile(filePath, 'utf-8')
      return normalizeNotebookFile(JSON.parse(raw))
    } catch {
      return null
    }
  }

  const persistIndex = async (next: NotebookIndexStore): Promise<NotebookIndexStore> => {
    const persisted: NotebookIndexStore = {
      version: NOTEBOOK_INDEX_VERSION,
      updatedAt: Date.now(),
      entries: dedupeIndexEntries(next.entries)
    }
    await writeJsonAtomic(indexFilePath, persisted)
    indexCache = persisted
    return persisted
  }

  const loadIndexFromDisk = async (): Promise<NotebookIndexStore | null> => {
    try {
      const raw = await readFile(indexFilePath, 'utf-8')
      return normalizeIndexStore(JSON.parse(raw))
    } catch {
      return null
    }
  }

  const rebuildIndex = async (): Promise<NotebookIndexStore> => {
    if (rebuildPromise) return rebuildPromise
    rebuildPromise = (async () => {
      stats.rebuildCount += 1
      const files = await listNotebookFilesRecursive(rootDir, ignoreNames)
      const entries: NotebookIndexedEntry[] = []
      for (const path of files) {
        const data = await readNotebookFile(path)
        if (!data) continue
        entries.push(toIndexEntry(rootDir, path, data))
      }
      return persistIndex({
        version: NOTEBOOK_INDEX_VERSION,
        updatedAt: Date.now(),
        entries
      })
    })()

    try {
      return await rebuildPromise
    } finally {
      rebuildPromise = null
    }
  }

  const ensureLoaded = async (): Promise<NotebookIndexStore> => {
    if (indexCache) return indexCache
    if (loadPromise) return loadPromise

    loadPromise = (async () => {
      const fromDisk = await loadIndexFromDisk()
      if (fromDisk) {
        indexCache = fromDisk
        return fromDisk
      }
      return rebuildIndex()
    })()

    try {
      return await loadPromise
    } finally {
      loadPromise = null
    }
  }

  const list = async (): Promise<NotebookIndexEntry[]> => {
    const index = await ensureLoaded()
    return index.entries.map(entry => ({
      id: entry.id,
      title: entry.title,
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt
    }))
  }

  const findById = async (idRaw: string): Promise<NotebookFileWithPath | null> => {
    const id = String(idRaw || '').trim()
    if (!id) return null

    const attemptReadFromIndex = async (index: NotebookIndexStore) => {
      const candidates = index.entries
        .filter(entry => entry.id === id)
        .sort((a, b) => b.updatedAt - a.updatedAt)

      if (candidates.length === 0) {
        return { hit: null as NotebookFileWithPath | null, stalePaths: [] as string[] }
      }

      const stalePaths: string[] = []
      for (const candidate of candidates) {
        const targetPath = join(rootDir, candidate.path)
        const data = await readNotebookFile(targetPath)
        if (data && data.id === id) {
          return { hit: { path: targetPath, data }, stalePaths }
        }
        stalePaths.push(candidate.path)
      }

      return { hit: null as NotebookFileWithPath | null, stalePaths }
    }

    let index = await ensureLoaded()
    const first = await attemptReadFromIndex(index)

    if (first.hit) return first.hit

    if (first.stalePaths.length > 0) {
      stats.staleEntryPruneCount += first.stalePaths.length
      const staleSet = new Set(first.stalePaths)
      index.entries = index.entries.filter(entry => !staleSet.has(entry.path))
      index = await persistIndex(index)
    }

    index = await rebuildIndex()
    const second = await attemptReadFromIndex(index)

    if (second.hit) return second.hit

    if (second.stalePaths.length > 0) {
      stats.staleEntryPruneCount += second.stalePaths.length
      const staleSet = new Set(second.stalePaths)
      index.entries = index.entries.filter(entry => !staleSet.has(entry.path))
      await persistIndex(index)
    }

    return null
  }

  const upsert = async (filePath: string, data: NotebookFile): Promise<void> => {
    const index = await ensureLoaded()
    const relPath = normalizeIndexedPath(rootDir, filePath)
    const entry = toIndexEntry(rootDir, filePath, data)
    const nextEntries = index.entries.filter(item => item.id !== data.id && item.path !== relPath)
    nextEntries.push(entry)
    await persistIndex({ ...index, entries: nextEntries })
  }

  const removeById = async (idRaw: string): Promise<void> => {
    const id = String(idRaw || '').trim()
    if (!id) return
    const index = await ensureLoaded()
    const nextEntries = index.entries.filter(entry => entry.id !== id)
    if (nextEntries.length === index.entries.length) return
    await persistIndex({ ...index, entries: nextEntries })
  }

  return {
    ensureLoaded,
    rebuild: rebuildIndex,
    list,
    findById,
    upsert,
    removeById,
    getStats: (): NotebookIndexManagerStats => ({ ...stats })
  }
}

export type NotebookIndexManager = ReturnType<typeof createNotebookIndexManager>
