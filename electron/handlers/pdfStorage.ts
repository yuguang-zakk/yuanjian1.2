import { ipcMain } from 'electron'
import { readFile, mkdir } from 'fs/promises'
import { join, relative, parse } from 'path'
import {
  NOTEBOOK_ROOT,
  PDF_COMMENT_ROOT,
  PDF_ANNOTATION_ROOT,
  writeJsonAtomic,
  sanitizeTitle
} from '../lib'
import type { PdfCommentFile, PdfAnnotationFile } from '../types'
import { ensureNotebookRoot } from './filesystem'

async function ensurePdfCommentRoot(): Promise<string> {
  await mkdir(PDF_COMMENT_ROOT, { recursive: true })
  return PDF_COMMENT_ROOT
}

async function ensurePdfAnnotationRoot(): Promise<string> {
  await mkdir(PDF_ANNOTATION_ROOT, { recursive: true })
  return PDF_ANNOTATION_ROOT
}

function getPdfStoragePath(filePath: string, suffix: string, rootDir: string): string {
  let baseKey = ''

  const rel = relative(NOTEBOOK_ROOT, filePath)
  const normalizedRel = rel.replace(/\\/g, '/')
  if (normalizedRel && !normalizedRel.startsWith('..') && !normalizedRel.startsWith('/')) {
    baseKey = normalizedRel.replace(/\.pdf$/i, '').replace(/\//g, '__')
  } else {
    baseKey = parse(filePath).name
  }

  const safeKey = sanitizeTitle(baseKey)
  const fileName = `${safeKey || 'Untitled'}${suffix}`
  return join(rootDir, fileName)
}

function getPdfCommentPath(filePath: string): string {
  return getPdfStoragePath(filePath, '.comments.json', PDF_COMMENT_ROOT)
}

function getPdfAnnotationPath(filePath: string): string {
  return getPdfStoragePath(filePath, '.annotations.json', PDF_ANNOTATION_ROOT)
}

export function registerPdfStorageHandlers(): void {
  // PDF Comments
  ipcMain.handle('pdf-comments:read', async (_, filePath: string) => {
    await ensureNotebookRoot()
    await ensurePdfCommentRoot()
    const commentPath = getPdfCommentPath(filePath)
    try {
      const raw = await readFile(commentPath, 'utf-8')
      const parsed = JSON.parse(raw) as PdfCommentFile
      if (parsed && Array.isArray(parsed.comments)) {
        return parsed.comments
      }
    } catch {
      // Missing or invalid file just yields empty comments.
    }
    return []
  })

  ipcMain.handle(
    'pdf-comments:write',
    async (
      _,
      payload: {
        filePath: string
        comments: unknown[]
      }
    ) => {
      await ensureNotebookRoot()
      await ensurePdfCommentRoot()
      const commentPath = getPdfCommentPath(payload.filePath)
      const fileData: PdfCommentFile = {
        pdfPath: payload.filePath,
        updatedAt: Date.now(),
        comments: Array.isArray(payload.comments) ? payload.comments : []
      }
      await writeJsonAtomic(commentPath, fileData)
      return true
    }
  )

  // PDF Annotations
  ipcMain.handle('pdf-annotations:read', async (_, filePath: string) => {
    await ensureNotebookRoot()
    await ensurePdfAnnotationRoot()
    const annotationPath = getPdfAnnotationPath(filePath)
    try {
      const raw = await readFile(annotationPath, 'utf-8')
      const parsed = JSON.parse(raw) as PdfAnnotationFile
      if (parsed) {
        return {
          annotations: parsed.annotations || {},
          highlights: parsed.highlights || {}
        }
      }
    } catch {
      // Missing or invalid file just yields empty data.
    }
    return { annotations: {}, highlights: {} }
  })

  ipcMain.handle(
    'pdf-annotations:write',
    async (
      _,
      payload: {
        filePath: string
        annotations: Record<number, unknown[]>
        highlights: Record<number, unknown[]>
      }
    ) => {
      await ensureNotebookRoot()
      await ensurePdfAnnotationRoot()
      const annotationPath = getPdfAnnotationPath(payload.filePath)
      const fileData: PdfAnnotationFile = {
        pdfPath: payload.filePath,
        updatedAt: Date.now(),
        annotations: payload.annotations || {},
        highlights: payload.highlights || {}
      }
      await writeJsonAtomic(annotationPath, fileData)
      return true
    }
  )
}
