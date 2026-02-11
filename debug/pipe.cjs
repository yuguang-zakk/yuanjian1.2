const fs = require('fs/promises')
const path = require('path')

const DEFAULT_IGNORE = new Set([
  'index.json',
  'docs',
  '.DS_Store',
  '.bookmarks.json',
  'Bookmarks',
  '.pdfcomment',
  '.pdfannotation'
])

function createDefaultContext(options = {}) {
  const rootDir = options.rootDir
    ? path.resolve(options.rootDir)
    : path.resolve(process.cwd(), 'localfolder')

  return {
    mode: options.mode || 'cli',
    rootDir,
    fs,
    path,
    appVersion: options.appVersion || null,
    env: options.env || process.env,
    now: options.now || (() => Date.now())
  }
}

function getPaths(ctx) {
  return {
    rootDir: ctx.rootDir,
    pdfCommentRoot: path.join(ctx.rootDir, '.pdfcomment'),
    pdfAnnotationRoot: path.join(ctx.rootDir, '.pdfannotation'),
    bookmarksFile: path.join(ctx.rootDir, '.bookmarks.json')
  }
}

async function readJsonSafe(filePath) {
  try {
    const raw = await fs.readFile(filePath, 'utf-8')
    return JSON.parse(raw)
  } catch {
    return null
  }
}

async function readLocalFolderTree(rootDir, dirPath) {
  let entries
  try {
    entries = await fs.readdir(dirPath, { withFileTypes: true })
  } catch {
    return []
  }

  const results = await Promise.all(
    entries.map(async (entry) => {
      if (entry.name.startsWith('.') || DEFAULT_IGNORE.has(entry.name)) return null
      const fullPath = path.join(dirPath, entry.name)
      const relPath = path.relative(rootDir, fullPath).replace(/\\/g, '/')

      if (entry.isDirectory()) {
        const children = await readLocalFolderTree(rootDir, fullPath)
        return { name: entry.name, path: relPath, type: 'folder', children }
      }

      return { name: entry.name, path: relPath, type: 'file' }
    })
  )

  return results
    .filter(Boolean)
    .sort((a, b) => {
      if (a.type !== b.type) return a.type === 'folder' ? -1 : 1
      return a.name.localeCompare(b.name)
    })
}

async function listNotebookFiles(rootDir) {
  async function walk(dirPath) {
    let entries
    try {
      entries = await fs.readdir(dirPath, { withFileTypes: true })
    } catch {
      return []
    }

    const results = []
    for (const entry of entries) {
      if (entry.name.startsWith('.') || DEFAULT_IGNORE.has(entry.name)) continue
      const fullPath = path.join(dirPath, entry.name)
      if (entry.isDirectory()) {
        results.push(...(await walk(fullPath)))
        continue
      }

      if (!entry.name.toLowerCase().endsWith('.json')) continue
      if (entry.name.toLowerCase() === 'index.json') continue

      const data = await readJsonSafe(fullPath)
      if (data && typeof data === 'object' && data.id) {
        results.push({ path: fullPath, data })
      }
    }
    return results
  }

  return walk(rootDir)
}

async function listDrawFiles(rootDir) {
  let entries
  try {
    entries = await fs.readdir(rootDir, { withFileTypes: true })
  } catch {
    return []
  }

  const results = []
  for (const entry of entries) {
    if (entry.name.startsWith('.') || DEFAULT_IGNORE.has(entry.name)) continue
    if (!entry.isFile()) continue
    if (!entry.name.toLowerCase().endsWith('.excalidraw')) continue

    const fullPath = path.join(rootDir, entry.name)
    const data = await readJsonSafe(fullPath)
    if (data && typeof data === 'object' && data.id) {
      results.push({ path: fullPath, data })
    }
  }
  return results
}

async function listPdfStorageFiles(rootDir, folderName, suffix) {
  const targetDir = path.join(rootDir, folderName)
  let entries
  try {
    entries = await fs.readdir(targetDir, { withFileTypes: true })
  } catch {
    return []
  }

  const results = []
  for (const entry of entries) {
    if (!entry.isFile()) continue
    if (!entry.name.toLowerCase().endsWith(suffix)) continue
    const fullPath = path.join(targetDir, entry.name)
    const data = await readJsonSafe(fullPath)
    if (data && typeof data === 'object') {
      results.push({ path: fullPath, data })
    }
  }
  return results
}

