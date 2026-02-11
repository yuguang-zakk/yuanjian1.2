import { ipcMain, app, BrowserWindow } from 'electron'
import http from 'http'
import https from 'https'
import { createHash, createHmac, randomBytes, randomUUID } from 'crypto'
import { stat, readFile, writeFile } from 'fs/promises'
import { basename, extname, resolve } from 'path'

import { NOTEBOOK_ROOT } from '../lib'

type OnlyOfficeUser = { id: string; name: string }

type OnlyOfficeSession = {
  id: string
  filePath: string
  fileName: string
  docServerUrl: string
  key: string
  jwtSecret?: string
  createdAt: number
}

type CreateSessionPayload = {
  filePath: string
  docServerUrl: string
  gatewayExternalBaseUrl?: string
  jwtSecret?: string
  viewOnly?: boolean
  user?: OnlyOfficeUser
}

type OnlyOfficeCallbackPayload = {
  key?: string
  status?: number
  url?: string
  users?: string[]
}

const DEFAULT_GATEWAY_PORT = 23500
const ONLYOFFICE_EDITOR_HTML_PATH_RE =
  /(?:^|\/)documenteditor\/(?:embed|main)\/index(?:_loader)?\.html$/i
const ONLYOFFICE_EMBED_PATCH_MARKER = 'pdfviewer-onlyoffice-clean-ui'

function shouldPatchOnlyOfficeEditorHtml(restPath: string): boolean {
  const normalized = restPath.split('?')[0] ?? ''
  return ONLYOFFICE_EDITOR_HTML_PATH_RE.test(normalized)
}

