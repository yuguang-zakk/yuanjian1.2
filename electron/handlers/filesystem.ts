import { ipcMain, dialog, shell, app, BrowserWindow, clipboard } from 'electron'
import { readFile, writeFile, mkdir, readdir, copyFile, unlink, rm, stat, rename } from 'fs/promises'
import { join, relative, parse } from 'path'
import type { Dirent } from 'fs'
import {
  NOTEBOOK_ROOT,
  LOCALFOLDER_IGNORE,
  BOOKMARKS_FILE,
  PDF_NOTE_LINKS_FILE,
  writeJsonAtomic,
  SKILLS_ROOT,
  CODEX_SKILLS_ROOT
} from '../lib'
import { sanitizeTitle } from '../lib/sanitize'
import type { LocalFolderEntry } from '../types'

async function ensureNotebookRoot(): Promise<string> {
  await mkdir(NOTEBOOK_ROOT, { recursive: true })
  return NOTEBOOK_ROOT
}

async function ensureSkillsRoot(): Promise<string> {
  await mkdir(SKILLS_ROOT, { recursive: true })
  return SKILLS_ROOT
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await stat(targetPath)
    return true
  } catch {
    return false
  }
}

async function copyDirectory(source: string, destination: string): Promise<void> {
  await mkdir(destination, { recursive: true })
  const entries = await readdir(source, { withFileTypes: true })
  await Promise.all(
    entries.map(async entry => {
      const srcPath = join(source, entry.name)
      const destPath = join(destination, entry.name)
      if (entry.isDirectory()) {
        await copyDirectory(srcPath, destPath)
      } else if (entry.isFile()) {
        await copyFile(srcPath, destPath)
      }
    })
  )
}

const CODEX_SKILL_ALIASES: Record<string, string> = {
  jupyter: 'jupyter-notebook',
  'skill-creator': '.system/skill-creator',
  'skill-installer': '.system/skill-installer'
}

async function resolveCodexSkillPath(skillId: string): Promise<string | null> {
  const alias = CODEX_SKILL_ALIASES[skillId] ?? skillId
  const candidate = join(CODEX_SKILLS_ROOT, alias)
  if (await pathExists(candidate)) return candidate
  const fallback = join(CODEX_SKILLS_ROOT, '.system', skillId)
  if (await pathExists(fallback)) return fallback
  return null
}

async function readBookmarksFile(): Promise<string[]> {
  await ensureNotebookRoot()
  try {
    const raw = await readFile(BOOKMARKS_FILE, 'utf-8')
    const parsed = JSON.parse(raw) as { items?: string[] }
    return Array.isArray(parsed.items) ? parsed.items : []
  } catch {
    return []
  }
}

async function writeBookmarksFile(items: string[]): Promise<void> {
  await ensureNotebookRoot()
  await writeJsonAtomic(BOOKMARKS_FILE, { items, updatedAt: Date.now() })
}

type PdfNoteLinkRecord = {
  noteId: string
  noteTitle: string
  linkedAt: number
  updatedAt: number
}

type PdfNoteLinksStore = {
  updatedAt: number
  links: Record<string, PdfNoteLinkRecord[]>
}

function normalizePdfNoteLinkKey(filePath: string): string {
  return filePath.replace(/\\/g, '/').trim()
}

async function readPdfNoteLinksStore(): Promise<PdfNoteLinksStore> {
  await ensureNotebookRoot()
  try {
    const raw = await readFile(PDF_NOTE_LINKS_FILE, 'utf-8')
    const parsed = JSON.parse(raw) as Partial<PdfNoteLinksStore>
    const links = parsed?.links && typeof parsed.links === 'object' ? parsed.links : {}
    return {
      updatedAt: typeof parsed?.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
      links: links as Record<string, PdfNoteLinkRecord[]>
    }
  } catch {
    return { updatedAt: Date.now(), links: {} }
  }
}

async function writePdfNoteLinksStore(store: PdfNoteLinksStore): Promise<void> {
  await ensureNotebookRoot()
  await writeJsonAtomic(PDF_NOTE_LINKS_FILE, store)
}

async function getPdfLinkedNotes(filePath: string): Promise<PdfNoteLinkRecord[]> {
  const key = normalizePdfNoteLinkKey(filePath)
  if (!key) return []
  const store = await readPdfNoteLinksStore()
  const links = store.links[key] ?? []
  return [...links].sort((a, b) => b.updatedAt - a.updatedAt)
}