function createDebugRegistry(ctx) {
  const commands = new Map()

  function register(name, description, handler) {
    if (!name || typeof handler !== 'function') return
    commands.set(name, { name, description, handler })
  }

  register('pipe:list', 'List available debug commands.', async () => {
    return Array.from(commands.values()).map((command) => ({
      name: command.name,
      description: command.description || ''
    }))
  })

  register('app:info', 'Show app/runtime info.', async () => {
    return {
      mode: ctx.mode,
      rootDir: ctx.rootDir,
      appVersion: ctx.appVersion,
      node: process.version,
      platform: process.platform,
      arch: process.arch
    }
  })

  register('paths', 'Show storage paths.', async () => {
    return getPaths(ctx)
  })

  register('localfolder:tree', 'List the localfolder tree.', async () => {
    return readLocalFolderTree(ctx.rootDir, ctx.rootDir)
  })

  register('bookmarks:list', 'List bookmark entries.', async () => {
    const { bookmarksFile } = getPaths(ctx)
    const data = await readJsonSafe(bookmarksFile)
    if (!data || !Array.isArray(data.items)) return []
    return data.items
  })

  register('notebook:list', 'List notebook files.', async () => {
    const files = await listNotebookFiles(ctx.rootDir)
    return files
      .map((file) => ({
        id: file.data.id,
        title: file.data.title,
        createdAt: file.data.createdAt,
        updatedAt: file.data.updatedAt,
        path: file.path
      }))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
  })

  register('draw:list', 'List Excalidraw files.', async () => {
    const files = await listDrawFiles(ctx.rootDir)
    return files
      .map((file) => ({
        id: file.data.id,
        title: file.data.title,
        createdAt: file.data.createdAt,
        updatedAt: file.data.updatedAt,
        path: file.path
      }))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
  })

  register('pdf:comments:list', 'List PDF comment files.', async () => {
    const files = await listPdfStorageFiles(ctx.rootDir, '.pdfcomment', '.comments.json')
    return files.map((file) => ({
      path: file.path,
      pdfPath: file.data.pdfPath,
      updatedAt: file.data.updatedAt,
      count: Array.isArray(file.data.comments) ? file.data.comments.length : 0
    }))
  })

  register('pdf:annotations:list', 'List PDF annotation files.', async () => {
    const files = await listPdfStorageFiles(ctx.rootDir, '.pdfannotation', '.annotations.json')
    return files.map((file) => ({
      path: file.path,
      pdfPath: file.data.pdfPath,
      updatedAt: file.data.updatedAt,
      annotations: file.data.annotations || {},
      highlights: file.data.highlights || {}
    }))
  })

  register('stats', 'Show storage counts.', async () => {
    const [
      notebooks,
      draws,
      bookmarks,
      comments,
      annotations
    ] = await Promise.all([
      listNotebookFiles(ctx.rootDir),
      listDrawFiles(ctx.rootDir),
      (async () => {
        const { bookmarksFile } = getPaths(ctx)
        const data = await readJsonSafe(bookmarksFile)
        return Array.isArray(data?.items) ? data.items : []
      })(),
      listPdfStorageFiles(ctx.rootDir, '.pdfcomment', '.comments.json'),
      listPdfStorageFiles(ctx.rootDir, '.pdfannotation', '.annotations.json')
    ])

    return {
      notebooks: notebooks.length,
      draws: draws.length,
      bookmarks: bookmarks.length,
      pdfComments: comments.length,
      pdfAnnotations: annotations.length
    }
  })

  async function run(name, args) {
    const command = commands.get(name)
    if (!command) {
      const available = Array.from(commands.keys()).sort()
      throw new Error(`Unknown command: ${name}. Available: ${available.join(', ')}`)
    }
    return command.handler(args || {}, ctx)
  }

  return {
    register,
    run,
    list: () => Array.from(commands.values())
  }
}

module.exports = {
  createDefaultContext,
  createDebugRegistry
}
