import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rename, rm, writeFile, readFile } from 'fs/promises'
import { join } from 'path'
import { tmpdir } from 'os'
import { createNotebookIndexManager } from '../electron/lib/notebookIndex.ts'

type NotePayload = {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  snapshot: unknown | null
  yjsUpdate: string | null
}

async function writeJson(path: string, payload: unknown) {
  await writeFile(path, JSON.stringify(payload), 'utf-8')
}

async function writeNotebook(path: string, payload: Partial<NotePayload> & { id: string }) {
  const now = Date.now()
  const fullPayload: NotePayload = {
    id: payload.id,
    title: payload.title ?? '',
    createdAt: payload.createdAt ?? now,
    updatedAt: payload.updatedAt ?? now,
    snapshot: payload.snapshot ?? null,
    yjsUpdate: payload.yjsUpdate ?? null
  }
  await writeJson(path, fullPayload)
}

function createManager(rootDir: string) {
  return createNotebookIndexManager({
    rootDir,
    indexFilePath: join(rootDir, '.notebook-index.json'),
    ignoreNames: new Set(['.DS_Store'])
  })
}

test('rebuild indexes only notebook-shaped JSON payloads', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pdfviewer-notebook-index-'))
  t.after(async () => {
    await rm(root, { recursive: true, force: true })
  })

  await writeNotebook(join(root, 'note-a.json'), {
    id: 'note-a',
    title: 'A',
    createdAt: 1,
    updatedAt: 2,
    snapshot: { blocks: [] },
    yjsUpdate: null
  })

  await writeJson(join(root, 'deck.pptdeck.json'), {
    id: 'deck-1',
    title: 'Deck',
    createdAt: 10,
    updatedAt: 20,
    deckData: {}
  })

  await writeJson(join(root, 'misc.json'), {
    id: 'misc-1',
    title: 'Misc',
    createdAt: 10,
    updatedAt: 20,
    somethingElse: true
  })

  const manager = createManager(root)
  await manager.rebuild()

  const list = await manager.list()
  assert.equal(list.length, 1)
  assert.equal(list[0]?.id, 'note-a')

  const note = await manager.findById('note-a')
  assert.ok(note)
  assert.equal(note?.data.title, 'A')

  const nonNotebook = await manager.findById('deck-1')
  assert.equal(nonNotebook, null)
})

test('repeated lookups do not trigger repeated full rebuilds', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pdfviewer-notebook-index-'))
  t.after(async () => {
    await rm(root, { recursive: true, force: true })
  })

  const noteCount = 300
  const now = Date.now()

  for (let i = 0; i < noteCount; i += 1) {
    await writeNotebook(join(root, `note-${i}.json`), {
      id: `note-${i}`,
      title: `Note ${i}`,
      createdAt: now - i,
      updatedAt: now + i,
      snapshot: { blocks: [{ props: { text: { delta: [{ insert: `note-${i}` }] } } }] },
      yjsUpdate: null
    })
  }

  const manager = createManager(root)
  await manager.rebuild()

  const afterInitialBuild = manager.getStats()
  assert.equal(afterInitialBuild.rebuildCount, 1)

  for (let i = 0; i < 120; i += 1) {
    const id = `note-${(i * 13) % noteCount}`
    const result = await manager.findById(id)
    assert.ok(result)
    assert.equal(result?.data.id, id)
  }

  for (let i = 0; i < 50; i += 1) {
    const list = await manager.list()
    assert.equal(list.length, noteCount)
  }

  const afterRepeatedLookups = manager.getStats()
  assert.equal(afterRepeatedLookups.rebuildCount, 1)
  assert.equal(afterRepeatedLookups.staleEntryPruneCount, 0)
})

test('stale index entry is pruned and recovered via single rebuild', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pdfviewer-notebook-index-'))
  t.after(async () => {
    await rm(root, { recursive: true, force: true })
  })

  const firstPath = join(root, 'old-name.json')
  const secondPath = join(root, 'new-name.json')

  await writeNotebook(firstPath, {
    id: 'renamed-note',
    title: 'Old Name',
    createdAt: 100,
    updatedAt: 200,
    snapshot: { blocks: [] },
    yjsUpdate: null
  })

  const manager = createManager(root)
  await manager.rebuild()

  await rename(firstPath, secondPath)

  const resolved = await manager.findById('renamed-note')
  assert.ok(resolved)
  assert.equal(resolved?.path, secondPath)

  const stats = manager.getStats()
  assert.equal(stats.rebuildCount, 2)
  assert.ok(stats.staleEntryPruneCount >= 1)

  const indexRaw = await readFile(join(root, '.notebook-index.json'), 'utf-8')
  const index = JSON.parse(indexRaw) as { entries?: Array<{ id: string; path: string }> }
  const entry = index.entries?.find(item => item.id === 'renamed-note')
  assert.ok(entry)
  assert.equal(entry?.path, 'new-name.json')
})

test('upsert and remove keep index metadata in sync', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pdfviewer-notebook-index-'))
  t.after(async () => {
    await rm(root, { recursive: true, force: true })
  })

  const manager = createManager(root)
  await manager.ensureLoaded()

  const notePath = join(root, 'manual-note.json')
  await mkdir(join(root, 'nested'), { recursive: true })

  const first = {
    id: 'manual',
    title: 'Manual One',
    createdAt: 1,
    updatedAt: 2,
    snapshot: { blocks: [] },
    yjsUpdate: null
  }

  await writeNotebook(notePath, first)
  await manager.upsert(notePath, first)

  let list = await manager.list()
  assert.equal(list.length, 1)
  assert.equal(list[0]?.title, 'Manual One')

  const movedPath = join(root, 'nested', 'manual-note-renamed.json')
  await rename(notePath, movedPath)

  const second = {
    ...first,
    title: 'Manual Two',
    updatedAt: 3
  }
  await writeNotebook(movedPath, second)
  await manager.upsert(movedPath, second)

  list = await manager.list()
  assert.equal(list.length, 1)
  assert.equal(list[0]?.title, 'Manual Two')

  const found = await manager.findById('manual')
  assert.ok(found)
  assert.equal(found?.path, movedPath)

  await manager.removeById('manual')
  list = await manager.list()
  assert.equal(list.length, 0)
})
