import { join } from 'path'

// Root directories for storage
export const NOTEBOOK_ROOT = '/Users/zakk/Documents/yunjian/pdfviewer/localfolder'
export const NOTEBOOK_FILES_DIR = NOTEBOOK_ROOT
export const LEGACY_NOTES_DIR = join(NOTEBOOK_ROOT, 'Notes')
export const BOOKMARKS_DIR = join(NOTEBOOK_ROOT, 'Bookmarks')
export const BOOKMARKS_FILE = join(NOTEBOOK_ROOT, '.bookmarks.json')
export const PDF_COMMENT_ROOT = join(NOTEBOOK_ROOT, '.pdfcomment')
export const PDF_ANNOTATION_ROOT = join(NOTEBOOK_ROOT, '.pdfannotation')
export const PDF_NOTE_LINKS_FILE = join(NOTEBOOK_ROOT, '.pdfnote-links.json')
export const NOTEBOOK_INDEX_FILE = join(NOTEBOOK_ROOT, '.notebook-index.json')
export const SKILLS_ROOT = '/Users/zakk/Documents/yunjian/pdfviewer/skills'
export const CODEX_SKILLS_ROOT = '/Users/zakk/.codex/skills'

// Files/folders to ignore in localfolder listing
export const LOCALFOLDER_IGNORE = new Set([
  'index.json',
  'docs',
  '.DS_Store',
  '.bookmarks.json',
  '.pdfnote-links.json',
  'Bookmarks',
  '.pdfcomment',
  '.pdfannotation'
])