function injectOnlyOfficeEmbedPatch(html: string): string {
  if (html.includes(ONLYOFFICE_EMBED_PATCH_MARKER)) return html

  const styleTag = `<style id="${ONLYOFFICE_EMBED_PATCH_MARKER}"></style>`

  const scriptTag = `<script id="pdfviewer-onlyoffice-clean-script">
;(() => {
  const state = { page: null, totalPages: null, wordCount: null }
  let lastSent = ''
  let observerAttached = false

  const parseCount = (value) => {
    if (typeof value === 'number' && Number.isFinite(value)) return Math.floor(value)
    if (typeof value !== 'string') return null
    const normalized = value.replace(/\\u00a0/g, ' ')
    const match = normalized.match(/\\d[\\d,\\.\\s]*/)
    if (!match) return null
    const parsed = Number.parseInt(match[0].replace(/[\\s,.]/g, ''), 10)
    return Number.isFinite(parsed) ? parsed : null
  }

  const parseTotalPages = () => {
    const pagesEl = document.getElementById('pages')
    if (!pagesEl) return null
    const matches = String(pagesEl.textContent || '').match(/\\d+/g)
    if (!matches || matches.length === 0) return null
    const parsed = Number.parseInt(matches[matches.length - 1], 10)
    if (!Number.isFinite(parsed)) return null
    return Math.max(1, parsed)
  }

  const parseCurrentPage = () => {
    const pageInput = document.getElementById('page-number')
    if (!pageInput) return null
    const raw = typeof pageInput.value === 'string' ? pageInput.value : pageInput.textContent || ''
    const parsed = parseCount(raw)
    if (parsed === null) return null
    return Math.max(1, parsed)
  }

  const extractWordCountFromUnknown = (node, depth = 0) => {
    if (depth > 4 || node === null || node === undefined) return null
    const direct = parseCount(node)
    if (direct !== null) return Math.max(0, direct)
    if (typeof node !== 'object') return null
    if (Array.isArray(node)) {
      for (const item of node) {
        const parsed = extractWordCountFromUnknown(item, depth + 1)
        if (parsed !== null) return parsed
      }
      return null
    }

    for (const [rawKey, value] of Object.entries(node)) {
      const key = String(rawKey).replace(/[^a-z]/gi, '').toLowerCase()
      if (key.includes('word')) {
        const parsed = parseCount(value)
        if (parsed !== null) return Math.max(0, parsed)
      }
    }

    for (const value of Object.values(node)) {
      const parsed = extractWordCountFromUnknown(value, depth + 1)
      if (parsed !== null) return parsed
    }

    return null
  }

  const parseWordCountFromApi = () => {
    try {
      const editor = window.Asc && window.Asc.editor
      if (!editor || typeof editor !== 'object') return null

      const getters = [
        'asc_getWordCount',
        'asc_GetWordCount',
        'getWordCount',
        'GetWordCount',
        'asc_getStatistics',
        'asc_GetStatistics',
        'getStatistics',
        'GetStatistics',
        'asc_getDocInfo',
        'asc_GetDocInfo',
        'getDocInfo',
        'GetDocInfo'
      ]
      for (const getterName of getters) {
        const getter = editor[getterName]
        if (typeof getter !== 'function') continue
        const parsed = extractWordCountFromUnknown(getter.call(editor))
        if (parsed !== null) return Math.max(0, parsed)
      }

      const statsFromInternals = editor.WordControl &&
        editor.WordControl.m_oLogicDocument &&
        typeof editor.WordControl.m_oLogicDocument.GetStatistics === 'function'
        ? editor.WordControl.m_oLogicDocument.GetStatistics()
        : null
      const parsedFromInternals = extractWordCountFromUnknown(statsFromInternals)
      if (parsedFromInternals !== null) return parsedFromInternals
    } catch {
      // Ignore API probing errors and continue to DOM fallback.
    }
    return null
  }

  const parseWordCount = () => {
    const fromApi = parseWordCountFromApi()
    if (fromApi !== null) return fromApi

    const selectors = [
      '#id-status-label-wordcount',
      '#status-label-word-count',
      '#id-word-count',
      '#id-wordcount',
      '[title*="word" i]',
      '[aria-label*="word" i]',
      '[data-name="word-count"]',
      '[id*="wordcount"]',
      '[id*="word_count"]',
      '[class*="wordcount"]',
      '[class*="word-count"]'
    ]

    for (const selector of selectors) {
      const nodes = document.querySelectorAll(selector)
      for (const node of nodes) {
        const candidates = [
          typeof node.textContent === 'string' ? node.textContent : '',
          typeof node.getAttribute === 'function' ? node.getAttribute('title') || '' : '',
          typeof node.getAttribute === 'function' ? node.getAttribute('aria-label') || '' : ''
        ]
        if (node && 'value' in node && typeof node.value === 'string') {
          candidates.push(node.value)
        }

        for (const candidate of candidates) {
          const text = String(candidate || '').trim()
          if (!text) continue
          if (!/word/i.test(text) && /word/.test(selector) === false) continue
          const parsed = parseCount(text)
          if (parsed === null) continue
          return Math.max(0, parsed)
        }
      }
    }
    return null
  }

  const postStats = () => {
    const next = {
      page: parseCurrentPage(),
      totalPages: parseTotalPages(),
      wordCount: parseWordCount()
    }

    if (next.page !== null) state.page = next.page
    if (next.totalPages !== null) state.totalPages = next.totalPages
    if (next.wordCount !== null) state.wordCount = next.wordCount

    const snapshot = {
      page: state.page,
      totalPages: state.totalPages,
      wordCount: state.wordCount
    }
    const key = JSON.stringify(snapshot)
    if (key === lastSent) return
    lastSent = key
    window.parent.postMessage(snapshot, '*')
  }

  const removeBodyWheelHandler = () => {
    if (document.body && typeof document.body.onmousewheel === 'function') {
      document.body.onmousewheel = null
    }
  }

  const goToPage = (targetPage) => {
    const pageInput = document.getElementById('page-number')
    if (!pageInput) return false

    const requested = Number(targetPage)
    if (!Number.isFinite(requested)) return false

    const totalPages = parseTotalPages()
    const clamped = totalPages === null
      ? Math.max(1, Math.floor(requested))
      : Math.min(Math.max(1, Math.floor(requested)), totalPages)

    pageInput.value = String(clamped)
    pageInput.dispatchEvent(new Event('input', { bubbles: true }))
    pageInput.dispatchEvent(new Event('change', { bubbles: true }))
    pageInput.dispatchEvent(
      new KeyboardEvent('keyup', {
        key: 'Enter',
        code: 'Enter',
        keyCode: 13,
        which: 13,
        bubbles: true,
        cancelable: true
      })
    )
    pageInput.blur()
    window.setTimeout(postStats, 40)
    return true
  }

  const stepPage = (delta) => {
    const current = parseCurrentPage() || 1
    return goToPage(current + delta)
  }

  window.addEventListener('message', event => {
    const data = event && event.data
    if (!data || typeof data !== 'object') return

    if (data.type === 'ONLYOFFICE_GOTO_PAGE') {
      const page = data.payload && typeof data.payload === 'object' ? data.payload.page : null
      if (page !== null && page !== undefined) {
        goToPage(page)
      }
      return
    }

    if (data.type === 'ONLYOFFICE_STEP_PAGE') {
      const delta = data.payload && typeof data.payload === 'object' ? Number(data.payload.delta) : NaN
      if (Number.isFinite(delta) && delta !== 0) {
        stepPage(delta > 0 ? 1 : -1)
      }
    }
  })

  const bindEditorCallbacks = () => {
    try {
      const editor = window.Asc && window.Asc.editor
      if (!editor || typeof editor.asc_registerCallback !== 'function') return false

      editor.asc_registerCallback('asc_onCurrentPage', pageIndex => {
        const index = parseCount(pageIndex)
        if (index === null) return
        state.page = Math.max(1, index + 1)
        postStats()
      })
      editor.asc_registerCallback('asc_onCountPages', total => {
        const parsed = parseCount(total)
        if (parsed === null) return
        state.totalPages = Math.max(1, parsed)
        postStats()
      })
      const updateWordCount = payload => {
        const parsed = parseCount(payload)
        if (parsed === null) return
        state.wordCount = Math.max(0, parsed)
        postStats()
      }
      editor.asc_registerCallback('asc_onWordCount', updateWordCount)
      editor.asc_registerCallback('asc_onCountWords', updateWordCount)
      return true
    } catch {
      return false
    }
  }

  const bootstrap = () => {
    removeBodyWheelHandler()
    postStats()

    if (!observerAttached && document.body) {
      observerAttached = true
      const observer = new MutationObserver(() => postStats())
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true
      })
    }

    let attempts = 0
    const binder = window.setInterval(() => {
      attempts += 1
      if (bindEditorCallbacks() || attempts > 30) {
        window.clearInterval(binder)
      }
    }, 250)

    window.setInterval(() => {
      removeBodyWheelHandler()
      postStats()
    }, 600)
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap, { once: true })
  } else {
    bootstrap()
  }
})()
</script>`

  let patched = html
  if (patched.includes('</head>')) {
    patched = patched.replace('</head>', `${styleTag}\n</head>`)
  } else {
    patched = `${styleTag}\n${patched}`
  }

  if (patched.includes('</body>')) {
    patched = patched.replace('</body>', `${scriptTag}\n</body>`)
  } else {
    patched = `${patched}\n${scriptTag}`
  }

  return patched
}

