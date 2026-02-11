import { ipcMain } from 'electron'
import { readFile, readdir, unlink } from 'fs/promises'
import { join } from 'path'
import { randomUUID } from 'crypto'
import type { Dirent } from 'fs'
import { NOTEBOOK_ROOT, LOCALFOLDER_IGNORE, writeJsonAtomic, sanitizeTitle } from '../lib'
import type { DrawFile } from '../types'
import { ensureNotebookRoot, findAvailableFilename } from './filesystem'

function isDrawFile(entry: Dirent): boolean {
  if (!entry.isFile()) return false
  return entry.name.toLowerCase().endsWith('.excalidraw')
}

async function readDrawFile(filePath: string): Promise<DrawFile | null> {
  try {
    const raw = await readFile(filePath, 'utf-8')
    const parsed = JSON.parse(raw) as DrawFile
    if (!parsed || typeof parsed !== 'object') return null
    if (!parsed.id) return null
    return parsed
  } catch {
    return null
  }
}

async function listDrawFiles(): Promise<{ path: string; data: DrawFile }[]> {
  await ensureNotebookRoot()
  let entries: Dirent[]
  try {
    entries = await readdir(NOTEBOOK_ROOT, { withFileTypes: true })
  } catch {
    return []
  }

  const results: { path: string; data: DrawFile }[] = []
  for (const entry of entries) {
    if (entry.name.startsWith('.') || LOCALFOLDER_IGNORE.has(entry.name)) continue
    if (!isDrawFile(entry)) continue
    const fullPath = join(NOTEBOOK_ROOT, entry.name)
    const data = await readDrawFile(fullPath)
    if (data) results.push({ path: fullPath, data })
  }
  return results
}

async function findDrawFileById(
  id: string
): Promise<{ path: string; data: DrawFile } | null> {
  const files = await listDrawFiles()
  const matches = files.filter(file => file.data.id === id)
  if (matches.length === 0) return null
  if (matches.length === 1) return matches[0]
  return matches.sort((a, b) => (b.data.updatedAt ?? 0) - (a.data.updatedAt ?? 0))[0]
}

async function writeDrawFile(id: string, data: DrawFile): Promise<DrawFile> {
  await ensureNotebookRoot()
  const existing = await findDrawFileById(id)
  const requestedTitle = sanitizeTitle(data.title || 'Untitled')
  const targetName = await findAvailableFilename(
    NOTEBOOK_ROOT,
    requestedTitle,
    '.excalidraw',
    existing?.path
  )
  const safeTitle = targetName.replace(/\.excalidraw$/i, '')
  const targetPath = join(NOTEBOOK_ROOT, targetName)

  let createdAt = data.createdAt || Date.now()
  if (existing) {
    createdAt = existing.data.createdAt ?? createdAt
  }

  const fileData: DrawFile = {
    id,
    title: safeTitle,
    createdAt,
    updatedAt: Date.now(),
    excalidrawData: data.excalidrawData
  }

  if (existing && existing.path !== targetPath) {
    await writeJsonAtomic(targetPath, fileData)
    await unlink(existing.path).catch(() => {})
  } else {
    await writeJsonAtomic(targetPath, fileData)
  }
  return fileData
}

export function registerDrawingHandlers(): void {
  ipcMain.handle('draw:list', async () => {
    const files = await listDrawFiles()
    return files
      .map(file => ({
        id: file.data.id,
        title: file.data.title,
        createdAt: file.data.createdAt,
        updatedAt: file.data.updatedAt
      }))
      .sort((a, b) => b.updatedAt - a.updatedAt)
  })

  ipcMain.handle('draw:read', async (_, drawId: string) => {
    const file = await findDrawFileById(drawId)
    return file?.data ?? null
  })

  ipcMain.handle('draw:write', async (_, drawId: string, data: DrawFile) => {
    return writeDrawFile(drawId, data)
  })

  ipcMain.handle('draw:create', async (_, title: string) => {
    console.log('[MAIN] draw:create called with title:', title)
    const id = randomUUID()
    const now = Date.now()
    const drawFile: DrawFile = {
      id,
      title: sanitizeTitle(title || 'Untitled'),
      createdAt: now,
      updatedAt: now,
      excalidrawData: {
        elements: [],
        appState: {},
        files: {}
      }
    }
    console.log('[MAIN] draw:create: calling writeDrawFile...')
    const result = await writeDrawFile(id, drawFile)
    console.log('[MAIN] draw:create: returning:', result)
    return result
  })

  ipcMain.handle('draw:delete', async (_, drawId: string) => {
    const existing = await findDrawFileById(drawId)
    if (existing) {
      await unlink(existing.path).catch(() => {})
    }
    return true
  })
}