async function upsertPdfLinkedNote(
  filePath: string,
  noteId: string,
  noteTitle: string
): Promise<PdfNoteLinkRecord[]> {
  const key = normalizePdfNoteLinkKey(filePath)
  const normalizedNoteId = String(noteId || '').trim()
  if (!key || !normalizedNoteId) return []

  const store = await readPdfNoteLinksStore()
  const now = Date.now()
  const current = store.links[key] ?? []
  const existing = current.find(entry => entry.noteId === normalizedNoteId)
  const nextEntry: PdfNoteLinkRecord = {
    noteId: normalizedNoteId,
    noteTitle: String(noteTitle || '').trim(),
    linkedAt: existing?.linkedAt ?? now,
    updatedAt: now
  }

  const nextLinks = [nextEntry, ...current.filter(entry => entry.noteId !== normalizedNoteId)].sort(
    (a, b) => b.updatedAt - a.updatedAt
  )
  store.links[key] = nextLinks
  store.updatedAt = now
  await writePdfNoteLinksStore(store)
  return nextLinks
}

function resolveLocalPath(relativePath: string): string {
  const targetPath = join(NOTEBOOK_ROOT, relativePath)
  const normalizedRoot = NOTEBOOK_ROOT.replace(/\\/g, '/').replace(/\/$/, '')
  const normalizedTarget = targetPath.replace(/\\/g, '/')
  if (!normalizedTarget.startsWith(normalizedRoot)) {
    throw new Error('Invalid path outside localfolder')
  }
  return targetPath
}

function getCreatedTimestampFromStats(fileStats: { birthtimeMs: number; ctimeMs: number }): number {
  return fileStats.birthtimeMs > 0 ? fileStats.birthtimeMs : fileStats.ctimeMs
}

async function readLocalFolderTree(dirPath: string): Promise<LocalFolderEntry[]> {
  let entries: Dirent[]
  try {
    entries = await readdir(dirPath, { withFileTypes: true })
  } catch {
    return []
  }

  const results = await Promise.all(
    entries.map(async entry => {
      if (entry.name.startsWith('.') || LOCALFOLDER_IGNORE.has(entry.name)) return null

      try {
        const fullPath = join(dirPath, entry.name)
        const relPath = relative(NOTEBOOK_ROOT, fullPath).replace(/\\/g, '/')
        const fileStats = await stat(fullPath)
        const createdAt = getCreatedTimestampFromStats(fileStats)
        const updatedAt = fileStats.mtimeMs

        if (entry.isDirectory()) {
          const children = await readLocalFolderTree(fullPath)
          return { name: entry.name, path: relPath, type: 'folder', createdAt, updatedAt, children }
        }

        const fileEntry: LocalFolderEntry = {
          name: entry.name,
          path: relPath,
          type: 'file',
          createdAt,
          updatedAt
        }
        const lowerName = entry.name.toLowerCase()
        if (lowerName.endsWith('.json') || lowerName.endsWith('.excalidraw')) {
          try {
            const raw = await readFile(fullPath, 'utf-8')
            const parsed = JSON.parse(raw) as {
              id?: string
              title?: string
              createdAt?: number
              updatedAt?: number
            }
            if (parsed?.id && typeof parsed.id === 'string') {
              fileEntry.id = parsed.id
            }
            if (parsed?.title && typeof parsed.title === 'string') {
              fileEntry.title = parsed.title
            }
            if (typeof parsed?.createdAt === 'number') {
              fileEntry.createdAt = parsed.createdAt
            }
            if (typeof parsed?.updatedAt === 'number') {
              fileEntry.updatedAt = parsed.updatedAt
            }
          } catch {
            // Ignore metadata parse failures.
          }
        }
        return fileEntry
      } catch {
        return null
      }
    })
  )

  return results
    .filter((entry): entry is LocalFolderEntry => Boolean(entry))
    .sort((a, b) => {
      if (a.type !== b.type) return a.type === 'folder' ? -1 : 1
      return a.name.localeCompare(b.name)
    })
}