function normalizeBaseUrl(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, '')
  if (!trimmed) throw new Error('Empty URL')
  const parsed = new URL(trimmed)
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported protocol: ${parsed.protocol}`)
  }
  return parsed.toString().replace(/\/$/, '')
}

function normalizeDocServerUrl(url: string): string {
  const normalized = normalizeBaseUrl(url)
  const parsed = new URL(normalized)
  const path = parsed.pathname.replace(/\/+$/, '')
  if (path === '/welcome') {
    parsed.pathname = '/'
  }
  parsed.search = ''
  parsed.hash = ''
  return parsed.toString().replace(/\/$/, '')
}

function buildDocKey(filePath: string, stats: { size: number; mtimeMs: number }): string {
  const hash = createHash('sha256')
    .update(`${filePath}:${stats.size}:${stats.mtimeMs}`)
    .digest('hex')
  // ONLYOFFICE key length limit is 128 chars.
  return hash.slice(0, 64)
}

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
}

function signJwt(payload: unknown, secret: string): string {
  const header = { alg: 'HS256', typ: 'JWT' }
  const encodedHeader = base64UrlEncode(JSON.stringify(header))
  const encodedPayload = base64UrlEncode(JSON.stringify(payload))
  const data = `${encodedHeader}.${encodedPayload}`
  const signature = createHmac('sha256', secret).update(data).digest('base64')
  const encodedSignature = signature.replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_')
  return `${data}.${encodedSignature}`
}

function isPathWithinRoot(filePath: string, root: string): boolean {
  const normalizedRoot = resolve(root)
  const normalizedPath = resolve(filePath)
  if (process.platform === 'win32') {
    return normalizedPath.toLowerCase().startsWith(normalizedRoot.toLowerCase())
  }
  return normalizedPath.startsWith(normalizedRoot)
}

function isExternalFilesAllowed(): boolean {
  return process.env.PDFVIEWER_ONLYOFFICE_ALLOW_EXTERNAL_FILES === '1'
}

function guessMimeType(fileName: string): string {
  const lower = fileName.toLowerCase()
  if (lower.endsWith('.docx')) {
    return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  }
  if (lower.endsWith('.xlsx')) {
    return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  }
  return 'application/octet-stream'
}

function guessFileType(fileName: string): string {
  const ext = extname(fileName).toLowerCase().replace('.', '')
  return ext || 'docx'
}

async function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  const raw = Buffer.concat(chunks).toString('utf-8')
  if (!raw) return null
  return JSON.parse(raw)
}

async function readRequestBody(req: http.IncomingMessage): Promise<Buffer | null> {
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  if (chunks.length === 0) return null
  return Buffer.concat(chunks)
}

async function fetchBuffer(url: string): Promise<Buffer> {
  // Prefer native fetch (Node 18+).
  if (typeof fetch === 'function') {
    const response = await fetch(url)
    if (!response.ok) {
      throw new Error(`Download failed: ${response.status} ${response.statusText}`)
    }
    const arrayBuffer = await response.arrayBuffer()
    return Buffer.from(arrayBuffer)
  }

  // Fallback for older runtimes.
  const { request } = await import(url.startsWith('https:') ? 'https' : 'http')
  return await new Promise<Buffer>((resolvePromise, reject) => {
    const req = request(url, (res: http.IncomingMessage) => {
      if (!res || !res.statusCode || res.statusCode >= 400) {
        reject(new Error(`Download failed: ${res?.statusCode ?? 'unknown'}`))
        return
      }
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer | string) =>
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      )
      res.on('end', () => resolvePromise(Buffer.concat(chunks)))
    })
    req.on('error', reject)
    req.end()
  })
}

async function fetchWithTimeout(
  url: string,
  options: RequestInit & { timeoutMs?: number } = {}
): Promise<Response> {
  const timeoutMs = options.timeoutMs ?? 4000
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetch(url, { ...options, signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}

function safeUrlForLog(input: string): string {
  try {
    const parsed = new URL(input)
    parsed.username = ''
    parsed.password = ''
    return parsed.toString()
  } catch {
    return input
  }
}

async function assertDocServerReachable(docServerUrl: string): Promise<void> {
  const base = docServerUrl.endsWith('/') ? docServerUrl : `${docServerUrl}/`
  const targets = [
    new URL('healthcheck', base).toString(),
    new URL('web-apps/apps/api/documents/api.js', base).toString()
  ]

  let lastError: Error | null = null
  for (const url of targets) {
    try {
      const response = await fetchWithTimeout(url, { method: 'GET', timeoutMs: 3500 })
      if (!response.ok) {
        throw new Error(`${response.status} ${response.statusText}`)
      }
      return
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error))
    }
  }

  const hint =
    "Cannot reach ONLYOFFICE Document Server. Verify it's running and that the URL/port is correct (e.g. http://localhost for -p 80:80, or http://localhost:8080 for -p 8080:80)."
  const detail = lastError?.message ? ` (${lastError.message})` : ''
  throw new Error(`${hint}${detail}`)
}

let gatewayServer: http.Server | null = null
let gatewayPort: number | null = null
let gatewayHost: string | null = null
const gatewayToken = randomBytes(24).toString('hex')
const sessions = new Map<string, OnlyOfficeSession>()
const hopByHopHeaders = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade'
])

function getGatewayBindHost(): string {
  return process.env.PDFVIEWER_ONLYOFFICE_GATEWAY_HOST?.trim() || '0.0.0.0'
}

async function ensureGatewayServer(): Promise<{ port: number; token: string; host: string }> {
  if (gatewayServer && gatewayPort && gatewayHost) {
    return { port: gatewayPort, token: gatewayToken, host: gatewayHost }
  }

  const desiredPort = process.env.PDFVIEWER_ONLYOFFICE_GATEWAY_PORT
    ? Number(process.env.PDFVIEWER_ONLYOFFICE_GATEWAY_PORT)
    : DEFAULT_GATEWAY_PORT

  const host = getGatewayBindHost()
  gatewayHost = host

  gatewayServer = http.createServer(async (req, res) => {
    try {
      const requestUrl = new URL(req.url ?? '/', `http://127.0.0.1:${gatewayPort ?? 0}`)
      const token = requestUrl.searchParams.get('token')
      const pathname = requestUrl.pathname

      if (pathname === '/onlyoffice/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: true }))
        return
      }

      const proxyMatch = /^\/onlyoffice\/proxy\/([^/]+)\/(.*)$/.exec(pathname)
      if (proxyMatch) {
        const id = proxyMatch[1]
        const rest = proxyMatch[2] ?? ''
        const session = sessions.get(id)
        if (!session) {
          res.writeHead(404, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: 'not_found' }))
          return
        }
        if (req.method === 'OPTIONS') {
          res.writeHead(200, {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
            'Access-Control-Allow-Headers': '*',
            'Access-Control-Max-Age': '86400'
          })
          res.end()
          return
        }

        const base = session.docServerUrl.endsWith('/') ? session.docServerUrl : `${session.docServerUrl}/`
        const targetUrl = new URL(rest, base)
        if (requestUrl.search) {
          targetUrl.search = requestUrl.search
        }

        const method = req.method ?? 'GET'
        const body = method === 'GET' || method === 'HEAD' ? null : await readRequestBody(req)
        let response: Response
        try {
          response = await fetch(targetUrl.toString(), {
            method,
            headers: {
              ...Object.fromEntries(
                Object.entries(req.headers).filter(([key]) => key.toLowerCase() !== 'host')
              )
            },
            body: body ?? undefined
          })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          console.error('[onlyoffice] proxy fetch failed', {
            targetUrl: safeUrlForLog(targetUrl.toString()),
            message
          })
          res.writeHead(502, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
            'Access-Control-Allow-Headers': '*',
            'Cross-Origin-Resource-Policy': 'cross-origin'
          })
          res.end(
            JSON.stringify({
              error: 'proxy_failed',
              message,
              targetUrl: safeUrlForLog(targetUrl.toString())
            })
          )
          return
        }
        let buffer = Buffer.from(await response.arrayBuffer())
        const contentType = response.headers.get('content-type')?.toLowerCase() ?? ''
        if (contentType.includes('text/html') && shouldPatchOnlyOfficeEditorHtml(rest)) {
          buffer = Buffer.from(injectOnlyOfficeEmbedPatch(buffer.toString('utf-8')), 'utf-8')
        }
        const headers: Record<string, string> = {}
        for (const [key, value] of response.headers.entries()) {
          const lower = key.toLowerCase()
          if (
            lower === 'set-cookie' ||
            hopByHopHeaders.has(lower) ||
            lower === 'content-encoding' ||
            lower === 'content-security-policy' ||
            lower === 'content-security-policy-report-only' ||
            lower === 'x-frame-options' ||
            lower === 'cross-origin-embedder-policy' ||
            lower === 'cross-origin-opener-policy' ||
            lower === 'cross-origin-resource-policy'
          ) {
            continue
          }
          if (lower === 'content-length') {
            continue
          }
          headers[key] = value
        }
        const setCookie =
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (response.headers as any).getSetCookie?.() ??
          (response.headers.get('set-cookie') ? [response.headers.get('set-cookie') as string] : [])
        if (setCookie.length) {
          res.setHeader('Set-Cookie', setCookie)
        }
        headers['Access-Control-Allow-Origin'] = '*'
        headers['Access-Control-Allow-Methods'] = 'GET, HEAD, POST, OPTIONS'
        headers['Access-Control-Allow-Headers'] = '*'
        headers['Cross-Origin-Resource-Policy'] = 'cross-origin'
        headers['Content-Length'] = String(buffer.length)
        res.writeHead(response.status, headers)
        res.end(buffer)
        return
      }

      if (token !== gatewayToken) {
        res.writeHead(403, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'forbidden' }))
        return
      }

      const fileMatch = /^\/onlyoffice\/files\/([^/]+)$/.exec(pathname)
      if ((req.method === 'GET' || req.method === 'HEAD') && fileMatch) {
        const id = fileMatch[1]
        const session = sessions.get(id)
        if (!session) {
          res.writeHead(404, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: 'not_found' }))
          return
        }
        const baseHeaders = {
          'Content-Type': guessMimeType(session.fileName),
          'Content-Disposition': `attachment; filename="${encodeURIComponent(session.fileName)}"`,
          'Cache-Control': 'no-store'
        }
        if (req.method === 'HEAD') {
          const stats = await stat(session.filePath)
          res.writeHead(200, {
            ...baseHeaders,
            'Content-Length': String(stats.size)
          })
          res.end()
          return
        }
        const bytes = await readFile(session.filePath)
        res.writeHead(200, {
          ...baseHeaders,
          'Content-Length': String(bytes.length)
        })
        res.end(bytes)
        return
      }

      const callbackMatch = /^\/onlyoffice\/callback\/([^/]+)$/.exec(pathname)
      if (req.method === 'POST' && callbackMatch) {
        const id = callbackMatch[1]
        const session = sessions.get(id)
        if (!session) {
          res.writeHead(404, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: 1 }))
          return
        }

        const parsed = (await readJsonBody(req)) as OnlyOfficeCallbackPayload | null
        const status = typeof parsed?.status === 'number' ? parsed.status : null
        const downloadUrl = typeof parsed?.url === 'string' ? parsed.url : null

        // Status codes: 2 = "MustSave", 6 = "MustForceSave".
        if ((status === 2 || status === 6) && downloadUrl) {
          const buffer = await fetchBuffer(downloadUrl)
          await writeFile(session.filePath, buffer)
          if (process.env.NODE_ENV === 'development') {
            console.log('[onlyoffice] saved', session.filePath)
          }
          BrowserWindow.getAllWindows().forEach(win => {
            win.webContents.send('onlyoffice:saved', {
              sessionId: session.id,
              filePath: session.filePath
            })
          })
        }

        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 0 }))
        return
      }

      res.writeHead(404, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'not_found' }))
    } catch (error) {
      console.error('[onlyoffice] gateway error', error)
      res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'internal' }))
    }
  })

  gatewayServer.on('upgrade', (req, socket, head) => {
    try {
      const url = req.url ?? '/'
      const proxyMatch = /^\/onlyoffice\/proxy\/([^/]+)\/(.*)$/.exec(url)
      if (!proxyMatch) {
        socket.destroy()
        return
      }

      const id = proxyMatch[1]
      const rest = proxyMatch[2] ?? ''
      const session = sessions.get(id)
      if (!session) {
        socket.destroy()
        return
      }

      const target = new URL(session.docServerUrl)
      const isHttps = target.protocol === 'https:'
      const targetPath = `/${rest}`

      const proxyReq = (isHttps ? https : http).request(
        {
          protocol: target.protocol,
          hostname: target.hostname,
          port: target.port ? Number(target.port) : isHttps ? 443 : 80,
          method: req.method,
          path: targetPath,
          headers: {
            ...req.headers,
            host: target.host
          }
        }
      )

      proxyReq.on('upgrade', (proxyRes, proxySocket, proxyHead) => {
        socket.write(
          `HTTP/1.1 ${proxyRes.statusCode ?? 101} ${proxyRes.statusMessage ?? 'Switching Protocols'}\r\n`
        )
        for (const [key, value] of Object.entries(proxyRes.headers)) {
          if (!value) continue
          if (Array.isArray(value)) {
            value.forEach(headerValue => socket.write(`${key}: ${headerValue}\r\n`))
          } else {
            socket.write(`${key}: ${value}\r\n`)
          }
        }
        socket.write('\r\n')

        if (head.length) {
          proxySocket.write(head)
        }
        if (proxyHead.length) {
          socket.write(proxyHead)
        }

        proxySocket.pipe(socket)
        socket.pipe(proxySocket)
      })

      proxyReq.on('error', () => {
        socket.destroy()
      })

      proxyReq.end()
    } catch (error) {
      console.error('[onlyoffice] gateway upgrade error', error)
      socket.destroy()
    }
  })

  const listenWithFallback = async (port: number): Promise<number> => {
    return await new Promise<number>((resolvePromise, reject) => {
      const onError = (err: NodeJS.ErrnoException) => {
        gatewayServer?.off('listening', onListening)
        reject(err)
      }
      const onListening = () => {
        gatewayServer?.off('error', onError)
        const address = gatewayServer?.address()
        if (address && typeof address === 'object') {
          resolvePromise(address.port)
        } else {
          resolvePromise(port)
        }
      }
      gatewayServer?.once('error', onError)
      gatewayServer?.once('listening', onListening)
      gatewayServer?.listen(port, host)
    })
  }

  try {
    gatewayPort = await listenWithFallback(desiredPort)
  } catch (error) {
    const err = error as NodeJS.ErrnoException
    if (err.code !== 'EADDRINUSE') throw error
    console.warn(`[onlyoffice] gateway port ${desiredPort} busy; using random port`)
    gatewayPort = await listenWithFallback(0)
  }

  app.on('before-quit', () => {
    gatewayServer?.close()
  })

  return { port: gatewayPort, token: gatewayToken, host }
}

