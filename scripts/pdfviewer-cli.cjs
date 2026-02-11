#!/usr/bin/env node

const { createDefaultContext, createDebugRegistry } = require('../debug/pipe.cjs')
const { mkdir, writeFile } = require('fs/promises')
const { dirname, join, resolve } = require('path')

const DEFAULT_DEBUG_PORT = 24888

function printHelp() {
  console.log(`pdfviewer CLI

Usage:
  pdfviewer <command> [--root <path>] [--pretty] [--args <json>]
  pdfviewer screenshot [--attach] [--port <n>] [--timeout <ms>] [--keep] [--wait <ms>] [--output <path>] [--x <n>] [--y <n>] [--width <n>] [--height <n>] [--pretty]

Commands:
  pipe list                List available debug commands
  pipe run <command>       Run a debug command by name
  stats                    Show storage counts
  paths                    Show storage paths
  info                     Show app/runtime info
  localfolder              List localfolder tree
  notebooks                List notebook files
  draws                    List Excalidraw files
  bookmarks                List bookmarked paths
  pdf-comments             List PDF comment files
  pdf-annotations          List PDF annotation files
  screenshot               Launch or attach, capture a PNG from the viewer window

Examples:
  pdfviewer pipe list
  pdfviewer stats --pretty
  pdfviewer pipe run notebook:list --root ./localfolder
  pdfviewer pipe run pdf:annotations:list --args '{"limit":10}'
  pdfviewer screenshot --timeout 60000 --wait 2000 --output artifacts/screenshots/view.png --pretty
  pdfviewer screenshot --attach --port 24888 --x 120 --y 140 --width 1280 --height 720
  pdfviewer screenshot --attach   # defaults to $PDFVIEWER_DEBUG_PORT or 24888
`)
}

function parseArgs(argv) {
  const args = argv.slice()
  const options = {
    root: null,
    pretty: false,
    args: null,
    attach: false,
    port: null,
    timeout: 30000,
    keep: false,
    wait: 1500,
    output: null,
    x: null,
    y: null,
    width: null,
    height: null
  }
  const positional = []

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === '--root' || arg === '-r') {
      options.root = args[i + 1]
      i += 1
      continue
    }
    if (arg === '--pretty') {
      options.pretty = true
      continue
    }
    if (arg === '--args') {
      options.args = args[i + 1]
      i += 1
      continue
    }
    if (arg === '--attach') {
      options.attach = true
      continue
    }
    if (arg === '--port') {
      options.port = Number(args[i + 1])
      i += 1
      continue
    }
    if (arg === '--timeout') {
      options.timeout = Number(args[i + 1])
      i += 1
      continue
    }
    if (arg === '--wait') {
      options.wait = Number(args[i + 1])
      i += 1
      continue
    }
    if (arg === '--output' || arg === '-o') {
      options.output = args[i + 1]
      i += 1
      continue
    }
    if (arg === '--x') {
      options.x = Number(args[i + 1])
      i += 1
      continue
    }
    if (arg === '--y') {
      options.y = Number(args[i + 1])
      i += 1
      continue
    }
    if (arg === '--width') {
      options.width = Number(args[i + 1])
      i += 1
      continue
    }
    if (arg === '--height') {
      options.height = Number(args[i + 1])
      i += 1
      continue
    }
    if (arg === '--keep') {
      options.keep = true
      continue
    }
    if (arg === '--help' || arg === '-h' || arg === 'help') {
      options.help = true
      continue
    }
    positional.push(arg)
  }

  return { options, positional }
}

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))

async function waitForServer(port, timeoutMs) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`)
      if (res.ok) return true
    } catch {
      // Ignore until timeout
    }
    await sleep(250)
  }
  return false
}

async function fetchReport(port) {
  const res = await fetch(`http://127.0.0.1:${port}/report`)
  if (!res.ok) {
    throw new Error(`Failed to fetch report (${res.status})`)
  }
  return res.json()
}

async function fetchScreenshot(port, options) {
  const params = new URLSearchParams()
  if (Number.isFinite(options.x)) params.set('x', String(options.x))
  if (Number.isFinite(options.y)) params.set('y', String(options.y))
  if (Number.isFinite(options.width)) params.set('width', String(options.width))
  if (Number.isFinite(options.height)) params.set('height', String(options.height))

  const query = params.size > 0 ? `?${params.toString()}` : ''
  const res = await fetch(`http://127.0.0.1:${port}/screenshot${query}`)
  if (!res.ok) {
    let detail = ''
    try {
      const payload = await res.json()
      if (payload && typeof payload.error === 'string') {
        detail = `: ${payload.error}`
      }
    } catch {
      // Ignore response parsing errors.
    }
    throw new Error(`Failed to capture screenshot (${res.status})${detail}`)
  }

  const payload = await res.json()
  if (!payload || typeof payload.pngBase64 !== 'string') {
    throw new Error('Invalid screenshot response')
  }

  const outputPath = resolve(
    process.cwd(),
    options.output || join('artifacts', 'screenshots', `capture-${Date.now()}.png`)
  )
  await mkdir(dirname(outputPath), { recursive: true })
  await writeFile(outputPath, Buffer.from(payload.pngBase64, 'base64'))
  return {
    outputPath,
    width: payload.width,
    height: payload.height,
    rect: payload.rect || null
  }
}