async function findAvailableFilename(
  dir: string,
  baseName: string,
  extension: string,
  excludePath?: string
): Promise<string> {
  const entries = await readdir(dir, { withFileTypes: true })
  const existing = new Set(
    entries
      .filter(entry => entry.isFile())
      .map(entry => entry.name.toLowerCase())
  )

  const suffix = extension ? (extension.startsWith('.') ? extension : `.${extension}`) : ''
  const normalizedBase = `${baseName}${suffix}`.toLowerCase()
  const excludeName = excludePath ? parse(excludePath).base.toLowerCase() : null

  if (!existing.has(normalizedBase) || (excludeName && excludeName === normalizedBase)) {
    return `${baseName}${suffix}`
  }

  let counter = 1
  while (true) {
    const candidate = `${baseName} (${counter})${suffix}`
    if (!existing.has(candidate.toLowerCase())) {
      return candidate
    }
    counter += 1
  }
}

async function findAvailableEntryName(
  dir: string,
  baseName: string,
  extension: string,
  excludePath?: string
): Promise<string> {
  const entries = await readdir(dir, { withFileTypes: true })
  const existing = new Set(entries.map(entry => entry.name.toLowerCase()))

  const suffix = extension ? (extension.startsWith('.') ? extension : `.${extension}`) : ''
  const normalizedBase = `${baseName}${suffix}`.toLowerCase()
  const excludeName = excludePath ? parse(excludePath).base.toLowerCase() : null

  if (!existing.has(normalizedBase) || (excludeName && excludeName === normalizedBase)) {
    return `${baseName}${suffix}`
  }

  let counter = 1
  while (true) {
    const candidate = `${baseName} (${counter})${suffix}`
    if (!existing.has(candidate.toLowerCase())) {
      return candidate
    }
    counter += 1
  }
}

function normalizeRenameTarget(name: string, extension: string): string {
  const safeName = sanitizeTitle(name || 'Untitled')
  if (!extension) return safeName
  const lower = safeName.toLowerCase()
  const lowerExt = extension.toLowerCase()
  if (lower.endsWith(lowerExt)) {
    return safeName.slice(0, -extension.length)
  }
  return safeName
}

function stripExtension(name: string, extension: string): string {
  if (!extension) return name
  const lower = name.toLowerCase()
  const lowerExt = extension.toLowerCase()
  if (lower.endsWith(lowerExt)) {
    return name.slice(0, -extension.length)
  }
  return name
}

async function renameLocalEntry(relativePath: string, newName: string): Promise<string> {
  await ensureNotebookRoot()
  const sourcePath = resolveLocalPath(relativePath)
  const entryStat = await stat(sourcePath)
  const parsed = parse(sourcePath)
  const parentDir = parsed.dir
  const lowerName = parsed.base.toLowerCase()
  let extension = parsed.ext
  if (lowerName.endsWith('.bookmark.json')) {
    extension = '.bookmark.json'
  }
  if (entryStat.isDirectory()) {
    extension = ''
  }

  const base = normalizeRenameTarget(newName, extension)
  const targetName = entryStat.isDirectory()
    ? await findAvailableEntryName(parentDir, base, extension, sourcePath)
    : await findAvailableFilename(parentDir, base, extension, sourcePath)
  const targetPath = join(parentDir, targetName)

  if (entryStat.isDirectory()) {
    if (sourcePath !== targetPath) {
      await rm(targetPath, { recursive: true, force: true }).catch(() => {})
      await renameOrThrow(sourcePath, targetPath)
    }
    return targetPath
  }

  if (sourcePath !== targetPath) {
    await renameOrThrow(sourcePath, targetPath)
  }

  const normalizedLower = targetName.toLowerCase()
  if (
    (normalizedLower.endsWith('.json') || normalizedLower.endsWith('.excalidraw')) &&
    !normalizedLower.endsWith('.bookmark.json')
  ) {
    try {
      const raw = await readFile(targetPath, 'utf-8')
      const parsedJson = JSON.parse(raw) as Record<string, unknown>
      parsedJson.title = stripExtension(targetName, extension) || base
      parsedJson.updatedAt = Date.now()
      await writeJsonAtomic(targetPath, parsedJson)
    } catch {
      // Ignore file content update failures.
    }
  }

  if (normalizedLower.endsWith('.bookmark.json')) {
    try {
      const raw = await readFile(targetPath, 'utf-8')
      const parsedJson = JSON.parse(raw) as Record<string, unknown>
      parsedJson.title = targetName.replace(/\.bookmark\.json$/i, '') || base
      parsedJson.updatedAt = Date.now()
      await writeJsonAtomic(targetPath, parsedJson)
    } catch {
      // Ignore bookmark update failures.
    }
  }

  return targetPath
}