function buildGatewayExternalBaseUrl(payloadBase: string | undefined, port: number): string {
  if (payloadBase && payloadBase.trim()) {
    const normalized = normalizeBaseUrl(payloadBase)
    return normalized
  }
  const envBase = process.env.PDFVIEWER_ONLYOFFICE_GATEWAY_EXTERNAL_BASE_URL
  if (envBase && envBase.trim()) {
    return normalizeBaseUrl(envBase)
  }
  // Default to host.docker.internal for Docker-based OnlyOffice setups
  return `http://host.docker.internal:${port}`
}

function buildGatewayRendererBaseUrl(port: number, bindHost: string): string {
  const host = bindHost === '0.0.0.0' || bindHost === '::' ? '127.0.0.1' : bindHost
  const normalizedHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
  return `http://${normalizedHost}:${port}`
}

function buildOnlyOfficeConfig(
  session: OnlyOfficeSession,
  gatewayExternalBaseUrl: string,
  viewOnly = false
) {
  const fileType = guessFileType(session.fileName)
  const docUrl = `${gatewayExternalBaseUrl}/onlyoffice/files/${session.id}?token=${gatewayToken}`
  const callbackUrl = `${gatewayExternalBaseUrl}/onlyoffice/callback/${session.id}?token=${gatewayToken}`

  return {
    type: 'desktop',
    documentType: 'word',
    document: {
      fileType,
      key: session.key,
      title: session.fileName,
      url: docUrl,
      permissions: {
        edit: !viewOnly,
        download: true,
        print: true,
        comment: false,
        review: false
      }
    },
    editorConfig: {
      callbackUrl,
      mode: viewOnly ? 'view' : 'edit',
      lang: 'en',
      user: {
        id: 'pdfviewer',
        name: 'PDFViewer'
      },
      customization: {
        compactHeader: !viewOnly,
        compactToolbar: !viewOnly,
        forcesave: !viewOnly,
        hideRightMenu: false,
        hideRulers: false,
        integrationMode: 'embed',
        uiTheme: 'theme-dark',
        // Backwards compatible flags (deprecated in newer Document Server builds).
        leftMenu: false,
        rightMenu: true,
        toolbar: true,
        statusBar: true,
        toolbarNoTabs: false,
        // Newer layout API.
        layout: {
          header: true,
          leftMenu: false,
          rightMenu: true,
          toolbar: true,
          statusBar: true
        }
      }
    },
    events: {}
  }
}

