export type ExcalidrawElement = any
export type AppState = any
export type BinaryFiles = any

export interface ExcalidrawData {
  elements: readonly ExcalidrawElement[]
  appState: Partial<AppState>
  files: BinaryFiles
}

export interface DrawFile {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  excalidrawData: ExcalidrawData
}

export const normalizeAppState = (appState: Partial<AppState> | undefined) => {
  const safeState = appState && typeof appState === 'object' ? appState : {}
  const collaborators =
    safeState && 'collaborators' in safeState && safeState.collaborators instanceof Map
      ? safeState.collaborators
      : new Map()
  const searchMatches =
    safeState &&
    'searchMatches' in safeState &&
    safeState.searchMatches &&
    typeof safeState.searchMatches === 'object'
      ? {
          ...safeState.searchMatches,
          matches: Array.isArray((safeState.searchMatches as { matches?: unknown }).matches)
            ? (safeState.searchMatches as { matches: unknown[] }).matches
            : []
        }
      : undefined
  return {
    ...safeState,
    collaborators,
    searchMatches
  }
}

export const normalizeInitialData = (data: ExcalidrawData | null | undefined): ExcalidrawData => {
  return {
    elements: data?.elements ?? [],
    appState: normalizeAppState(data?.appState),
    files: data?.files ?? {}
  }
}

export const sanitizeAppStateForSave = (appState: Partial<AppState> | undefined) => {
  if (!appState || typeof appState !== 'object') return {}
  const { collaborators, ...rest } = appState as { collaborators?: unknown }
  return rest
}

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  return Object.prototype.toString.call(value) === '[object Object]'
}

const scrubForIpc = (value: unknown, seen: WeakMap<object, unknown>): unknown => {
  if (value === null) return null
  const valueType = typeof value
  if (valueType === 'string' || valueType === 'number' || valueType === 'boolean') {
    return value
  }
  if (valueType === 'bigint') {
    return Number(value)
  }
  if (valueType === 'undefined' || valueType === 'function' || valueType === 'symbol') {
    return undefined
  }
  if (Array.isArray(value)) {
    const result: unknown[] = []
    for (const item of value) {
      const scrubbed = scrubForIpc(item, seen)
      if (scrubbed !== undefined) result.push(scrubbed)
    }
    return result
  }
  if (value instanceof Map) {
    const result: Record<string, unknown> = {}
    for (const [key, entry] of value.entries()) {
      const scrubbed = scrubForIpc(entry, seen)
      if (scrubbed !== undefined) {
        result[String(key)] = scrubbed
      }
    }
    return result
  }
  if (value instanceof Set) {
    const result: unknown[] = []
    for (const entry of value.values()) {
      const scrubbed = scrubForIpc(entry, seen)
      if (scrubbed !== undefined) result.push(scrubbed)
    }
    return result
  }
  if (value instanceof Date) {
    return value.toISOString()
  }
  if (typeof Blob !== 'undefined' && value instanceof Blob) {
    return undefined
  }
  if (typeof File !== 'undefined' && value instanceof File) {
    return undefined
  }
  if (valueType === 'object') {
    const obj = value as Record<string, unknown>
    if (seen.has(obj)) return undefined
    const result: Record<string, unknown> = {}
    seen.set(obj, result)
    for (const [key, entry] of Object.entries(obj)) {
      const scrubbed = scrubForIpc(entry, seen)
      if (scrubbed !== undefined) {
        result[key] = scrubbed
      }
    }
    return result
  }
  return undefined
}

export const toSerializable = <T>(value: T): T => {
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(value)
    } catch {
      // Fall through to scrubbing for IPC safety.
    }
  }
  return scrubForIpc(value, new WeakMap()) as T
}

export const createDrawFile = (id: string, title: string): DrawFile => {
  const now = Date.now()
  return {
    id,
    title,
    createdAt: now,
    updatedAt: now,
    excalidrawData: {
      elements: [],
      appState: {},
      files: {}
    }
  }
}

export const loadDraw = async (drawId: string): Promise<DrawFile | null> => {
  return window.api.drawRead(drawId)
}

export const saveDraw = async (drawId: string, drawFile: DrawFile): Promise<DrawFile> => {
  return window.api.drawWrite(drawId, drawFile)
}
