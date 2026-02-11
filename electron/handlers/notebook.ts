import { ipcMain } from 'electron'
import { readdir, unlink, rename, rm, mkdir } from 'fs/promises'
import { join, extname, parse } from 'path'
import type { Dirent } from 'fs'
import {
  NOTEBOOK_ROOT,
  NOTEBOOK_FILES_DIR,
  LEGACY_NOTES_DIR,
  LOCALFOLDER_IGNORE,
  NOTEBOOK_INDEX_FILE,
  writeJsonAtomic,
  sanitizeTitle
} from '../lib'
import type { NotebookFile } from '../types'
import { ensureNotebookRoot, findAvailableFilename } from './filesystem'
import { createNotebookIndexManager } from '../lib/notebookIndex'

// Write locks to prevent concurrent writes to the same note.
const noteWriteLocks = new Map<string, Promise<void>>()

const notebookIndex = createNotebookIndexManager({
  rootDir: NOTEBOOK_ROOT,
  indexFilePath: NOTEBOOK_INDEX_FILE,
  ignoreNames: LOCALFOLDER_IGNORE
})

let legacyMigrationDone = false
let legacyMigrationPromise: Promise<void> | null = null

function isNoteFile(entry: Dirent): boolean {
  if (!entry.isFile()) return false
  const ext = extname(entry.name).toLowerCase()
  if (ext !== '.json') return false
  return entry.name.toLowerCase() !== 'index.json'
}

async function migrateLegacyNotes(): Promise<boolean> {
  let entries: Dirent[]
  try {
    entries = await readdir(LEGACY_NOTES_DIR, { withFileTypes: true })
  } catch {
    return false
  }

  const noteEntries = entries.filter(isNoteFile)
  let changed = false

  await Promise.all(
    noteEntries.map(async entry => {
      const legacyPath = join(LEGACY_NOTES_DIR, entry.name)
      const baseName = entry.name.replace(/\.json$/i, '') || 'Untitled'
      const targetName = await findAvailableFilename(NOTEBOOK_FILES_DIR, baseName, '.json')
      const targetPath = join(NOTEBOOK_FILES_DIR, targetName)
      if (legacyPath !== targetPath) {
        try {
          await rename(legacyPath, targetPath)
          changed = true
        } catch {
          // Ignore concurrent migrations or missing files.
        }
      }
    })
  )

  try {
    const remaining = await readdir(LEGACY_NOTES_DIR, { withFileTypes: true })
    if (remaining.length === 0) {
      await rm(LEGACY_NOTES_DIR, { recursive: true, force: true })
      changed = true
    }
  } catch {
    // Ignore cleanup errors.
  }

  return changed
}

async function ensureLegacyNotesMigrated(): Promise<void> {
  if (legacyMigrationDone) return
  if (legacyMigrationPromise) return legacyMigrationPromise

  legacyMigrationPromise = (async () => {
    const changed = await migrateLegacyNotes()
    if (changed) {
      await notebookIndex.rebuild()
    } else {
      await notebookIndex.ensureLoaded()
    }
    legacyMigrationDone = true
  })()

  try {
    await legacyMigrationPromise
  } finally {
    legacyMigrationPromise = null
  }
}

async function withNoteLock<T>(id: string, task: () => Promise<T>): Promise<T> {
  const previous = noteWriteLocks.get(id) ?? Promise.resolve()
  let release: (() => void) | undefined
  const current = new Promise<void>(resolve => {
    release = resolve
  })
  noteWriteLocks.set(id, previous.then(() => current))
  await previous
  try {
    return await task()
  } finally {
    release?.()
    if (noteWriteLocks.get(id) === current) {
      noteWriteLocks.delete(id)
    }
  }
}

function decodeYjsUpdate(value: string | null): Uint8Array | null {
  if (!value) return null
  try {
    const buffer = Buffer.from(value, 'base64')
    return new Uint8Array(buffer)
  } catch {
    return null
  }
}

function encodeYjsUpdate(value: Uint8Array | null): string | null {
  if (!value) return null
  return Buffer.from(value).toString('base64')
}