function attachJwt(config: Record<string, unknown>, secret: string): string {
  const payload = JSON.parse(JSON.stringify(config)) as Record<string, unknown>
  const token = signJwt(payload, secret)
  config.token = token
  if (config.document && typeof config.document === 'object') {
    ;(config.document as Record<string, unknown>).token = token
  }
  if (config.editorConfig && typeof config.editorConfig === 'object') {
    ;(config.editorConfig as Record<string, unknown>).token = token
  }
  return token
}

async function sendForceSaveCommand(
  docServerUrl: string,
  key: string,
  jwtSecret?: string
): Promise<unknown> {
  const normalized = normalizeBaseUrl(docServerUrl)
  const tokenPayload = { c: 'forcesave', key }
  const token = jwtSecret ? signJwt(tokenPayload, jwtSecret) : null
  const body = JSON.stringify(token ? { ...tokenPayload, token } : tokenPayload)
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (token) {
    headers.Authorization = `Bearer ${token}`
  }

  const attempt = async (path: string) => {
    const url = new URL(path, `${normalized}/`).toString()
    const response = await fetch(url, { method: 'POST', headers, body })
    const json = await response.json().catch(() => null)
    if (!response.ok) {
      throw new Error(`Command failed: ${response.status} ${response.statusText}`)
    }
    return json
  }

  try {
    return await attempt('/command')
  } catch {
    // Compatibility with older Document Server builds.
    return await attempt('/coauthoring/CommandService.ashx')
  }
}

