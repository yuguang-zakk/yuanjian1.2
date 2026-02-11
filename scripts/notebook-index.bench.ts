import { mkdtemp, readdir, readFile, rm, writeFile } from 'fs/promises'
import type { Dirent } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { createNotebookIndexManager } from '../electron/lib/notebookIndex.ts'

type NotebookLike = {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  snapshot: unknown | null
  yjsUpdate: string | null
}

const NOTE_COUNT = 800
const LOOKUP_COUNT = 200

async function writeNotebook(path: string, data: NotebookLike) {
  await writeFile(path, JSON.stringify(data), 'utf-8')
}

async function listJsonFilesRecursive(dirPath: string): Promise<string[]> {
  let entries: Dirent[]
  try {
    entries = await readdir(dirPath, { withFileTypes: true })
  } catch {
    return []
  }

  const results: string[] = []
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    const fullPath = join(dirPath, entry.name)
    if (entry.isDirectory()) {
      results.push(...(await listJsonFilesRecursive(fullPath)))
      continue
    }
    if (!entry.isFile()) continue
    if (!entry.name.toLowerCase().endsWith('.json')) continue
    if (entry.name.toLowerCase() === 'index.json') continue
    results.push(fullPath)
  }
  return results
}

async function baselineFindById(rootDir: string, id: string): Promise<NotebookLike | null> {
  const files = await listJsonFilesRecursive(rootDir)
  let matched: NotebookLike | null = null
  for (const path of files) {
    try {
      const raw = await readFile(path, 'utf-8')
      const parsed = JSON.parse(raw) as Record<string, unknown>
      const parsedId = typeof parsed.id === 'string' ? parsed.id : ''
      if (!parsedId || parsedId !== id) continue
      const candidate = {
        id: parsedId,
        title: typeof parsed.title === 'string' ? parsed.title : '',
        createdAt: typeof parsed.createdAt === 'number' ? parsed.createdAt : 0,
        updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0,
        snapshot: parsed.snapshot ?? null,
        yjsUpdate: typeof parsed.yjsUpdate === 'string' || parsed.yjsUpdate === null
          ? parsed.yjsUpdate
          : null
      }
      if (!matched || candidate.updatedAt > matched.updatedAt) {
        matched = candidate
      }
    } catch {
      // Ignore unreadable files.
    }
  }
  return matched
}

function elapsedMs(startNs: bigint) {
  return Number(process.hrtime.bigint() - startNs) / 1_000_000
}

async function main() {
  const root = await mkdtemp(join(tmpdir(), 'pdfviewer-notebook-bench-'))

  try {
    const ids: string[] = []
    const now = Date.now()
    for (let i = 0; i < NOTE_COUNT; i += 1) {
      const id = `note-${i}`
      ids.push(id)
      await writeNotebook(join(root, `note-${i}.json`), {
        id,
        title: `Note ${i}`,
        createdAt: now - i,
        updatedAt: now + i,
        snapshot: { blocks: [{ props: { text: { delta: [{ insert: `note-${i}` }] } } }] },
        yjsUpdate: null
      })
    }

    const lookupIds = Array.from({ length: LOOKUP_COUNT }, (_, index) => ids[(index * 17) % ids.length])

    const baselineStart = process.hrtime.bigint()
    for (const id of lookupIds) {
      const result = await baselineFindById(root, id)
      if (!result) throw new Error(`baseline lookup failed for ${id}`)
    }
    const baselineMs = elapsedMs(baselineStart)

    const manager = createNotebookIndexManager({
      rootDir: root,
      indexFilePath: join(root, '.notebook-index.json'),
      ignoreNames: new Set(['.DS_Store'])
    })

    const optimizedStart = process.hrtime.bigint()
    await manager.rebuild()
    for (const id of lookupIds) {
      const result = await manager.findById(id)
      if (!result) throw new Error(`indexed lookup failed for ${id}`)
    }
    const optimizedMs = elapsedMs(optimizedStart)

    const speedup = baselineMs / Math.max(optimizedMs, 0.001)
    const stats = manager.getStats()

    console.log(
      JSON.stringify(
        {
          noteCount: NOTE_COUNT,
          lookupCount: LOOKUP_COUNT,
          baselineMs: Number(baselineMs.toFixed(2)),
          optimizedMs: Number(optimizedMs.toFixed(2)),
          speedup: Number(speedup.toFixed(2)),
          indexStats: stats
        },
        null,
        2
      )
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

void main().catch(error => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error))
  process.exit(1)
})