export function registerNotebookHandlers(): void {
  ipcMain.handle('notebook:ensureRoot', async () => {
    await mkdir(NOTEBOOK_ROOT, { recursive: true })
    await ensureLegacyNotesMigrated()
    return NOTEBOOK_ROOT
  })

  ipcMain.handle('notebook:getRoot', async () => {
    return NOTEBOOK_ROOT
  })

  ipcMain.handle('notebook:list', async () => {
    await ensureNotebookRoot()
    await ensureLegacyNotesMigrated()
    const entries = await notebookIndex.list()
    return [...entries].sort((a, b) => b.updatedAt - a.updatedAt)
  })

  ipcMain.handle('notebook:read', async (_, id: string) => {
    await ensureNotebookRoot()
    await ensureLegacyNotesMigrated()
    const file = await notebookIndex.findById(id)
    if (!file) {
      return { snapshot: null, yjsUpdate: null }
    }
    return {
      snapshot: file.data.snapshot ?? null,
      yjsUpdate: decodeYjsUpdate(file.data.yjsUpdate)
    }
  })

  ipcMain.handle(
    'notebook:write',
    async (
      _,
      payload: {
        id: string
        title: string
        snapshot: unknown
        yjsUpdate: Uint8Array | null
      }
    ) => {
      await ensureNotebookRoot()
      await ensureLegacyNotesMigrated()
      const { id, title, snapshot, yjsUpdate } = payload
      return withNoteLock(id, async () => {
        const now = Date.now()
        const existing = await notebookIndex.findById(id)
        const targetDir = existing ? parse(existing.path).dir : NOTEBOOK_FILES_DIR
        const rawTitle = typeof title === 'string' ? title.trim() : ''
        const shouldKeepPath = !!existing && rawTitle === ''

        let targetName = existing ? parse(existing.path).base : ''
        if (!shouldKeepPath) {
          const requestedBase =
            rawTitle || (existing ? parse(existing.path).name : 'Untitled')
          const requestedTitle = sanitizeTitle(requestedBase)
          targetName = await findAvailableFilename(
            targetDir,
            requestedTitle,
            '.json',
            existing?.path
          )
        }

        const targetPath = join(targetDir, targetName)
        const createdAt = existing?.data.createdAt ?? now

        const fileData: NotebookFile = {
          id,
          title: rawTitle,
          createdAt,
          updatedAt: now,
          snapshot,
          yjsUpdate: encodeYjsUpdate(yjsUpdate)
        }

        if (existing && existing.path !== targetPath) {
          await writeJsonAtomic(targetPath, fileData)
          await unlink(existing.path).catch(() => {})
        } else {
          await writeJsonAtomic(targetPath, fileData)
        }

        await notebookIndex.upsert(targetPath, fileData)
        return true
      })
    }
  )

  ipcMain.handle(
    'notebook:upsertMeta',
    async (
      _,
      payload: {
        id: string
        title: string
        createdAt?: number
        updatedAt?: number
      }
    ) => {
      await ensureNotebookRoot()
      await ensureLegacyNotesMigrated()
      return withNoteLock(payload.id, async () => {
        const now = Date.now()
        const existing = await notebookIndex.findById(payload.id)
        const targetDir = existing ? parse(existing.path).dir : NOTEBOOK_FILES_DIR
        const rawTitle = typeof payload.title === 'string' ? payload.title.trim() : ''
        const shouldKeepPath = !!existing && rawTitle === ''

        let targetName = existing ? parse(existing.path).base : ''
        if (!shouldKeepPath) {
          const requestedBase =
            rawTitle || (existing ? parse(existing.path).name : 'Untitled')
          const requestedTitle = sanitizeTitle(requestedBase)
          targetName = await findAvailableFilename(
            targetDir,
            requestedTitle,
            '.json',
            existing?.path
          )
        }
        const targetPath = join(targetDir, targetName)

        const fileData: NotebookFile = existing?.data ?? {
          id: payload.id,
          title: rawTitle,
          createdAt: payload.createdAt ?? now,
          updatedAt: payload.updatedAt ?? now,
          snapshot: null,
          yjsUpdate: null
        }

        fileData.title = rawTitle
        fileData.updatedAt = payload.updatedAt ?? now

        if (existing && existing.path !== targetPath) {
          await writeJsonAtomic(targetPath, fileData)
          await unlink(existing.path).catch(() => {})
        } else {
          await writeJsonAtomic(targetPath, fileData)
        }

        await notebookIndex.upsert(targetPath, fileData)
        const entries = await notebookIndex.list()
        return [...entries].sort((a, b) => b.updatedAt - a.updatedAt)
      })
    }
  )

  ipcMain.handle('notebook:delete', async (_, id: string) => {
    await ensureNotebookRoot()
    await ensureLegacyNotesMigrated()
    const existing = await notebookIndex.findById(id)
    if (existing) {
      await unlink(existing.path).catch(() => {})
    }
    await notebookIndex.removeById(id)
    return true
  })
}