async function createLocalFolder(
  parentRelativePath: string | null,
  name: string
): Promise<string> {
  await ensureNotebookRoot()
  const targetDir = parentRelativePath ? resolveLocalPath(parentRelativePath) : NOTEBOOK_ROOT
  const dirStat = await stat(targetDir)
  if (!dirStat.isDirectory()) {
    throw new Error('Target folder is not a directory')
  }

  const baseName = sanitizeTitle(name || 'New Folder')
  const folderName = await findAvailableEntryName(targetDir, baseName, '')
  const folderPath = join(targetDir, folderName)
  await mkdir(folderPath, { recursive: true })
  return folderPath
}

async function moveLocalEntry(
  relativePath: string,
  destinationFolder: string | null
): Promise<string> {
  await ensureNotebookRoot()
  const sourcePath = resolveLocalPath(relativePath)
  const sourceStat = await stat(sourcePath)
  const targetDir = destinationFolder ? resolveLocalPath(destinationFolder) : NOTEBOOK_ROOT
  const targetStat = await stat(targetDir)
  if (!targetStat.isDirectory()) {
    throw new Error('Destination is not a directory')
  }
  if (sourceStat.isDirectory()) {
    const normalizedSource = sourcePath.replace(/\\/g, '/').replace(/\/$/, '')
    const normalizedTarget = targetDir.replace(/\\/g, '/')
    if (normalizedTarget === normalizedSource || normalizedTarget.startsWith(`${normalizedSource}/`)) {
      throw new Error('Cannot move a folder into itself')
    }
  }

  const parsed = parse(sourcePath)
  const lowerName = parsed.base.toLowerCase()
  let extension = parsed.ext
  let baseName = parsed.name
  if (lowerName.endsWith('.bookmark.json')) {
    extension = '.bookmark.json'
    baseName = parsed.base.slice(0, -'.bookmark.json'.length)
  }

  const targetName = sourceStat.isDirectory()
    ? await findAvailableEntryName(targetDir, parsed.base, '')
    : await findAvailableFilename(targetDir, baseName, extension)
  const targetPath = join(targetDir, targetName)
  await renameOrThrow(sourcePath, targetPath)
  return targetPath
}

async function renameOrThrow(sourcePath: string, targetPath: string): Promise<void> {
  if (sourcePath === targetPath) return
  await rm(targetPath, { recursive: true, force: true }).catch(() => {})
  await rename(sourcePath, targetPath)
}

async function deleteLocalEntry(relativePath: string): Promise<void> {
  await ensureNotebookRoot()
  const targetPath = resolveLocalPath(relativePath)
  let entryStat: Awaited<ReturnType<typeof stat>>
  try {
    entryStat = await stat(targetPath)
  } catch (error: any) {
    if (error?.code === 'ENOENT') return
    throw error
  }
  if (entryStat.isDirectory()) {
    await rm(targetPath, { recursive: true, force: true })
  } else {
    await unlink(targetPath)
  }
}

async function toggleBookmark(relativePath: string): Promise<string[]> {
  const items = await readBookmarksFile()
  const normalized = relativePath.replace(/\\/g, '/')
  const index = items.indexOf(normalized)
  if (index >= 0) {
    items.splice(index, 1)
  } else {
    items.push(normalized)
  }
  await writeBookmarksFile(items)
  return items
}

function getTimestampForFileName(): string {
  const now = new Date()
  const yyyy = now.getFullYear()
  const mm = `${now.getMonth() + 1}`.padStart(2, '0')
  const dd = `${now.getDate()}`.padStart(2, '0')
  const hh = `${now.getHours()}`.padStart(2, '0')
  const min = `${now.getMinutes()}`.padStart(2, '0')
  const ss = `${now.getSeconds()}`.padStart(2, '0')
  return `${yyyy}-${mm}-${dd}_${hh}-${min}-${ss}`
}

function getScreenshotBaseName(fileName?: string): string {
  const fallback = `Screenshot ${getTimestampForFileName()}`
  const safe = sanitizeTitle(fileName ?? fallback).replace(/\.png$/i, '').trim()
  return safe || fallback
}

function decodePngBase64(base64: string): Buffer {
  const cleaned = base64.replace(/^data:image\/png;base64,/, '').trim()
  if (!cleaned) {
    throw new Error('Missing screenshot PNG payload')
  }
  return Buffer.from(cleaned, 'base64')
}

type CapturePayload = {
  x: number
  y: number
  width: number
  height: number
  copyToClipboard?: boolean
}