export function registerOnlyOfficeHandlers(): void {
  ipcMain.handle('onlyoffice:createSession', async (_, payload: CreateSessionPayload) => {
    const { port, host } = await ensureGatewayServer()
    const docServerUrl = normalizeDocServerUrl(payload.docServerUrl)
    const jwtSecret =
      payload.jwtSecret?.trim() || process.env.PDFVIEWER_ONLYOFFICE_JWT_SECRET?.trim() || undefined

    await assertDocServerReachable(docServerUrl)

    if (!payload.filePath) throw new Error('Missing filePath')
    const resolvedPath = resolve(payload.filePath)
    if (!isExternalFilesAllowed() && !isPathWithinRoot(resolvedPath, NOTEBOOK_ROOT)) {
      throw new Error('OnlyOffice can only open files inside localfolder')
    }

    const stats = await stat(resolvedPath)
    const fileName = basename(resolvedPath)
    const key = buildDocKey(resolvedPath, { size: stats.size, mtimeMs: stats.mtimeMs })

    const id = randomUUID()
    const session: OnlyOfficeSession = {
      id,
      filePath: resolvedPath,
      fileName,
      docServerUrl,
      key,
      jwtSecret,
      createdAt: Date.now()
    }
    sessions.set(id, session)

    const gatewayExternalBaseUrl = buildGatewayExternalBaseUrl(payload.gatewayExternalBaseUrl, port)
    const viewOnly = Boolean(payload.viewOnly)
    const config = buildOnlyOfficeConfig(session, gatewayExternalBaseUrl, viewOnly)
    const gatewayRendererBaseUrl = buildGatewayRendererBaseUrl(port, host)
    if (payload.user?.id) {
      ;(config.editorConfig.user.id as string) = payload.user.id
    }
    if (payload.user?.name) {
      ;(config.editorConfig.user.name as string) = payload.user.name
    }
    if (jwtSecret) {
      attachJwt(config as Record<string, unknown>, jwtSecret)
    }

    return {
      sessionId: id,
      docServerUrl,
      proxyBaseUrl: `${gatewayRendererBaseUrl}/onlyoffice/proxy/${id}`,
      gatewayPort: port,
      gatewayExternalBaseUrl,
      filePath: resolvedPath,
      fileName,
      viewOnly,
      key,
      config
    }
  })

  ipcMain.handle('onlyoffice:forcesave', async (_, sessionId: string) => {
    const session = sessions.get(sessionId)
    if (!session) throw new Error('Session not found')
    const result = await sendForceSaveCommand(
      session.docServerUrl,
      session.key,
      session.jwtSecret
    )
    return { ok: true, result }
  })
}