function createDebugEnv(port) {
  return {
    ...process.env,
    NODE_OPTIONS: `${process.env.NODE_OPTIONS || ''} --preserve-symlinks`.trim(),
    PDFVIEWER_DEBUG: '1',
    PDFVIEWER_DEBUG_PORT: String(port)
  }
}

async function runScreenshot(options) {
  const explicitPort = Number.isFinite(options.port) && options.port > 0
  const envPort = Number(process.env.PDFVIEWER_DEBUG_PORT)
  const attachDefaultPort =
    Number.isFinite(envPort) && envPort > 0 ? envPort : DEFAULT_DEBUG_PORT
  const port =
    explicitPort
      ? options.port
      : options.attach
        ? attachDefaultPort
        : Math.floor(20000 + Math.random() * 20000)

  let child = null
  let childOutput = ''
  const spawnedByCli = !options.attach

  if (spawnedByCli) {
    const { spawn } = require('child_process')
    const yarnCmd = process.platform === 'win32' ? 'yarn.cmd' : 'yarn'
    child = spawn(yarnCmd, ['dev'], {
      cwd: process.cwd(),
      env: createDebugEnv(port),
      stdio: ['ignore', 'pipe', 'pipe']
    })
    child.stdout.on('data', chunk => {
      childOutput += chunk.toString()
    })
    child.stderr.on('data', chunk => {
      childOutput += chunk.toString()
    })
  }

  const shutdown = async () => {
    if (options.keep) return
    if (!spawnedByCli) return
    try {
      await fetch(`http://127.0.0.1:${port}/quit`, { method: 'POST' })
    } catch {
      // Ignore shutdown errors.
    }
    if (child) {
      child.kill('SIGTERM')
    }
  }

  try {
    const ready = await waitForServer(port, options.timeout)
    if (!ready) {
      const extra = childOutput ? `\n---\n${childOutput}` : ''
      throw new Error(`Timed out waiting for debug server${extra}`)
    }

    let report = await fetchReport(port)
    const readyStart = Date.now()
    const readyWaitMs = Math.max(10000, Number(options.timeout) || 30000)
    while (!report?.readyAt && Date.now() - readyStart < readyWaitMs) {
      await sleep(500)
      report = await fetchReport(port)
    }

    const waitMs = Number.isFinite(options.wait) ? Math.max(0, options.wait) : 0
    if (waitMs > 0) {
      await sleep(waitMs)
    }

    const screenshot = await fetchScreenshot(port, options)
    return {
      summary: {
        ok: true
      },
      screenshot,
      report: {
        readyAt: report?.readyAt ?? null
      }
    }
  } finally {
    await shutdown()
  }
}

async function main() {
  const { options, positional } = parseArgs(process.argv.slice(2))
  if (options.help || positional.length === 0) {
    printHelp()
    process.exit(0)
  }

  if (positional[0] === 'screenshot') {
    try {
      const result = await runScreenshot(options)
      const output = options.pretty
        ? JSON.stringify(result, null, 2)
        : JSON.stringify(result)
      console.log(output)
      if (result?.summary && result.summary.ok === false) {
        process.exit(1)
      }
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error))
      process.exit(1)
    }
    return
  }

  let command = positional[0]
  if (command === 'pipe') {
    const sub = positional[1]
    if (sub === 'list') {
      command = 'pipe:list'
    } else if (sub === 'run') {
      command = positional[2]
      if (!command) {
        console.error('Missing command name for pipe run.')
        process.exit(1)
      }
    }
  }

  const aliases = {
    stats: 'stats',
    paths: 'paths',
    info: 'app:info',
    localfolder: 'localfolder:tree',
    notebooks: 'notebook:list',
    draws: 'draw:list',
    bookmarks: 'bookmarks:list',
    'pdf-comments': 'pdf:comments:list',
    'pdf-annotations': 'pdf:annotations:list'
  }

  if (aliases[command]) {
    command = aliases[command]
  }

  let args = {}
  if (options.args) {
    try {
      args = JSON.parse(options.args)
    } catch (error) {
      console.error('Invalid JSON passed to --args.')
      process.exit(1)
    }
  }

  const ctx = createDefaultContext({
    rootDir: options.root || null
  })
  const registry = createDebugRegistry(ctx)

  try {
    const result = await registry.run(command, args)
    const output = options.pretty ? JSON.stringify(result, null, 2) : JSON.stringify(result)
    console.log(output)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
}

main()