function clampToContentBounds(
  payload: CapturePayload,
  contentBounds: { width: number; height: number }
): { x: number; y: number; width: number; height: number } {
  const maxWidth = Math.max(1, Math.floor(contentBounds.width))
  const maxHeight = Math.max(1, Math.floor(contentBounds.height))
  const x0 = Math.max(0, Math.min(Math.floor(payload.x), maxWidth - 1))
  const y0 = Math.max(0, Math.min(Math.floor(payload.y), maxHeight - 1))
  const x1Raw = Math.floor(payload.x + payload.width)
  const y1Raw = Math.floor(payload.y + payload.height)
  const x1 = Math.max(x0 + 1, Math.min(x1Raw, maxWidth))
  const y1 = Math.max(y0 + 1, Math.min(y1Raw, maxHeight))
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }
}

export function registerFilesystemHandlers(): void {
  ipcMain.handle('dialog:openFile', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [{ name: 'PDF Files', extensions: ['pdf'] }]
    })
    if (canceled || filePaths.length === 0) {
      return null
    }
    return filePaths[0]
  })

  ipcMain.handle('dialog:openDocx', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [{ name: 'Word Documents', extensions: ['docx'] }]
    })
    if (canceled || filePaths.length === 0) {
      return null
    }
    return filePaths[0]
  })

  ipcMain.handle('dialog:openImage', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'] }]
    })
    if (canceled || filePaths.length === 0) {
      return null
    }
    return filePaths[0]
  })

  ipcMain.handle('file:read', async (_, filePath: string) => {
    try {
      const buffer = await readFile(filePath)
      if (process.env.NODE_ENV === 'development') {
        console.log('[file:read] path:', filePath, 'bytes:', buffer.byteLength)
      }
      return buffer.toString('base64')
    } catch (error) {
      console.error('Failed to read file:', error)
      throw error
    }
  })

  ipcMain.handle('file:save', async (_, filePath: string, data: Uint8Array) => {
    try {
      await writeFile(filePath, data)
      return true
    } catch (error) {
      console.error('Failed to save file:', error)
      throw error
    }
  })

  ipcMain.handle('dialog:saveFile', async () => {
    const { canceled, filePath } = await dialog.showSaveDialog({
      filters: [{ name: 'PDF Files', extensions: ['pdf'] }]
    })
    if (canceled || !filePath) {
      return null
    }
    return filePath
  })

  ipcMain.handle('dialog:saveNote', async () => {
    const { canceled, filePath } = await dialog.showSaveDialog({
      filters: [{ name: 'Notebook JSON', extensions: ['json'] }]
    })
    if (canceled || !filePath) {
      return null
    }
    return filePath
  })

  ipcMain.handle('dialog:savePptx', async () => {
    const { canceled, filePath } = await dialog.showSaveDialog({
      filters: [{ name: 'PowerPoint Presentation', extensions: ['pptx'] }]
    })
    if (canceled || !filePath) {
      return null
    }
    return filePath
  })

  ipcMain.handle('screenshot:capture', async (event, payload: CapturePayload) => {
    const hostWindow = BrowserWindow.fromWebContents(event.sender)
    if (!hostWindow) {
      throw new Error('Unable to capture screenshot: no host window')
    }
    const targetRect = clampToContentBounds(payload, hostWindow.getContentBounds())
    const image = await hostWindow.webContents.capturePage(targetRect)
    if (payload.copyToClipboard !== false) {
      clipboard.writeImage(image)
    }
    const pngBuffer = image.toPNG()
    const size = image.getSize()
    return {
      pngBase64: pngBuffer.toString('base64'),
      width: size.width,
      height: size.height
    }
  })

  ipcMain.handle(
    'screenshot:saveDesktop',
    async (_, payload: { pngBase64: string; fileName?: string }) => {
      const desktopPath = app.getPath('desktop')
      const baseName = getScreenshotBaseName(payload.fileName)
      const targetName = await findAvailableFilename(desktopPath, baseName, '.png')
      const targetPath = join(desktopPath, targetName)
      await writeFile(targetPath, decodePngBase64(payload.pngBase64))
      return targetPath
    }
  )

  ipcMain.handle(
    'screenshot:saveNote',
    async (_, payload: { pngBase64: string; fileName?: string }) => {
      await ensureNotebookRoot()
      const screenshotsDir = join(NOTEBOOK_ROOT, 'Screenshots')
      await mkdir(screenshotsDir, { recursive: true })
      const baseName = getScreenshotBaseName(payload.fileName)
      const targetName = await findAvailableFilename(screenshotsDir, baseName, '.png')
      const targetPath = join(screenshotsDir, targetName)
      await writeFile(targetPath, decodePngBase64(payload.pngBase64))
      return targetPath
    }
  )

  ipcMain.handle('skills:ensureRoot', async () => {
    await ensureSkillsRoot()
    return SKILLS_ROOT
  })

  ipcMain.handle('skills:list', async () => {
    await ensureSkillsRoot()
    const entries = await readdir(SKILLS_ROOT, { withFileTypes: true })
    return entries
      .filter(entry => entry.isDirectory() && !entry.name.startsWith('.'))
      .map(entry => entry.name)
      .sort((a, b) => a.localeCompare(b))
  })

  ipcMain.handle('skills:install', async (_, skillId: string) => {
    await ensureSkillsRoot()
    const destination = join(SKILLS_ROOT, skillId)
    if (await pathExists(destination)) return true
    const source = await resolveCodexSkillPath(skillId)
    if (!source) {
      throw new Error(`Skill not found: ${skillId}`)
    }
    await copyDirectory(source, destination)
    return true
  })

  ipcMain.handle('skills:remove', async (_, skillId: string) => {
    await ensureSkillsRoot()
    const destination = join(SKILLS_ROOT, skillId)
    await rm(destination, { recursive: true, force: true })
    return true
  })

  ipcMain.handle('localfolder:list', async () => {
    await ensureNotebookRoot()
    return readLocalFolderTree(NOTEBOOK_ROOT)
  })

  ipcMain.handle('localfolder:copyFile', async (_, sourcePath: string) => {
    await ensureNotebookRoot()
    const rootPrefix = `${NOTEBOOK_ROOT}${process.platform === 'win32' ? '\\' : '/'}`
    if (sourcePath.startsWith(rootPrefix)) {
      return sourcePath
    }

    const parsed = parse(sourcePath)
    const safeBase = sanitizeTitle(parsed.name || 'Untitled')
    const extension = parsed.ext || ''
    const targetName = await findAvailableFilename(NOTEBOOK_ROOT, safeBase, extension)
    const targetPath = join(NOTEBOOK_ROOT, targetName)
    await copyFile(sourcePath, targetPath)
    return targetPath
  })

  ipcMain.handle('localfolder:resolvePath', async (_, relativePath: string) => {
    await ensureNotebookRoot()
    return resolveLocalPath(relativePath)
  })

  ipcMain.handle('localfolder:rename', async (_, payload: { path: string; name: string }) => {
    const targetPath = await renameLocalEntry(payload.path, payload.name)
    return targetPath
  })

  ipcMain.handle(
    'localfolder:createFolder',
    async (_, payload: { parentPath: string | null; name: string }) => {
      const targetPath = await createLocalFolder(payload.parentPath, payload.name)
      return targetPath
    }
  )

  ipcMain.handle(
    'localfolder:move',
    async (_, payload: { path: string; destination: string | null }) => {
      const targetPath = await moveLocalEntry(payload.path, payload.destination)
      return targetPath
    }
  )

  ipcMain.handle('localfolder:delete', async (_, relativePath: string) => {
    await deleteLocalEntry(relativePath)
    return true
  })

  ipcMain.handle('localfolder:bookmark', async (_, relativePath: string) => {
    const updated = await toggleBookmark(relativePath)
    return updated
  })

  ipcMain.handle('localfolder:bookmarks:list', async () => {
    const items = await readBookmarksFile()
    return items
  })

  ipcMain.handle('localfolder:open', async () => {
    await ensureNotebookRoot()
    const result = await shell.openPath(NOTEBOOK_ROOT)
    if (result) {
      console.error('Failed to open local folder:', result)
      return false
    }
    return true
  })

  ipcMain.handle('pdf-note-links:get', async (_, filePath: string) => {
    return getPdfLinkedNotes(filePath)
  })

  ipcMain.handle(
    'pdf-note-links:upsert',
    async (_, payload: { filePath: string; noteId: string; noteTitle: string }) => {
      return upsertPdfLinkedNote(payload.filePath, payload.noteId, payload.noteTitle)
    }
  )
}

// Export helpers for use by other handlers
export { ensureNotebookRoot, findAvailableFilename }
