import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Bold,
  ClipboardPaste,
  CaseUpper,
  ChevronDown,
  Circle,
  Copy,
  Blend,
  Image as ImageIcon,
  LayoutGrid,
  Layers,
  Italic,
  Link2,
  List,
  ListOrdered,
  Minus,
  MonitorPlay,
  MousePointer2,
  Palette,
  PencilLine,
  Plus,
  Redo2,
  RotateCcw,
  Scissors,
  Share2,
  Square,
  Table,
  Triangle,
  Trash2,
  Type,
  Undo2
} from 'lucide-react'
import './PPTEditor.css'

import type {
  PptDeckFile,
  PptDeckDataV1,
  PptElement,
  PptEmbedElement,
  PptImageElement,
  PptLineElement,
  PptPageNumberStyle,
  PptPenElement,
  PptShapeElement,
  PptSlideTransition,
  PptSlide,
  PptTableElement,
  PptTextAlign,
  PptTextElement
} from '@/lib/ppt/types'
import { loadDeck, normalizeDeckData, normalizeDeckFile, saveDeck } from '@/lib/ppt/engine'

type ShapeInsertTool = 'rect' | 'ellipse' | 'triangle' | 'line' | 'arrow'

type InsertTool = 'select' | 'text' | 'pen' | 'table' | ShapeInsertTool

type ResizeHandle = 'nw' | 'ne' | 'sw' | 'se'

type Interaction =
  | {
      type: 'move'
      elementId: string
      startX: number
      startY: number
      origin: { x: number; y: number }
    }
  | {
      type: 'resize'
      elementId: string
      handle: ResizeHandle
      startX: number
      startY: number
      origin: { x: number; y: number; w: number; h: number }
    }
  | {
      type: 'line-move'
      elementId: string
      startX: number
      startY: number
      origin: { x1: number; y1: number; x2: number; y2: number }
    }
  | {
      type: 'line-end'
      elementId: string
      end: 'start' | 'end'
      startX: number
      startY: number
      origin: { x1: number; y1: number; x2: number; y2: number }
    }
  | {
      type: 'pen-draw'
      elementId: string
      startX: number
      startY: number
      lastX: number
      lastY: number
    }
  | {
      type: 'pen-move'
      elementId: string
      startX: number
      startY: number
      origin: { points: { x: number; y: number }[] }
    }
  | null

interface PPTEditorProps {
  deckId?: string
  deckTitle?: string
  onDeckReady?: (deck: { id: string; title: string }) => void
  onDeckTitleChange?: (payload: { id: string; title: string; updatedAt: number }) => void
  onDeckStatsChange?: (payload: {
    id: string
    slideCount: number
    pageWidth: number
    pageHeight: number
  }) => void
  onSaveStateChange?: (payload: {
    id: string
    state: 'idle' | 'saving' | 'saved' | 'error'
    savedAt: number | null
  }) => void
  onFilesystemChange?: () => void
}

const AUTOSAVE_DEBOUNCE_MS = 900
const MIN_BOX_SIZE = 18
const DEFAULT_PAGE = { width: 960, height: 540 }
const HISTORY_LIMIT = 100
const THUMBNAIL_OVERSCAN = 3
const FILMSTRIP_ITEM_WIDTH = 130
const FILMSTRIP_ITEM_GAP = 12
const FILMSTRIP_TOTAL_ITEM_WIDTH = FILMSTRIP_ITEM_WIDTH + FILMSTRIP_ITEM_GAP
const GRID_MIN_CARD_WIDTH = 220
const GRID_GAP = 14
const GRID_CARD_HEIGHT = 210

type ToolbarPopoverId =
  | null
  | 'text-font'
  | 'text-size'
  | 'text-color'
  | 'text-align'
  | 'text-opacity'
  | 'text-list'
  | 'text-bg'
  | 'text-stroke'
  | 'bg-color'
  | 'insert-link'
  | 'slide-transition'
  | 'page-number'

type FontOption = { group: string; label: string; value: string }

type UpdateDeckOptions = {
  persist?: boolean
  history?: boolean
}

type ElementClipboard = {
  elements: PptElement[]
  sourceSlideId: string | null
  copiedAt: number
}

const TEXT_FONT_OPTIONS: FontOption[] = [
  { group: 'Modern', label: 'Inter', value: 'Inter' },
  { group: 'Modern', label: 'Assistant', value: 'Assistant' },
  { group: 'Modern', label: 'Nunito', value: 'Nunito' },
  { group: 'Modern', label: 'Calibri', value: 'Calibri' },
  { group: 'Modern', label: 'Arial', value: 'Arial' },

  { group: 'Formal (English)', label: 'Playfair Display', value: '"Playfair Display", "Times New Roman", serif' },
  { group: 'Formal (English)', label: 'Georgia', value: 'Georgia, "Times New Roman", serif' },
  { group: 'Formal (English)', label: 'Times New Roman', value: '"Times New Roman", serif' },

  { group: 'Display (English)', label: 'Lilita One', value: '"Lilita One", "Nunito", sans-serif' },

  { group: 'Handwritten (English)', label: 'Excalifont (Sketch)', value: '"Excalifont", "Caveat", cursive' },
  { group: 'Handwritten (English)', label: 'Comic Shanns', value: '"Comic Shanns", "Comic Sans MS", cursive' },
  { group: 'Handwritten (English)', label: 'Caveat', value: '"Caveat", "Bradley Hand", cursive' },
  { group: 'Handwritten (English)', label: 'Pacifico', value: '"Pacifico", "Snell Roundhand", cursive' },
  { group: 'Handwritten (English)', label: 'Bradley Hand', value: '"Bradley Hand", "Snell Roundhand", cursive' },

  { group: '中文 (Sans)', label: '苹方 / PingFang', value: '"PingFang SC", "Noto Sans SC", "Microsoft YaHei", sans-serif' },
  { group: '中文 (Serif)', label: '宋体 / Songti', value: '"Songti SC", "Noto Serif SC", serif' },
  { group: '中文 (Handwritten)', label: '小赖 / Xiaolai', value: '"Xiaolai", "HanziPen SC", "Kaiti SC", cursive' },
  { group: '中文 (Handwritten)', label: '楷体 / Kaiti', value: '"Kaiti SC", "STKaiti", "KaiTi", serif' },
  { group: '中文 (Handwritten)', label: '手写 / HanziPen', value: '"HanziPen SC", "Kaiti SC", "STKaiti", cursive' },

  { group: 'Monospace', label: 'Courier New', value: '"Courier New", monospace' }
]

const DEFAULT_SOLID_COLORS = [
  '#000000',
  '#3F3F46',
  '#52525B',
  '#71717A',
  '#A1A1AA',
  '#D4D4D8',
  '#FFFFFF',

  '#EF4444',
  '#F97316',
  '#F59E0B',
  '#EAB308',
  '#84CC16',
  '#22C55E',
  '#10B981',

  '#06B6D4',
  '#0EA5E9',
  '#3B82F6',
  '#6366F1',
  '#8B5CF6',
  '#D946EF',
  '#F472B6',

  '#111827',
  '#1F2937',
  '#374151',
  '#6B7280',
  '#9CA3AF',
  '#E5E7EB',
  '#F3F4F6'
]

const deriveFontLabel = (value: string) => {
  const match = TEXT_FONT_OPTIONS.find(option => option.value === value)
  if (match) return match.label
  const first = value.split(',')[0]?.trim() ?? value
  return first.replaceAll('"', '').replaceAll("'", '') || 'Font'
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

const formatDuration = (seconds: number) => {
  const safe = Math.max(0, Math.floor(seconds))
  const mm = Math.floor(safe / 60)
  const ss = safe % 60
  return `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`
}

const clampPanToBounds = (params: {
  candidate: { x: number; y: number }
  scale: number
  viewportW: number
  viewportH: number
  pageW: number
  pageH: number
  insetTop?: number
  insetBottom?: number
  margin?: number
}) => {
  const sw = params.pageW * params.scale
  const sh = params.pageH * params.scale
  const cx = (params.viewportW - sw) / 2
  const insetTop = params.insetTop ?? 0
  const insetBottom = params.insetBottom ?? 0
  const safeH = Math.max(0, params.viewportH - insetTop - insetBottom)
  const cy = insetTop + (safeH - sh) / 2
  const margin = params.margin ?? 80
  const minTx = margin - sw
  const maxTx = params.viewportW - margin
  const minTy = insetTop + margin - sh
  const maxTy = insetTop + safeH - margin
  const tx = clamp(cx + params.candidate.x, minTx, maxTx)
  const ty = clamp(cy + params.candidate.y, minTy, maxTy)
  return { x: tx - cx, y: ty - cy }
}

const isBoxElement = (el: PptElement): el is PptTextElement | PptShapeElement | PptImageElement | PptEmbedElement | PptTableElement =>
  el.type === 'text' ||
  el.type === 'rect' ||
  el.type === 'ellipse' ||
  el.type === 'triangle' ||
  el.type === 'image' ||
  el.type === 'embed' ||
  el.type === 'table'

const isLineElement = (el: PptElement): el is PptLineElement => el.type === 'line' || el.type === 'arrow'

const isPenElement = (el: PptElement): el is PptPenElement => el.type === 'pen'

const inferMimeFromPath = (filePath: string): string => {
  const lower = filePath.toLowerCase()
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.gif')) return 'image/gif'
  if (lower.endsWith('.webp')) return 'image/webp'
  return 'application/octet-stream'
}

const parseYoutubeId = (url: URL): string | null => {
  if (url.hostname.includes('youtu.be')) {
    const id = url.pathname.split('/').filter(Boolean)[0] ?? ''
    return id || null
  }
  if (url.hostname.includes('youtube.com')) {
    const fromQuery = url.searchParams.get('v')
    if (fromQuery) return fromQuery
    const parts = url.pathname.split('/').filter(Boolean)
    const embedIndex = parts.findIndex(part => part === 'embed' || part === 'shorts' || part === 'live')
    if (embedIndex >= 0 && parts[embedIndex + 1]) return parts[embedIndex + 1]
  }
  return null
}

const parseBilibiliBvid = (url: URL): string | null => {
  const queryBvid = url.searchParams.get('bvid')
  if (queryBvid && /^BV[0-9A-Za-z]+$/i.test(queryBvid)) return queryBvid
  const pathMatch = url.pathname.match(/\/video\/(BV[0-9A-Za-z]+)/i)
  if (pathMatch?.[1]) return pathMatch[1]
  return null
}

const getDefaultText = (): PptTextElement => ({
  id: crypto.randomUUID(),
  type: 'text',
  x: 120,
  y: 120,
  w: 420,
  h: 120,
  text: 'Double-click to edit',
  fontSize: 28,
  fontFamily: 'Inter',
  color: '#111827',
  align: 'left',
  backgroundColor: 'transparent',
  strokeColor: 'transparent',
  strokeWidth: 0
})

const getDefaultShape = (shape: 'rect' | 'ellipse' | 'triangle'): PptShapeElement => ({
  id: crypto.randomUUID(),
  type: shape,
  x: 160,
  y: 140,
  w: 320,
  h: 180,
  fill: shape === 'rect' ? '#F97316' : shape === 'ellipse' ? '#38BDF8' : '#A78BFA',
  stroke: '#111827',
  strokeWidth: 2
})

const getDefaultLine = (kind: 'line' | 'arrow'): PptLineElement => ({
  id: crypto.randomUUID(),
  type: kind,
  x1: 200,
  y1: 270,
  x2: 760,
  y2: 270,
  stroke: '#111827',
  strokeWidth: 4
})

const getDefaultTable = (): PptTableElement => ({
  id: crypto.randomUUID(),
  type: 'table',
  x: 140,
  y: 160,
  w: 520,
  h: 260,
  rows: 3,
  cols: 4,
  fill: 'transparent',
  stroke: '#111827',
  strokeWidth: 2
})

const cloneDeckData = (data: PptDeckDataV1): PptDeckDataV1 => {
  if (typeof structuredClone === 'function') {
    return structuredClone(data)
  }
  return JSON.parse(JSON.stringify(data)) as PptDeckDataV1
}

const buildSlideSignature = (slide: PptSlide): string => {
  const quickHash = (raw: string) => {
    let hash = 0
    for (let i = 0; i < raw.length; i += 1) {
      hash = (hash * 31 + raw.charCodeAt(i)) >>> 0
    }
    return hash.toString(16)
  }
  const elementSignature = slide.elements.map(element => {
    if (isBoxElement(element)) {
      const textPayload = element.type === 'text' ? quickHash((element as PptTextElement).text ?? '') : ''
      return [
        element.id,
        element.type,
        Math.round(element.x),
        Math.round(element.y),
        Math.round(element.w),
        Math.round(element.h),
        Math.round((element.opacity ?? 1) * 100),
        textPayload
      ].join(':')
    }
    if (isLineElement(element)) {
      return [
        element.id,
        element.type,
        Math.round(element.x1),
        Math.round(element.y1),
        Math.round(element.x2),
        Math.round(element.y2),
        Math.round((element.opacity ?? 1) * 100)
      ].join(':')
    }
    if (isPenElement(element)) {
      const points = element.points ?? []
      const first = points[0]
      const last = points[points.length - 1]
      return [
        element.id,
        element.type,
        points.length,
        first ? `${Math.round(first.x)},${Math.round(first.y)}` : 'none',
        last ? `${Math.round(last.x)},${Math.round(last.y)}` : 'none',
        Math.round((element.opacity ?? 1) * 100)
      ].join(':')
    }
    return `${element.id}:${element.type}`
  }).join('|')

  const backgroundSig = [
    slide.background?.color ?? '',
    slide.background?.image?.src ? 'image' : 'none'
  ].join(':')

  const notesHash = quickHash(slide.notes ?? '')
  return [slide.id, slide.name, slide.transition ?? 'none', backgroundSig, notesHash, elementSignature].join('||')
}

const isEditableTarget = (target: EventTarget | null) => {
  const el = target as HTMLElement | null
  if (!el) return false
  const tag = el.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  return el.isContentEditable
}

const cloneElementDeep = <T extends PptElement>(element: T): T => {
  if (typeof structuredClone === 'function') {
    return structuredClone(element)
  }
  return JSON.parse(JSON.stringify(element)) as T
}

const shiftElementForPaste = (
  element: PptElement,
  params: { dx: number; dy: number; page: { width: number; height: number } }
): PptElement => {
  if (isBoxElement(element)) {
    const x = clamp(element.x + params.dx, 0, Math.max(0, params.page.width - element.w))
    const y = clamp(element.y + params.dy, 0, Math.max(0, params.page.height - element.h))
    return { ...element, x, y }
  }

  if (isLineElement(element)) {
    return {
      ...element,
      x1: clamp(element.x1 + params.dx, 0, params.page.width),
      y1: clamp(element.y1 + params.dy, 0, params.page.height),
      x2: clamp(element.x2 + params.dx, 0, params.page.width),
      y2: clamp(element.y2 + params.dy, 0, params.page.height)
    }
  }

  if (isPenElement(element)) {
    const points = element.points ?? []
    if (points.length === 0) return element
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity
    for (const point of points) {
      minX = Math.min(minX, point.x)
      maxX = Math.max(maxX, point.x)
      minY = Math.min(minY, point.y)
      maxY = Math.max(maxY, point.y)
    }
    const dx = clamp(params.dx, -minX, params.page.width - maxX)
    const dy = clamp(params.dy, -minY, params.page.height - maxY)
    return {
      ...element,
      points: points.map(point => ({ x: point.x + dx, y: point.y + dy }))
    }
  }

  return element
}

const getElementLabel = (element: PptElement, index: number) => {
  if (element.type === 'text') {
    const content = (element.text ?? '').replace(/\s+/g, ' ').trim()
    const suffix = content.length > 0 ? `: ${content.slice(0, 28)}${content.length > 28 ? '…' : ''}` : ''
    return `Text ${index + 1}${suffix}`
  }
  if (element.type === 'image') return `Image ${index + 1}`
  if (element.type === 'embed') return `${element.provider === 'youtube' ? 'YouTube' : 'Bilibili'} ${index + 1}`
  if (element.type === 'table') return `Table ${index + 1}`
  if (element.type === 'line') return `Line ${index + 1}`
  if (element.type === 'arrow') return `Arrow ${index + 1}`
  if (element.type === 'pen') return `Pen ${index + 1}`
  if (element.type === 'rect') return `Rectangle ${index + 1}`
  if (element.type === 'ellipse') return `Ellipse ${index + 1}`
  if (element.type === 'triangle') return `Triangle ${index + 1}`
  return `Element ${index + 1}`
}

const reorderElementsBySelection = (
  elements: PptElement[],
  selectedIds: ReadonlySet<string>,
  direction: 'forward' | 'backward' | 'front' | 'back'
): PptElement[] => {
  if (!elements.length || selectedIds.size === 0) return elements

  if (direction === 'front') {
    const selected = elements.filter(item => selectedIds.has(item.id))
    const rest = elements.filter(item => !selectedIds.has(item.id))
    return [...rest, ...selected]
  }

  if (direction === 'back') {
    const selected = elements.filter(item => selectedIds.has(item.id))
    const rest = elements.filter(item => !selectedIds.has(item.id))
    return [...selected, ...rest]
  }

  const next = [...elements]
  if (direction === 'forward') {
    for (let i = next.length - 2; i >= 0; i -= 1) {
      const current = next[i]
      const ahead = next[i + 1]
      if (selectedIds.has(current.id) && !selectedIds.has(ahead.id)) {
        next[i] = ahead
        next[i + 1] = current
      }
    }
    return next
  }

  for (let i = 1; i < next.length; i += 1) {
    const current = next[i]
    const behind = next[i - 1]
    if (selectedIds.has(current.id) && !selectedIds.has(behind.id)) {
      next[i] = behind
      next[i - 1] = current
    }
  }
  return next
}

export const PPTEditor: React.FC<PPTEditorProps> = ({
  deckId,
  deckTitle,
  onDeckReady,
  onDeckTitleChange,
  onDeckStatsChange,
  onSaveStateChange,
  onFilesystemChange
}) => {
  const [deck, setDeck] = useState<PptDeckFile | null>(null)
  const [currentDeckId, setCurrentDeckId] = useState<string | null>(deckId ?? null)
  const [selectedSlideId, setSelectedSlideId] = useState<string | null>(null)
  const [selectedElementId, setSelectedElementId] = useState<string | null>(null)
  const [layerSelectionIds, setLayerSelectionIds] = useState<string[]>([])
  const [isBackgroundSelected, setIsBackgroundSelected] = useState(false)
  const [tool, setTool] = useState<InsertTool>('select')
  const [shapeTool, setShapeTool] = useState<ShapeInsertTool>('rect')
  const [shapeMenuOpen, setShapeMenuOpen] = useState(false)
  const [isLayerPanelOpen, setIsLayerPanelOpen] = useState(false)
  const [isLoading, setIsLoading] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [savedAt, setSavedAt] = useState<number | null>(null)
  const [editingTextId, setEditingTextId] = useState<string | null>(null)
  const [textDraft, setTextDraft] = useState<string>('')
  const [fitScale, setFitScale] = useState(1)
  const [zoomMode, setZoomMode] = useState<'fit' | 'custom'>('fit')
  const [customScale, setCustomScale] = useState(1)
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 })
  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 })
  const [viewportInsets, setViewportInsets] = useState<{ top: number; bottom: number }>({ top: 0, bottom: 0 })
  const [snapGuides, setSnapGuides] = useState<{ x: number | null; y: number | null }>({ x: null, y: null })
  const [positionHint, setPositionHint] = useState<{ x: number; y: number } | null>(null)
  const [isGridOpen, setIsGridOpen] = useState(false)
  const [isPresenting, setIsPresenting] = useState(false)
  const [presentMode, setPresentMode] = useState<'audience' | 'presenter'>('audience')
  const [presentStartAt, setPresentStartAt] = useState<number | null>(null)
  const [presentElapsedSeconds, setPresentElapsedSeconds] = useState(0)
  const [isNotesOpen, setIsNotesOpen] = useState(false)
  const [stageTransitionClass, setStageTransitionClass] = useState('')
  const [stageTransitionSeq, setStageTransitionSeq] = useState(0)
  const [isTitleEditing, setIsTitleEditing] = useState(false)
  const [pageJumpOpen, setPageJumpOpen] = useState(false)
  const [pageJumpValue, setPageJumpValue] = useState<string>('')
  const [filmstripScrollLeft, setFilmstripScrollLeft] = useState(0)
  const [filmstripViewportWidth, setFilmstripViewportWidth] = useState(0)
  const [gridScrollTop, setGridScrollTop] = useState(0)
  const [gridViewport, setGridViewport] = useState({ width: 0, height: 0 })
  const [historyRevision, setHistoryRevision] = useState(0)
  const [clipboardRevision, setClipboardRevision] = useState(0)
  const [openPopover, setOpenPopover] = useState<ToolbarPopoverId>(null)
  const [videoLinkInput, setVideoLinkInput] = useState('')
  const [videoLinkError, setVideoLinkError] = useState<string | null>(null)
  const [isResolvingVideoLink, setIsResolvingVideoLink] = useState(false)
  const [customColors, setCustomColors] = useState<string[]>(() => {
    try {
      const raw = window.localStorage.getItem('ppt.customColors')
      if (!raw) return []
      const parsed = JSON.parse(raw)
      if (!Array.isArray(parsed)) return []
      return parsed.filter((value): value is string => typeof value === 'string').slice(0, 12)
    } catch {
      return []
    }
  })

  const onDeckReadyRef = useRef(onDeckReady)
  const onDeckTitleChangeRef = useRef(onDeckTitleChange)
  const onDeckStatsChangeRef = useRef(onDeckStatsChange)
  const onSaveStateChangeRef = useRef(onSaveStateChange)
  const onFilesystemChangeRef = useRef(onFilesystemChange)

  const stageScale = zoomMode === 'fit' ? fitScale : customScale
  // NOTE: `var` intentionally avoids temporal-dead-zone crashes if any callback ends up
  // being evaluated before this line during dev/bundler transforms.
  // It only gates interactions (safe default is falsy).
  var canInteract = Boolean(deck) && !isPresenting && !isGridOpen

  const deckRef = useRef<PptDeckFile | null>(null)
  const saveTimerRef = useRef<number | null>(null)
  const saveGenerationRef = useRef(0)
  const lastNotifiedTitleRef = useRef<string>('')
  const lastSavedTitleRef = useRef<string>('')
  const interactionRef = useRef<Interaction>(null)
  const editingTextOriginalRef = useRef<string>('')
  const elementClipboardRef = useRef<ElementClipboard | null>(null)
  const historyPastRef = useRef<PptDeckDataV1[]>([])
  const historyFutureRef = useRef<PptDeckDataV1[]>([])
  const pendingTransientBaseRef = useRef<PptDeckDataV1 | null>(null)
  const pendingTransientRevisionRef = useRef(0)

  const stageViewportRef = useRef<HTMLDivElement | null>(null)
  const topOverlayRef = useRef<HTMLDivElement | null>(null)
  const bottomBarRef = useRef<HTMLElement | null>(null)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const filmstripRef = useRef<HTMLDivElement | null>(null)
  const gridRef = useRef<HTMLDivElement | null>(null)
  const layerPanelRef = useRef<HTMLElement | null>(null)
  const textAreaRef = useRef<HTMLTextAreaElement | null>(null)
  const panRef = useRef(pan)
  const viewportInsetsRef = useRef(viewportInsets)
  const zoomModeRef = useRef(zoomMode)
  const fitScaleRef = useRef(fitScale)
  const customScaleRef = useRef(customScale)
  const isPresentingRef = useRef(isPresenting)
  const isGridOpenRef = useRef(isGridOpen)
  const editingTextIdRef = useRef(editingTextId)

  useEffect(() => {
    onDeckReadyRef.current = onDeckReady
  }, [onDeckReady])

  useEffect(() => {
    onDeckTitleChangeRef.current = onDeckTitleChange
  }, [onDeckTitleChange])

  useEffect(() => {
    onDeckStatsChangeRef.current = onDeckStatsChange
  }, [onDeckStatsChange])

  useEffect(() => {
    onSaveStateChangeRef.current = onSaveStateChange
  }, [onSaveStateChange])

  useEffect(() => {
    onFilesystemChangeRef.current = onFilesystemChange
  }, [onFilesystemChange])

  useEffect(() => {
    setCurrentDeckId(deckId ?? null)
  }, [deckId])

  useEffect(() => {
    zoomModeRef.current = 'fit'
    customScaleRef.current = 1
    panRef.current = { x: 0, y: 0 }
    setPan({ x: 0, y: 0 })
    setZoomMode('fit')
    setCustomScale(1)
  }, [currentDeckId])

  useEffect(() => {
    panRef.current = pan
  }, [pan])

  useEffect(() => {
    viewportInsetsRef.current = viewportInsets
  }, [viewportInsets])

  useEffect(() => {
    zoomModeRef.current = zoomMode
  }, [zoomMode])

  useEffect(() => {
    fitScaleRef.current = fitScale
  }, [fitScale])

  useEffect(() => {
    customScaleRef.current = customScale
  }, [customScale])

  useEffect(() => {
    isPresentingRef.current = isPresenting
  }, [isPresenting])

  useEffect(() => {
    isGridOpenRef.current = isGridOpen
  }, [isGridOpen])

  useEffect(() => {
    editingTextIdRef.current = editingTextId
  }, [editingTextId])

  useEffect(() => {
    if (!selectedElementId) {
      setLayerSelectionIds(prev => (prev.length ? [] : prev))
      return
    }
    setLayerSelectionIds(prev => (prev.includes(selectedElementId) ? prev : [selectedElementId]))
    setIsBackgroundSelected(false)
  }, [selectedElementId])

  useEffect(() => {
    setIsBackgroundSelected(false)
    setLayerSelectionIds([])
  }, [selectedSlideId, currentDeckId])

  useEffect(() => {
    if (isGridOpen || isPresenting) {
      setIsBackgroundSelected(false)
      setIsLayerPanelOpen(false)
    }
  }, [isGridOpen, isPresenting])

  useEffect(() => {
    if (!isPresenting) {
      setPresentStartAt(null)
      setPresentElapsedSeconds(0)
      return
    }
    setIsNotesOpen(false)
  }, [isPresenting])

  useEffect(() => {
    if (!isPresenting || presentMode !== 'presenter' || !presentStartAt) return
    const timer = window.setInterval(() => {
      setPresentElapsedSeconds(Math.max(0, Math.floor((Date.now() - presentStartAt) / 1000)))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [isPresenting, presentMode, presentStartAt])

  useEffect(() => {
    try {
      window.localStorage.setItem('ppt.customColors', JSON.stringify(customColors))
    } catch {
      // ignore
    }
  }, [customColors])

  useEffect(() => {
    if (!openPopover) return
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target) return
      if (topOverlayRef.current?.contains(target)) return
      setOpenPopover(null)
    }
    window.addEventListener('pointerdown', handlePointerDown)
    return () => window.removeEventListener('pointerdown', handlePointerDown)
  }, [openPopover])

  useEffect(() => {
    if (openPopover !== 'insert-link') {
      setVideoLinkError(null)
      setIsResolvingVideoLink(false)
    }
  }, [openPopover])

  useEffect(() => {
    if (!shapeMenuOpen) return
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      if (!target) return
      if (target.closest('.ppt-shape-menu-wrap')) return
      setShapeMenuOpen(false)
    }
    window.addEventListener('pointerdown', handlePointerDown)
    return () => window.removeEventListener('pointerdown', handlePointerDown)
  }, [shapeMenuOpen])

  const setDeckState = useCallback((next: PptDeckFile | null) => {
    deckRef.current = next
    setDeck(next)
  }, [])

  const resetHistory = useCallback(() => {
    historyPastRef.current = []
    historyFutureRef.current = []
    pendingTransientBaseRef.current = null
    pendingTransientRevisionRef.current = 0
    setHistoryRevision(prev => prev + 1)
  }, [])

  const pushHistorySnapshot = useCallback((snapshot: PptDeckDataV1) => {
    historyPastRef.current.push(snapshot)
    if (historyPastRef.current.length > HISTORY_LIMIT) {
      historyPastRef.current = historyPastRef.current.slice(historyPastRef.current.length - HISTORY_LIMIT)
    }
    historyFutureRef.current = []
    setHistoryRevision(prev => prev + 1)
  }, [])


  const scheduleSave = useCallback(
    (options?: { immediate?: boolean }) => {
      const id = currentDeckId
      const current = deckRef.current
      if (!id || !current) return

      saveGenerationRef.current += 1
      const generation = saveGenerationRef.current

      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current)
        saveTimerRef.current = null
      }

      const delay = options?.immediate ? 0 : AUTOSAVE_DEBOUNCE_MS
      saveTimerRef.current = window.setTimeout(async () => {
        setIsSaving(true)
        setSaveState('saving')
        onSaveStateChangeRef.current?.({ id, state: 'saving', savedAt })
        let savedFile: PptDeckFile | null = null
        try {
          const latest = deckRef.current
          if (!latest) return
          const saved = await saveDeck(id, latest)
          savedFile = saved
          const isLatest = saveGenerationRef.current === generation
          if (isLatest) {
            setDeckState(saved)
            setSaveState('saved')
            setSavedAt(saved.updatedAt)
            onSaveStateChangeRef.current?.({ id: saved.id, state: 'saved', savedAt: saved.updatedAt })
            if (saved.title !== lastSavedTitleRef.current) {
              lastSavedTitleRef.current = saved.title
              onFilesystemChangeRef.current?.()
              onDeckTitleChangeRef.current?.({
                id: saved.id,
                title: saved.title,
                updatedAt: saved.updatedAt
              })
            }
          }
        } catch (error) {
          console.error('Failed to save presentation:', error)
          const effectiveId = savedFile?.id ?? id
          setSaveState('error')
          onSaveStateChangeRef.current?.({ id: effectiveId, state: 'error', savedAt })
        } finally {
          setIsSaving(false)
        }
      }, delay)
    },
    [currentDeckId, savedAt, setDeckState]
  )

  const finalizeTransientCommit = useCallback((options?: { immediate?: boolean }) => {
    if (!pendingTransientBaseRef.current) return
    pushHistorySnapshot(pendingTransientBaseRef.current)
    pendingTransientBaseRef.current = null
    pendingTransientRevisionRef.current += 1
    scheduleSave({ immediate: options?.immediate })
  }, [pushHistorySnapshot, scheduleSave])

  // Load deck on id change
  useEffect(() => {
    let active = true
    const run = async () => {
      if (!currentDeckId) {
        setDeckState(null)
        resetHistory()
        setSaveState('idle')
        setSavedAt(null)
        return
      }
      setIsLoading(true)
      try {
        const loaded = await loadDeck(currentDeckId)
        if (!active) return
        if (!loaded) {
          setDeckState(null)
          resetHistory()
          setSaveState('idle')
          setSavedAt(null)
          return
        }
        setDeckState(loaded)
        resetHistory()
        setSaveState('saved')
        setSavedAt(loaded.updatedAt ?? null)
        onSaveStateChangeRef.current?.({
          id: loaded.id,
          state: 'saved',
          savedAt: loaded.updatedAt ?? null
        })
        lastNotifiedTitleRef.current = loaded.title
        lastSavedTitleRef.current = loaded.title
        if (loaded.deckData.slides[0]?.id) {
          setSelectedSlideId(prev => prev ?? loaded.deckData.slides[0].id)
        }
        onDeckReadyRef.current?.({ id: loaded.id, title: loaded.title })
      } catch (error) {
        console.error('Failed to load presentation:', error)
        if (!active) return
        setDeckState(null)
        resetHistory()
        setSaveState('error')
        setSavedAt(null)
        if (currentDeckId) {
          onSaveStateChangeRef.current?.({ id: currentDeckId, state: 'error', savedAt: null })
        }
      } finally {
        if (active) setIsLoading(false)
      }
    }
    run()
    return () => {
      active = false
    }
  }, [currentDeckId, resetHistory, setDeckState])

  // Keep deck normalized if opened without deckData or missing slides.
  useEffect(() => {
    if (!deck) return
    const normalizedData = normalizeDeckData(deck.deckData as unknown)
    const normalized = normalizeDeckFile({
      ...deck,
      deckData: normalizedData
    })
    if (!normalized) return
    if (normalized.deckData.slides.length !== deck.deckData.slides.length) {
      setDeckState(normalized)
      scheduleSave({ immediate: true })
    }
  }, [deck, scheduleSave, setDeckState])

  // Compute stage scale based on available viewport size.
  const recomputeStageScale = useCallback(() => {
    const viewport = stageViewportRef.current
    if (!viewport) return
    const page = deckRef.current?.deckData.page ?? DEFAULT_PAGE
    const w = viewport.clientWidth
    const h = viewport.clientHeight
    if (!w || !h) return
    setViewportSize(prev => (prev.width === w && prev.height === h ? prev : { width: w, height: h }))
    const overlayPad = 24
    const topOverlayH = topOverlayRef.current?.getBoundingClientRect().height ?? 0
    const bottomOverlayH = bottomBarRef.current?.getBoundingClientRect().height ?? 0
    const nextInsets = {
      top: topOverlayH > 0 ? Math.round(topOverlayH + overlayPad) : 0,
      bottom: bottomOverlayH > 0 ? Math.round(bottomOverlayH + overlayPad) : 0
    }
    viewportInsetsRef.current = nextInsets
    setViewportInsets(prev => (prev.top === nextInsets.top && prev.bottom === nextInsets.bottom ? prev : nextInsets))

    const safeH = Math.max(0, h - nextInsets.top - nextInsets.bottom)
    const next = Math.min((w - 48) / page.width, (safeH - 48) / page.height)
    const clamped = clamp(Number.isFinite(next) ? next : 1, 0.15, 2)
    setFitScale(clamped)

    // Keep pan within bounds during resize (fixes "shrunk/odd position" after window resize).
    const zoomMode = zoomModeRef.current
    const desiredPan =
      zoomMode === 'custom'
        ? clampPanToBounds({
            candidate: panRef.current,
            scale: customScaleRef.current,
            viewportW: w,
            viewportH: h,
            pageW: page.width,
            pageH: page.height,
            insetTop: nextInsets.top,
            insetBottom: nextInsets.bottom
          })
        : { x: 0, y: 0 }
    const currentPan = panRef.current
    if (Math.abs(desiredPan.x - currentPan.x) > 0.5 || Math.abs(desiredPan.y - currentPan.y) > 0.5) {
      panRef.current = desiredPan
      setPan(desiredPan)
    } else if (zoomMode !== 'custom' && (currentPan.x !== 0 || currentPan.y !== 0)) {
      panRef.current = { x: 0, y: 0 }
      setPan({ x: 0, y: 0 })
    }
  }, [])

  useEffect(() => {
    const viewport = stageViewportRef.current
    if (!viewport) return
    recomputeStageScale()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(recomputeStageScale) : null
    ro?.observe(viewport)
    window.addEventListener('resize', recomputeStageScale)
    return () => {
      ro?.disconnect()
      window.removeEventListener('resize', recomputeStageScale)
    }
  }, [recomputeStageScale])

  useEffect(() => {
    recomputeStageScale()
  }, [deck?.deckData.page.width, deck?.deckData.page.height, recomputeStageScale])

  useEffect(() => {
    recomputeStageScale()
  }, [Boolean(deck), isGridOpen, isPresenting, recomputeStageScale])

  useEffect(() => {
    const viewport = stageViewportRef.current
    if (!viewport) return

    const handleWheel = (event: WheelEvent) => {
      const currentDeck = deckRef.current
      if (!currentDeck) return
      if (isPresentingRef.current || isGridOpenRef.current) return
      if (editingTextIdRef.current) return

      const target = event.target as HTMLElement | null
      if (!target) return
      if (target.closest('.ppt-top-overlay') || target.closest('.ppt-grid-overlay')) return

      const vw = viewport.clientWidth
      const vh = viewport.clientHeight
      if (!vw || !vh) return

      const page = currentDeck.deckData.page ?? DEFAULT_PAGE

      const currentZoomMode = zoomModeRef.current
      const currentScale = currentZoomMode === 'fit' ? fitScaleRef.current : customScaleRef.current
      const currentPan = panRef.current

      const insets = viewportInsetsRef.current
      const safeH = Math.max(0, vh - insets.top - insets.bottom)

      const stageW = page.width * currentScale
      const stageH = page.height * currentScale
      const baseX = (vw - stageW) / 2
      const baseY = insets.top + (safeH - stageH) / 2

      const viewportRect = viewport.getBoundingClientRect()
      const cursorX = event.clientX - viewportRect.left
      const cursorY = event.clientY - viewportRect.top

      const translationX = baseX + currentPan.x
      const translationY = baseY + currentPan.y

      if (event.ctrlKey) {
        event.preventDefault()

        const stagePointX = (cursorX - translationX) / currentScale
        const stagePointY = (cursorY - translationY) / currentScale

        const zoomFactor = Math.exp(-event.deltaY * 0.002)
        const nextScale = clamp(currentScale * zoomFactor, 0.1, 2)

        const swNew = page.width * nextScale
        const shNew = page.height * nextScale
        const baseNewX = (vw - swNew) / 2
        const baseNewY = insets.top + (safeH - shNew) / 2
        const nextTranslationX = cursorX - stagePointX * nextScale
        const nextTranslationY = cursorY - stagePointY * nextScale
        const panCandidate = { x: nextTranslationX - baseNewX, y: nextTranslationY - baseNewY }
        const panNext = clampPanToBounds({
          candidate: panCandidate,
          scale: nextScale,
          viewportW: vw,
          viewportH: vh,
          pageW: page.width,
          pageH: page.height,
          insetTop: insets.top,
          insetBottom: insets.bottom
        })

        zoomModeRef.current = 'custom'
        customScaleRef.current = nextScale
        panRef.current = panNext
        setZoomMode('custom')
        setCustomScale(nextScale)
        setPan(panNext)
        return
      }

      const dx = event.deltaX
      const dy = event.deltaY
      if (!dx && !dy) return

      event.preventDefault()
      const panCandidate = { x: currentPan.x - dx, y: currentPan.y - dy }
      const panNext = clampPanToBounds({
        candidate: panCandidate,
        scale: currentScale,
        viewportW: vw,
        viewportH: vh,
        pageW: page.width,
        pageH: page.height,
        insetTop: insets.top,
        insetBottom: insets.bottom
      })

      if (currentZoomMode !== 'custom') {
        zoomModeRef.current = 'custom'
        customScaleRef.current = currentScale
        setZoomMode('custom')
        setCustomScale(currentScale)
      }

      panRef.current = panNext
      setPan(panNext)
    }

    viewport.addEventListener('wheel', handleWheel, { passive: false })
    return () => viewport.removeEventListener('wheel', handleWheel)
  }, [])

  const deckData = deck?.deckData ?? null

  const slides = deckData?.slides ?? []
  const page = deckData?.page ?? DEFAULT_PAGE

  useEffect(() => {
    const node = filmstripRef.current
    if (!node || isPresenting || isGridOpen) return
    const update = () => {
      setFilmstripScrollLeft(node.scrollLeft)
      setFilmstripViewportWidth(node.clientWidth)
    }
    update()
    const handleScroll = () => {
      setFilmstripScrollLeft(node.scrollLeft)
    }
    node.addEventListener('scroll', handleScroll, { passive: true })
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null
    ro?.observe(node)
    return () => {
      node.removeEventListener('scroll', handleScroll)
      ro?.disconnect()
    }
  }, [isGridOpen, isPresenting, slides.length])

  useEffect(() => {
    const node = gridRef.current
    if (!node || !isGridOpen) return
    const update = () => {
      setGridScrollTop(node.scrollTop)
      setGridViewport(prev => {
        const width = node.clientWidth
        const height = node.clientHeight
        if (prev.width === width && prev.height === height) return prev
        return { width, height }
      })
    }
    update()
    const handleScroll = () => setGridScrollTop(node.scrollTop)
    node.addEventListener('scroll', handleScroll, { passive: true })
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null
    ro?.observe(node)
    return () => {
      node.removeEventListener('scroll', handleScroll)
      ro?.disconnect()
    }
  }, [isGridOpen, slides.length])

  useEffect(() => {
    if (zoomMode === 'fit') {
      setPan({ x: 0, y: 0 })
    }
  }, [zoomMode])

  const baseCenter = useMemo(() => {
    const sw = page.width * stageScale
    const sh = page.height * stageScale
    const x = (viewportSize.width - sw) / 2
    const safeH = Math.max(0, viewportSize.height - viewportInsets.top - viewportInsets.bottom)
    const y = viewportInsets.top + (safeH - sh) / 2
    return {
      x: Number.isFinite(x) ? x : 0,
      y: Number.isFinite(y) ? y : 0
    }
  }, [page.height, page.width, stageScale, viewportInsets.bottom, viewportInsets.top, viewportSize.height, viewportSize.width])

  const stageTranslate = useMemo(() => {
    return { x: baseCenter.x + pan.x, y: baseCenter.y + pan.y }
  }, [baseCenter.x, baseCenter.y, pan.x, pan.y])

  const activeSlide = useMemo(() => {
    if (!deckData) return null
    const id = selectedSlideId ?? deckData.slides[0]?.id ?? null
    if (!id) return null
    return deckData.slides.find(s => s.id === id) ?? deckData.slides[0] ?? null
  }, [deckData, selectedSlideId])

  useEffect(() => {
    if (!activeSlide) {
      if (selectedElementId) {
        setSelectedElementId(null)
      }
      setLayerSelectionIds(prev => (prev.length ? [] : prev))
      return
    }
    const validIds = new Set(activeSlide.elements.map(element => element.id))
    setLayerSelectionIds(prev => {
      const next = prev.filter(id => validIds.has(id))
      if (next.length === prev.length && next.every((id, index) => id === prev[index])) {
        return prev
      }
      return next
    })
    if (selectedElementId && !validIds.has(selectedElementId)) {
      setSelectedElementId(null)
    }
  }, [activeSlide, selectedElementId])

  const selectedElementIds = useMemo(() => {
    if (!activeSlide) return []
    const validIds = new Set(activeSlide.elements.map(element => element.id))
    const ordered: string[] = []
    const add = (id: string | null | undefined) => {
      if (!id) return
      if (!validIds.has(id)) return
      if (ordered.includes(id)) return
      ordered.push(id)
    }
    add(selectedElementId)
    for (const id of layerSelectionIds) {
      add(id)
    }
    return ordered
  }, [activeSlide, layerSelectionIds, selectedElementId])

  const selectedElementIdSet = useMemo(() => new Set(selectedElementIds), [selectedElementIds])

  const canUndo = useMemo(() => {
    return historyPastRef.current.length > 0 || pendingTransientBaseRef.current !== null
  }, [historyRevision])

  const canRedo = useMemo(() => {
    return historyFutureRef.current.length > 0
  }, [historyRevision])

  useEffect(() => {
    if (!isPresenting || !activeSlide) {
      setStageTransitionClass('')
      return
    }
    const transition = activeSlide.transition ?? 'none'
    if (transition === 'none') {
      setStageTransitionClass('')
      return
    }
    setStageTransitionClass('')
    const raf = window.requestAnimationFrame(() => {
      setStageTransitionClass(`ppt-stage-transition-${transition}`)
      setStageTransitionSeq(prev => prev + 1)
    })
    const clearTimer = window.setTimeout(() => {
      setStageTransitionClass('')
    }, 460)
    return () => {
      window.cancelAnimationFrame(raf)
      window.clearTimeout(clearTimer)
    }
  }, [activeSlide?.id, activeSlide?.transition, isPresenting])

  useEffect(() => {
    if (!deckData) return
    if (selectedSlideId && deckData.slides.some(s => s.id === selectedSlideId)) return
    if (deckData.slides[0]?.id) setSelectedSlideId(deckData.slides[0].id)
  }, [deckData, selectedSlideId])

  useEffect(() => {
    if (!deck) return
    onDeckStatsChangeRef.current?.({
      id: deck.id,
      slideCount: slides.length,
      pageWidth: page.width,
      pageHeight: page.height
    })
  }, [deck?.id, onDeckStatsChangeRef, page.height, page.width, slides.length])

  const updateDeckData = useCallback(
    (updater: (data: PptDeckDataV1) => PptDeckDataV1, options?: UpdateDeckOptions) => {
      const current = deckRef.current
      if (!current) return
      const nextData = updater(current.deckData)
      if (nextData === current.deckData) return

      const shouldPersist = options?.persist !== false
      const shouldRecordHistory = options?.history !== false
      let historyCommitted = false

      if (shouldPersist && shouldRecordHistory && pendingTransientBaseRef.current) {
        pushHistorySnapshot(pendingTransientBaseRef.current)
        pendingTransientBaseRef.current = null
        pendingTransientRevisionRef.current += 1
        historyCommitted = true
      }

      if (!shouldPersist && shouldRecordHistory && !pendingTransientBaseRef.current) {
        pendingTransientBaseRef.current = cloneDeckData(current.deckData)
        setHistoryRevision(prev => prev + 1)
      }

      if (shouldPersist && shouldRecordHistory && !historyCommitted) {
        pushHistorySnapshot(cloneDeckData(current.deckData))
      }

      const next: PptDeckFile = {
        ...current,
        deckData: nextData,
        updatedAt: Date.now()
      }
      setDeckState(next)
      if (shouldPersist) {
        scheduleSave()
      }
    },
    [pushHistorySnapshot, scheduleSave, setDeckState]
  )

  const updateActiveSlide = useCallback(
    (updater: (slide: PptSlide) => PptSlide, options?: UpdateDeckOptions) => {
      if (!activeSlide) return
      updateDeckData(data => ({
        ...data,
        slides: data.slides.map(slide => (slide.id === activeSlide.id ? updater(slide) : slide))
      }), options)
    },
    [activeSlide, updateDeckData]
  )

  const undoDeckChange = useCallback(() => {
    const current = deckRef.current
    if (!current) return
    interactionRef.current = null
    setSnapGuides({ x: null, y: null })
    setPositionHint(null)

    const pendingBase = pendingTransientBaseRef.current
    if (pendingBase) {
      historyFutureRef.current.push(cloneDeckData(current.deckData))
      pendingTransientBaseRef.current = null
      pendingTransientRevisionRef.current += 1
      setDeckState({
        ...current,
        deckData: cloneDeckData(pendingBase),
        updatedAt: Date.now()
      })
      scheduleSave({ immediate: true })
      setHistoryRevision(prev => prev + 1)
      return
    }

    const previous = historyPastRef.current.pop()
    if (!previous) return

    historyFutureRef.current.push(cloneDeckData(current.deckData))
    setDeckState({
      ...current,
      deckData: cloneDeckData(previous),
      updatedAt: Date.now()
    })
    scheduleSave({ immediate: true })
    setHistoryRevision(prev => prev + 1)
  }, [scheduleSave, setDeckState])

  const redoDeckChange = useCallback(() => {
    const current = deckRef.current
    if (!current) return
    interactionRef.current = null
    setSnapGuides({ x: null, y: null })
    setPositionHint(null)
    const next = historyFutureRef.current.pop()
    if (!next) return

    historyPastRef.current.push(cloneDeckData(current.deckData))
    if (historyPastRef.current.length > HISTORY_LIMIT) {
      historyPastRef.current = historyPastRef.current.slice(historyPastRef.current.length - HISTORY_LIMIT)
    }

    setDeckState({
      ...current,
      deckData: cloneDeckData(next),
      updatedAt: Date.now()
    })
    scheduleSave({ immediate: true })
    setHistoryRevision(prev => prev + 1)
  }, [scheduleSave, setDeckState])

  const findSelectedElement = useCallback((): PptElement | null => {
    if (!activeSlide) return null
    const targetId = selectedElementIds[0]
    if (!targetId) return null
    return activeSlide.elements.find(el => el.id === targetId) ?? null
  }, [activeSlide, selectedElementIds])

  const getStagePoint = useCallback((event: { clientX: number; clientY: number }) => {
    const stage = stageRef.current
    if (!stage) return null
    const rect = stage.getBoundingClientRect()
    const x = (event.clientX - rect.left) / stageScale
    const y = (event.clientY - rect.top) / stageScale
    return { x, y }
  }, [stageScale])

  const commitTitleChange = useCallback((title: string) => {
    const current = deckRef.current
    if (!current) return
    const next: PptDeckFile = { ...current, title, updatedAt: Date.now() }
    setDeckState(next)
    if (title !== lastNotifiedTitleRef.current) {
      lastNotifiedTitleRef.current = title
      onDeckTitleChangeRef.current?.({ id: current.id, title, updatedAt: Date.now() })
    }
    scheduleSave()
  }, [scheduleSave, setDeckState])

  const addSlide = useCallback(() => {
    updateDeckData(data => {
      const nextIndex = data.slides.length + 1
      const newSlide: PptSlide = {
        id: crypto.randomUUID(),
        name: `Slide ${nextIndex}`,
        notes: '',
        transition: 'none',
        elements: []
      }
      return { ...data, slides: [...data.slides, newSlide] }
    })
    // Select after update runs; fallback to last slide.
    window.setTimeout(() => {
      const current = deckRef.current
      const last = current?.deckData.slides[current.deckData.slides.length - 1]
      if (last?.id) setSelectedSlideId(last.id)
      setSelectedElementId(null)
    }, 0)
  }, [updateDeckData])

  const duplicateSlide = useCallback(() => {
    if (!activeSlide) return
    updateDeckData(data => {
      const index = data.slides.findIndex(s => s.id === activeSlide.id)
      if (index < 0) return data
      const cloneElements = activeSlide.elements.map(el => ({ ...el, id: crypto.randomUUID() }))
      const newSlide: PptSlide = {
        id: crypto.randomUUID(),
        name: `${activeSlide.name} Copy`,
        notes: activeSlide.notes ?? '',
        transition: activeSlide.transition ?? 'none',
        background: activeSlide.background ? { ...activeSlide.background } : undefined,
        elements: cloneElements
      }
      const nextSlides = [...data.slides]
      nextSlides.splice(index + 1, 0, newSlide)
      return { ...data, slides: nextSlides }
    })
    window.setTimeout(() => {
      const current = deckRef.current
      if (!current) return
      const index = current.deckData.slides.findIndex(s => s.id === activeSlide.id)
      const next = current.deckData.slides[index + 1]
      if (next?.id) setSelectedSlideId(next.id)
      setSelectedElementId(null)
    }, 0)
  }, [activeSlide, updateDeckData])

  const deleteSlide = useCallback(() => {
    if (!deckRef.current || !activeSlide) return
    updateDeckData(data => {
      if (data.slides.length <= 1) {
        return {
          ...data,
          slides: [{ id: crypto.randomUUID(), name: 'Slide 1', notes: '', transition: 'none', elements: [] }]
        }
      }
      const index = data.slides.findIndex(s => s.id === activeSlide.id)
      const nextSlides = data.slides.filter(s => s.id !== activeSlide.id)
      const nextActive = nextSlides[Math.max(0, Math.min(index, nextSlides.length - 1))] ?? nextSlides[0]
      window.setTimeout(() => {
        if (nextActive?.id) setSelectedSlideId(nextActive.id)
        setSelectedElementId(null)
      }, 0)
      return { ...data, slides: nextSlides }
    })
  }, [activeSlide, updateDeckData])

  const insertImage = useCallback(async () => {
    try {
      const path = await window.api.openImageFile()
      if (!path) return
      const raw = await window.api.readFile(path)
      const mime = inferMimeFromPath(path)
      const src = `data:${mime};base64,${raw}`
      const page = deckRef.current?.deckData.page ?? DEFAULT_PAGE
      const newElement: PptImageElement = {
        id: crypto.randomUUID(),
        type: 'image',
        x: Math.round(page.width * 0.2),
        y: Math.round(page.height * 0.2),
        w: Math.round(page.width * 0.6),
        h: Math.round(page.height * 0.5),
        src,
        mime
      }
      updateActiveSlide(slide => ({ ...slide, elements: [...slide.elements, newElement] }))
      setSelectedElementId(newElement.id)
      setTool('select')
    } catch (error) {
      console.error('Failed to insert image:', error)
    }
  }, [updateActiveSlide])

  const resolveVideoEmbed = useCallback(async (rawValue: string): Promise<PptEmbedElement | null> => {
    const trimmed = rawValue.trim()
    if (!trimmed) return null
    const prefixed = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
    let parsed: URL
    try {
      parsed = new URL(prefixed)
    } catch {
      return null
    }

    const host = parsed.hostname.toLowerCase()
    const page = deckRef.current?.deckData.page ?? DEFAULT_PAGE
    const width = Math.round(page.width * 0.62)
    const height = Math.round(width * 0.5625)
    const x = clamp(Math.round((page.width - width) / 2), 0, page.width - width)
    const y = clamp(Math.round((page.height - height) / 2), 0, page.height - height)

    if (host.includes('youtube.com') || host.includes('youtu.be')) {
      const videoId = parseYoutubeId(parsed)
      if (!videoId) return null
      return {
        id: crypto.randomUUID(),
        type: 'embed',
        provider: 'youtube',
        url: parsed.toString(),
        thumbnail: `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`,
        title: 'YouTube Video',
        x,
        y,
        w: width,
        h: height
      }
    }

    if (host.includes('bilibili.com') || host.includes('b23.tv')) {
      const bvid = parseBilibiliBvid(parsed)
      let thumbnail: string | undefined
      if (bvid) {
        try {
          const response = await fetch(`https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`)
          const payload = await response.json()
          if (payload?.code === 0 && typeof payload?.data?.pic === 'string' && payload.data.pic.length > 0) {
            thumbnail = payload.data.pic
          }
        } catch {
          thumbnail = undefined
        }
      }
      return {
        id: crypto.randomUUID(),
        type: 'embed',
        provider: 'bilibili',
        url: parsed.toString(),
        thumbnail,
        title: 'Bilibili Video',
        x,
        y,
        w: width,
        h: height
      }
    }

    return null
  }, [])

  const insertVideoLink = useCallback(async () => {
    if (!videoLinkInput.trim()) {
      setVideoLinkError('Paste a YouTube or Bilibili link')
      return
    }
    setIsResolvingVideoLink(true)
    try {
      const embed = await resolveVideoEmbed(videoLinkInput)
      if (!embed) {
        setVideoLinkError('Only YouTube and Bilibili links are supported')
        return
      }
      updateActiveSlide(slide => ({ ...slide, elements: [...slide.elements, embed] }))
      setSelectedElementId(embed.id)
      setTool('select')
      setOpenPopover(null)
      setVideoLinkInput('')
      setVideoLinkError(null)
    } finally {
      setIsResolvingVideoLink(false)
    }
  }, [resolveVideoEmbed, updateActiveSlide, videoLinkInput])

  const setPageNumberStyle = useCallback((style: PptPageNumberStyle) => {
    updateDeckData(data => ({
      ...data,
      pageNumber: {
        enabled: true,
        style
      }
    }))
  }, [updateDeckData])

  const setPageNumberEnabled = useCallback((enabled: boolean) => {
    updateDeckData(data => ({
      ...data,
      pageNumber: enabled
        ? { enabled: true, style: data.pageNumber?.style ?? 'minimal' }
        : { enabled: false, style: data.pageNumber?.style ?? 'minimal' }
    }))
  }, [updateDeckData])

  const setActiveSlideTransition = useCallback((transition: PptSlideTransition) => {
    updateActiveSlide(slide => ({ ...slide, transition }))
  }, [updateActiveSlide])

  const setActiveSlideNotes = useCallback((notes: string) => {
    updateActiveSlide(slide => ({ ...slide, notes }))
  }, [updateActiveSlide])

  const insertBackgroundImage = useCallback(async () => {
    try {
      const path = await window.api.openImageFile()
      if (!path) return
      const raw = await window.api.readFile(path)
      const mime = inferMimeFromPath(path)
      const src = `data:${mime};base64,${raw}`
      updateActiveSlide(slide => ({
        ...slide,
        background: {
          ...(slide.background ?? {}),
          image: { src, mime }
        }
      }))
      setSelectedElementId(null)
      setTool('select')
      setIsBackgroundSelected(true)
    } catch (error) {
      console.error('Failed to set background image:', error)
    }
  }, [updateActiveSlide])

  const clearBackgroundImage = useCallback(() => {
    updateActiveSlide(slide => {
      if (!slide.background?.image) return slide
      const nextBackground = { ...(slide.background ?? {}) }
      delete nextBackground.image
      const cleaned = nextBackground.color ? nextBackground : undefined
      return { ...slide, background: cleaned }
    })
  }, [updateActiveSlide])

  const clearBackgroundColor = useCallback(() => {
    updateActiveSlide(slide => {
      if (!slide.background?.color) return slide
      const nextBackground = { ...(slide.background ?? {}) }
      delete nextBackground.color
      const cleaned = nextBackground.image ? nextBackground : undefined
      return { ...slide, background: cleaned }
    })
  }, [updateActiveSlide])

  const resetBackground = useCallback(() => {
    updateActiveSlide(slide => ({ ...slide, background: undefined }))
  }, [updateActiveSlide])

  const insertImageFromDrop = useCallback(
    async (file: File, clientX: number, clientY: number) => {
      const anyFile = file as File & { path?: string }
      let mime = file.type || ''
      let src: string | null = null

      try {
        if (anyFile.path) {
          const raw = await window.api.readFile(anyFile.path)
          mime = mime || inferMimeFromPath(anyFile.path)
          src = `data:${mime};base64,${raw}`
        } else {
          src = await new Promise<string | null>(resolve => {
            const reader = new FileReader()
            reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null)
            reader.onerror = () => resolve(null)
            reader.readAsDataURL(file)
          })
          if (src && !mime && src.startsWith('data:')) {
            const stop = src.indexOf(';')
            if (stop > 5) mime = src.slice(5, stop)
          }
        }
      } catch (error) {
        console.error('Failed to read dropped image:', error)
        return
      }

      if (!src) return

      const { width: naturalW, height: naturalH } = await new Promise<{ width: number; height: number }>(resolve => {
        const img = new Image()
        img.onload = () => resolve({ width: img.naturalWidth || img.width, height: img.naturalHeight || img.height })
        img.onerror = () => resolve({ width: 1200, height: 800 })
        img.src = src as string
      })

      const page = deckRef.current?.deckData.page ?? DEFAULT_PAGE
      const ratio = naturalW > 0 && naturalH > 0 ? naturalW / naturalH : 1.5
      const maxW = page.width * 0.6
      const maxH = page.height * 0.6
      let w = maxW
      let h = w / ratio
      if (h > maxH) {
        h = maxH
        w = h * ratio
      }
      w = clamp(w, 120, page.width)
      h = clamp(h, 80, page.height)

      const dropPoint = getStagePoint({ clientX, clientY }) ?? { x: page.width * 0.2, y: page.height * 0.2 }
      const x = clamp(dropPoint.x - w / 2, 0, page.width - w)
      const y = clamp(dropPoint.y - h / 2, 0, page.height - h)

      const newElement: PptImageElement = {
        id: crypto.randomUUID(),
        type: 'image',
        x,
        y,
        w,
        h,
        src,
        mime: mime || 'image/png'
      }

      updateActiveSlide(slide => ({ ...slide, elements: [...slide.elements, newElement] }))
      setSelectedElementId(newElement.id)
      setTool('select')
    },
    [getStagePoint, updateActiveSlide]
  )

  const handleViewportDragOver = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    if (!canInteract) return
    const types = Array.from(event.dataTransfer.types ?? [])
    if (!types.includes('Files')) return
    event.preventDefault()
  }, [canInteract])

  const handleViewportDrop = useCallback(async (event: React.DragEvent<HTMLDivElement>) => {
    if (!canInteract) return
    event.preventDefault()
    event.stopPropagation()

    const files = Array.from(event.dataTransfer.files ?? [])
    const imageFile = files.find(file => {
      if (file.type && file.type.startsWith('image/')) return true
      const name = file.name?.toLowerCase?.() ?? ''
      return /\.(png|jpe?g|gif|webp|bmp|svg)$/.test(name)
    })
    if (!imageFile) return

    await insertImageFromDrop(imageFile, event.clientX, event.clientY)
  }, [canInteract, insertImageFromDrop])

  const beginEditingText = useCallback((element: PptTextElement) => {
    editingTextOriginalRef.current = element.text ?? ''
    setEditingTextId(element.id)
    setTextDraft(element.text ?? '')
    requestAnimationFrame(() => {
      textAreaRef.current?.focus()
      textAreaRef.current?.select()
    })
  }, [])

  const commitTextEdit = useCallback((options?: { cancel?: boolean }) => {
    const cancel = options?.cancel ?? false
    const currentId = editingTextId
    if (!currentId || !activeSlide) return
    const element = activeSlide.elements.find(el => el.id === currentId)
    if (!element || element.type !== 'text') {
      setEditingTextId(null)
      return
    }
    if (!cancel) {
      const nextText = textDraft
      updateActiveSlide(slide => ({
        ...slide,
        elements: slide.elements.map(el => (el.id === currentId ? { ...(el as PptTextElement), text: nextText } : el))
      }))
    } else {
      const original = editingTextOriginalRef.current
      updateActiveSlide(slide => ({
        ...slide,
        elements: slide.elements.map(el => (el.id === currentId ? { ...(el as PptTextElement), text: original } : el))
      }))
    }
    setEditingTextId(null)
  }, [activeSlide, editingTextId, textDraft, updateActiveSlide])

  const setSelectionIds = useCallback((ids: string[], primaryId?: string | null) => {
    const deduped = ids.filter((id, index) => ids.indexOf(id) === index)
    setLayerSelectionIds(deduped)
    if (deduped.length === 0) {
      setSelectedElementId(null)
      return
    }
    const nextPrimary = primaryId && deduped.includes(primaryId) ? primaryId : deduped[0]
    setSelectedElementId(nextPrimary ?? deduped[0] ?? null)
  }, [])

  const toggleElementInSelection = useCallback((id: string, makePrimary = false) => {
    setLayerSelectionIds(prev => {
      const has = prev.includes(id)
      const next = has ? prev.filter(item => item !== id) : [...prev, id]
      setSelectedElementId(current => {
        if (next.length === 0) return null
        if (makePrimary && next.includes(id)) return id
        if (current && next.includes(current)) return current
        return next[0] ?? null
      })
      return next
    })
  }, [])

  const getSelectedElements = useCallback((): PptElement[] => {
    if (!activeSlide || selectedElementIds.length === 0) return []
    const selectedIdSet = new Set(selectedElementIds)
    return activeSlide.elements.filter(element => selectedIdSet.has(element.id))
  }, [activeSlide, selectedElementIds])

  const deleteSelectedElement = useCallback(() => {
    if (!activeSlide || selectedElementIds.length === 0) return
    const selectedIdSet = new Set(selectedElementIds)
    updateActiveSlide(slide => ({
      ...slide,
      elements: slide.elements.filter(el => !selectedIdSet.has(el.id))
    }))
    setLayerSelectionIds([])
    setSelectedElementId(null)
    setEditingTextId(null)
  }, [activeSlide, selectedElementIds, updateActiveSlide])

  const copySelectedElements = useCallback(() => {
    const selected = getSelectedElements()
    if (selected.length === 0) return
    elementClipboardRef.current = {
      elements: selected.map(item => cloneElementDeep(item)),
      sourceSlideId: activeSlide?.id ?? null,
      copiedAt: Date.now()
    }
    setClipboardRevision(prev => prev + 1)
  }, [activeSlide?.id, getSelectedElements])

  const cutSelectedElements = useCallback(() => {
    const selected = getSelectedElements()
    if (selected.length === 0) return
    elementClipboardRef.current = {
      elements: selected.map(item => cloneElementDeep(item)),
      sourceSlideId: activeSlide?.id ?? null,
      copiedAt: Date.now()
    }
    setClipboardRevision(prev => prev + 1)
    deleteSelectedElement()
  }, [activeSlide?.id, deleteSelectedElement, getSelectedElements])

  const pasteElementsFromClipboard = useCallback(() => {
    if (!activeSlide) return
    const payload = elementClipboardRef.current
    if (!payload || payload.elements.length === 0) return
    const page = deckRef.current?.deckData.page ?? DEFAULT_PAGE
    const copiedElements = payload.elements.map((element, index) => {
      const cloned = cloneElementDeep(element)
      cloned.id = crypto.randomUUID()
      const offsetStep = 20
      const dx = offsetStep + Math.floor(index / 4) * 8
      const dy = offsetStep + Math.floor(index / 4) * 8
      return shiftElementForPaste(cloned, { dx, dy, page })
    })
    updateActiveSlide(slide => ({
      ...slide,
      elements: [...slide.elements, ...copiedElements]
    }))
    setSelectionIds(copiedElements.map(element => element.id), copiedElements[copiedElements.length - 1]?.id ?? null)
    setTool('select')
  }, [activeSlide, setSelectionIds, updateActiveSlide])

  const duplicateSelectedElements = useCallback(() => {
    if (!activeSlide) return
    const selected = getSelectedElements()
    if (selected.length === 0) return
    const page = deckRef.current?.deckData.page ?? DEFAULT_PAGE
    const duplicated = selected.map((element, index) => {
      const cloned = cloneElementDeep(element)
      cloned.id = crypto.randomUUID()
      const dx = 24 + Math.floor(index / 4) * 8
      const dy = 24 + Math.floor(index / 4) * 8
      return shiftElementForPaste(cloned, { dx, dy, page })
    })
    updateActiveSlide(slide => ({
      ...slide,
      elements: [...slide.elements, ...duplicated]
    }))
    setSelectionIds(duplicated.map(element => element.id), duplicated[duplicated.length - 1]?.id ?? null)
    setTool('select')
  }, [activeSlide, getSelectedElements, setSelectionIds, updateActiveSlide])

  const reorderSelectedElements = useCallback((direction: 'forward' | 'backward' | 'front' | 'back') => {
    if (!activeSlide || selectedElementIds.length === 0) return
    const selectedIdSet = new Set(selectedElementIds)
    updateActiveSlide(slide => {
      const nextElements = reorderElementsBySelection(slide.elements, selectedIdSet, direction)
      if (nextElements.every((element, index) => slide.elements[index]?.id === element.id)) return slide
      return { ...slide, elements: nextElements }
    })
  }, [activeSlide, selectedElementIds, updateActiveSlide])

  // Keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!deckRef.current) return
      const isMod = event.metaKey || event.ctrlKey
      const key = event.key.toLowerCase()

      if (isGridOpen) {
        if (event.key === 'Escape') {
          setIsGridOpen(false)
          event.preventDefault()
        }
        return
      }

      if (isPresenting) {
        if (event.key === 'Escape') {
          if (document.fullscreenElement) {
            void document.exitFullscreen().catch(() => {})
          }
          event.preventDefault()
          return
        }
        const slideIds = (deckRef.current?.deckData.slides ?? []).map(s => s.id)
        if (slideIds.length === 0) return
        const currentId = selectedSlideId ?? slideIds[0]
        const index = Math.max(0, slideIds.indexOf(currentId))
        const nextByKey =
          event.key === 'ArrowRight' || event.key === 'PageDown' || event.key === ' ' ? 1 :
          event.key === 'ArrowLeft' || event.key === 'PageUp' ? -1 :
          0
        if (nextByKey !== 0) {
          const nextIndex = clamp(index + nextByKey, 0, slideIds.length - 1)
          const nextId = slideIds[nextIndex]
          if (nextId) setSelectedSlideId(nextId)
          setSelectedElementId(null)
          setEditingTextId(null)
          event.preventDefault()
        }
        return
      }

      if (editingTextId) return
      if (isEditableTarget(event.target)) return

      if (isMod && !event.altKey) {
        if (key === 'z') {
          if (event.shiftKey) {
            redoDeckChange()
          } else {
            undoDeckChange()
          }
          event.preventDefault()
          return
        }
        if (key === 'y') {
          redoDeckChange()
          event.preventDefault()
          return
        }
        if (key === 'c') {
          copySelectedElements()
          event.preventDefault()
          return
        }
        if (key === 'x') {
          cutSelectedElements()
          event.preventDefault()
          return
        }
        if (key === 'v') {
          pasteElementsFromClipboard()
          event.preventDefault()
          return
        }
        if (key === 'd') {
          duplicateSelectedElements()
          event.preventDefault()
          return
        }
        if (key === 'a' && activeSlide) {
          const ids = activeSlide.elements.map(element => element.id)
          setSelectionIds(ids, ids[ids.length - 1] ?? null)
          event.preventDefault()
          return
        }
      }

      if (event.key === 'Escape') {
        if (isLayerPanelOpen) {
          setIsLayerPanelOpen(false)
          event.preventDefault()
          return
        }
        if (tool !== 'select') {
          setTool('select')
          event.preventDefault()
          return
        }
        setLayerSelectionIds([])
        setSelectedElementId(null)
        return
      }

      if ((event.key === 'Backspace' || event.key === 'Delete') && selectedElementIds.length > 0) {
        deleteSelectedElement()
        event.preventDefault()
        return
      }

      if (!activeSlide || selectedElementIds.length === 0) return

      const step = event.shiftKey ? 10 : 1
      const moveKeys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']
      if (!moveKeys.includes(event.key)) return

      const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0
      const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0
      const page = deckRef.current?.deckData.page ?? DEFAULT_PAGE
      const selectedIdSet = new Set(selectedElementIds)
      updateActiveSlide(slide => ({
        ...slide,
        elements: slide.elements.map(element => (
          selectedIdSet.has(element.id)
            ? shiftElementForPaste(element, { dx, dy, page })
            : element
        ))
      }))
      event.preventDefault()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [
    activeSlide,
    copySelectedElements,
    cutSelectedElements,
    deleteSelectedElement,
    duplicateSelectedElements,
    editingTextId,
    isGridOpen,
    isLayerPanelOpen,
    isPresenting,
    pasteElementsFromClipboard,
    redoDeckChange,
    selectedElementIds,
    selectedSlideId,
    setSelectionIds,
    tool,
    undoDeckChange,
    updateActiveSlide
  ])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const isMod = event.metaKey || event.ctrlKey
      if (!isMod || event.altKey || event.shiftKey) return
      if (editingTextId) return
      if (isEditableTarget(event.target)) return
      if (event.key !== ']' && event.key !== '[') return
      if (!activeSlide || selectedElementIds.length === 0) return
      if (event.key === ']') {
        reorderSelectedElements('forward')
      } else {
        reorderSelectedElements('backward')
      }
      event.preventDefault()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [
    activeSlide,
    editingTextId,
    reorderSelectedElements,
    selectedElementIds
  ])

  const handleStagePointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (!activeSlide || !deckData) return
      if (isPresenting || isGridOpen) return
      const point = getStagePoint(event)
      if (!point) return
      setShapeMenuOpen(false)
      setOpenPopover(null)
      setIsBackgroundSelected(false)

      const page = deckData.page ?? DEFAULT_PAGE

      if (editingTextId) {
        commitTextEdit()
        setLayerSelectionIds([])
        setSelectedElementId(null)
        return
      }

      if (tool === 'pen') {
        const startX = clamp(point.x, 0, page.width)
        const startY = clamp(point.y, 0, page.height)
        const pen: PptPenElement = {
          id: crypto.randomUUID(),
          type: 'pen',
          points: [{ x: startX, y: startY }],
          stroke: '#EF4444',
          strokeWidth: 4
        }
        updateActiveSlide(slide => ({ ...slide, elements: [...slide.elements, pen] }), { persist: false })
        setSelectedElementId(pen.id)
        interactionRef.current = {
          type: 'pen-draw',
          elementId: pen.id,
          startX,
          startY,
          lastX: startX,
          lastY: startY
        }
        ;(event.currentTarget as Element).setPointerCapture?.(event.pointerId)
        return
      }

      // Clicking blank stage deselects.
      if (tool === 'select') {
        setLayerSelectionIds([])
        setSelectedElementId(null)
        setIsBackgroundSelected(true)
        return
      }

      if (tool === 'text') {
        const el: PptTextElement = {
          ...getDefaultText(),
          x: clamp(point.x, 0, page.width - 220),
          y: clamp(point.y, 0, page.height - 80)
        }
        updateActiveSlide(slide => ({ ...slide, elements: [...slide.elements, el] }))
        setSelectedElementId(el.id)
        setTool('select')
        window.setTimeout(() => {
          const current = deckRef.current
          const slide = current?.deckData.slides.find(s => s.id === activeSlide.id)
          const created = slide?.elements.find(e => e.id === el.id)
          if (created && created.type === 'text') beginEditingText(created as PptTextElement)
        }, 0)
        return
      }

      if (tool === 'rect' || tool === 'ellipse' || tool === 'triangle') {
        const shape: PptShapeElement = {
          ...getDefaultShape(tool),
          x: clamp(point.x, 0, page.width - 120),
          y: clamp(point.y, 0, page.height - 80)
        }
        updateActiveSlide(slide => ({ ...slide, elements: [...slide.elements, shape] }))
        setSelectedElementId(shape.id)
        setTool('select')
        return
      }

      if (tool === 'table') {
        const table: PptTableElement = {
          ...getDefaultTable(),
          x: clamp(point.x, 0, page.width - 180),
          y: clamp(point.y, 0, page.height - 120)
        }
        updateActiveSlide(slide => ({ ...slide, elements: [...slide.elements, table] }))
        setSelectedElementId(table.id)
        setTool('select')
        return
      }

      if (tool === 'line' || tool === 'arrow') {
        const line: PptLineElement = {
          ...getDefaultLine(tool),
          x1: clamp(point.x, 0, page.width),
          y1: clamp(point.y, 0, page.height),
          x2: clamp(point.x, 0, page.width),
          y2: clamp(point.y, 0, page.height)
        }
        updateActiveSlide(slide => ({ ...slide, elements: [...slide.elements, line] }), { persist: false })
        setSelectedElementId(line.id)
        interactionRef.current = {
          type: 'line-end',
          elementId: line.id,
          end: 'end',
          startX: point.x,
          startY: point.y,
          origin: { x1: line.x1, y1: line.y1, x2: line.x2, y2: line.y2 }
        }
        ;(event.target as Element).setPointerCapture?.(event.pointerId)
        setTool('select')
      }
    },
    [activeSlide, beginEditingText, commitTextEdit, deckData, editingTextId, getStagePoint, isGridOpen, isPresenting, tool, updateActiveSlide]
  )

  const handleViewportPointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (isPresenting || isGridOpen) return
      const stage = stageRef.current
      if (stage && stage.contains(event.target as Node)) return
      if (topOverlayRef.current && topOverlayRef.current.contains(event.target as Node)) return
      if (bottomBarRef.current && bottomBarRef.current.contains(event.target as Node)) return
      if (layerPanelRef.current && layerPanelRef.current.contains(event.target as Node)) return
      if (editingTextIdRef.current) {
        commitTextEdit()
      }
      setOpenPopover(null)
      setShapeMenuOpen(false)
      setLayerSelectionIds([])
      setSelectedElementId(null)
      setIsBackgroundSelected(false)
    },
    [commitTextEdit, isGridOpen, isPresenting]
  )

  const handleElementPointerDown = useCallback(
    (event: React.PointerEvent, element: PptElement) => {
      if (isPresenting || isGridOpen) return
      if (editingTextId) {
        commitTextEdit()
      }
      event.stopPropagation()
      const point = getStagePoint(event)
      if (!point) return
      setShapeMenuOpen(false)
      setOpenPopover(null)
      setIsBackgroundSelected(false)
      setTool('select')

      const isMultiSelectToggle = event.shiftKey || event.metaKey || event.ctrlKey
      if (isMultiSelectToggle) {
        toggleElementInSelection(element.id, true)
        return
      }

      setSelectionIds([element.id], element.id)

      if (isBoxElement(element)) {
        if (element.locked) return
        interactionRef.current = {
          type: 'move',
          elementId: element.id,
          startX: point.x,
          startY: point.y,
          origin: { x: element.x, y: element.y }
        }
        ;(event.currentTarget as Element).setPointerCapture?.(event.pointerId)
        return
      }

      if (isLineElement(element)) {
        interactionRef.current = {
          type: 'line-move',
          elementId: element.id,
          startX: point.x,
          startY: point.y,
          origin: { x1: element.x1, y1: element.y1, x2: element.x2, y2: element.y2 }
        }
        ;(event.currentTarget as Element).setPointerCapture?.(event.pointerId)
        return
      }

      if (isPenElement(element)) {
        interactionRef.current = {
          type: 'pen-move',
          elementId: element.id,
          startX: point.x,
          startY: point.y,
          origin: { points: element.points.map(p => ({ x: p.x, y: p.y })) }
        }
        ;(event.currentTarget as Element).setPointerCapture?.(event.pointerId)
      }
    },
    [commitTextEdit, editingTextId, getStagePoint, isGridOpen, isPresenting, setSelectionIds, toggleElementInSelection]
  )

  const handleResizePointerDown = useCallback(
    (event: React.PointerEvent, handle: ResizeHandle, element: PptElement) => {
      if (!isBoxElement(element)) return
      if (isPresenting || isGridOpen) return
      event.stopPropagation()
      const point = getStagePoint(event)
      if (!point) return
      interactionRef.current = {
        type: 'resize',
        elementId: element.id,
        handle,
        startX: point.x,
        startY: point.y,
        origin: { x: element.x, y: element.y, w: element.w, h: element.h }
      }
      ;(event.currentTarget as Element).setPointerCapture?.(event.pointerId)
    },
    [getStagePoint, isGridOpen, isPresenting]
  )

  const handleLineEndpointPointerDown = useCallback(
    (event: React.PointerEvent, element: PptLineElement, end: 'start' | 'end') => {
      if (isPresenting || isGridOpen) return
      event.stopPropagation()
      const point = getStagePoint(event)
      if (!point) return
      interactionRef.current = {
        type: 'line-end',
        elementId: element.id,
        end,
        startX: point.x,
        startY: point.y,
        origin: { x1: element.x1, y1: element.y1, x2: element.x2, y2: element.y2 }
      }
      ;(event.currentTarget as Element).setPointerCapture?.(event.pointerId)
    },
    [getStagePoint, isGridOpen, isPresenting]
  )

  const computeSnappedBoxPosition = useCallback((params: {
    x: number
    y: number
    w: number
    h: number
    elementId: string
    elements: PptElement[]
    page: { width: number; height: number }
    threshold?: number
  }) => {
    const threshold = params.threshold ?? 6
    const w = Math.max(1, params.w)
    const h = Math.max(1, params.h)

    const moving = {
      left: params.x,
      right: params.x + w,
      cx: params.x + w / 2,
      top: params.y,
      bottom: params.y + h,
      cy: params.y + h / 2
    }

    const targetsX: number[] = [0, params.page.width / 2, params.page.width]
    const targetsY: number[] = [0, params.page.height / 2, params.page.height]

    for (const el of params.elements) {
      if (el.id === params.elementId) continue
      if (!isBoxElement(el)) continue
      const left = el.x
      const top = el.y
      const right = el.x + el.w
      const bottom = el.y + el.h
      targetsX.push(left, left + el.w / 2, right)
      targetsY.push(top, top + el.h / 2, bottom)
    }

    const snapAxis = (
      anchors: number[],
      targets: number[]
    ): { delta: number; guide: number | null } => {
      let bestAbs = threshold + 1
      let bestDelta = 0
      let bestGuide: number | null = null

      for (const target of targets) {
        for (const anchor of anchors) {
          const delta = target - anchor
          const abs = Math.abs(delta)
          if (abs < bestAbs) {
            bestAbs = abs
            bestDelta = delta
            bestGuide = target
          }
        }
      }

      if (bestAbs <= threshold && bestGuide != null) {
        return { delta: bestDelta, guide: bestGuide }
      }
      return { delta: 0, guide: null }
    }

    const snapX = snapAxis([moving.left, moving.cx, moving.right], targetsX)
    const snapY = snapAxis([moving.top, moving.cy, moving.bottom], targetsY)

    const nextX = clamp(params.x + snapX.delta, 0, params.page.width - w)
    const nextY = clamp(params.y + snapY.delta, 0, params.page.height - h)

    return {
      x: nextX,
      y: nextY,
      guideX: snapX.guide != null ? clamp(snapX.guide, 0, params.page.width) : null,
      guideY: snapY.guide != null ? clamp(snapY.guide, 0, params.page.height) : null
    }
  }, [])

  const handleStagePointerMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const interaction = interactionRef.current
      if (!interaction || !activeSlide || !deckData) return
      if (isPresenting || isGridOpen) return
      const point = getStagePoint(event)
      if (!point) return
      const page = deckData.page ?? DEFAULT_PAGE
      const dx = point.x - interaction.startX
      const dy = point.y - interaction.startY

      if (interaction.type === 'move') {
        const current = deckRef.current
        const slide = current?.deckData.slides.find(s => s.id === activeSlide.id)
        const movingEl = slide?.elements.find(el => el.id === interaction.elementId)
        if (!slide || !movingEl || !isBoxElement(movingEl)) return

        const rawX = clamp(interaction.origin.x + dx, 0, page.width - movingEl.w)
        const rawY = clamp(interaction.origin.y + dy, 0, page.height - movingEl.h)

        const snapped = event.altKey
          ? { x: rawX, y: rawY, guideX: null, guideY: null }
          : computeSnappedBoxPosition({
              x: rawX,
              y: rawY,
              w: movingEl.w,
              h: movingEl.h,
              elementId: movingEl.id,
              elements: slide.elements,
              page
            })

        setSnapGuides({ x: snapped.guideX, y: snapped.guideY })
        setPositionHint({ x: Math.round(snapped.x), y: Math.round(snapped.y) })

        updateActiveSlide(slideState => ({
          ...slideState,
          elements: slideState.elements.map(el => {
            if (el.id !== interaction.elementId) return el
            if (!isBoxElement(el)) return el
            return { ...el, x: snapped.x, y: snapped.y }
          })
        }), { persist: false })
        return
      }

      if (interaction.type === 'resize') {
        setSnapGuides({ x: null, y: null })
        setPositionHint(null)
        updateActiveSlide(slide => ({
          ...slide,
          elements: slide.elements.map(el => {
            if (el.id !== interaction.elementId) return el
            if (!isBoxElement(el)) return el

            const origin = interaction.origin
            let x = origin.x
            let y = origin.y
            let w = origin.w
            let h = origin.h

            if (interaction.handle === 'nw') {
              x = origin.x + dx
              y = origin.y + dy
              w = origin.w - dx
              h = origin.h - dy
            } else if (interaction.handle === 'ne') {
              y = origin.y + dy
              w = origin.w + dx
              h = origin.h - dy
            } else if (interaction.handle === 'sw') {
              x = origin.x + dx
              w = origin.w - dx
              h = origin.h + dy
            } else if (interaction.handle === 'se') {
              w = origin.w + dx
              h = origin.h + dy
            }

            const minW = MIN_BOX_SIZE
            const minH = MIN_BOX_SIZE

            if (w < minW) {
              const delta = minW - w
              w = minW
              if (interaction.handle === 'nw' || interaction.handle === 'sw') x -= delta
            }
            if (h < minH) {
              const delta = minH - h
              h = minH
              if (interaction.handle === 'nw' || interaction.handle === 'ne') y -= delta
            }

            x = clamp(x, 0, page.width - w)
            y = clamp(y, 0, page.height - h)
            return { ...el, x, y, w, h }
          })
        }), { persist: false })
        return
      }

      if (interaction.type === 'line-move') {
        setSnapGuides({ x: null, y: null })
        setPositionHint(null)
        updateActiveSlide(slide => ({
          ...slide,
          elements: slide.elements.map(el => {
            if (el.id !== interaction.elementId) return el
            if (!isLineElement(el)) return el
            const nx1 = clamp(interaction.origin.x1 + dx, 0, page.width)
            const ny1 = clamp(interaction.origin.y1 + dy, 0, page.height)
            const nx2 = clamp(interaction.origin.x2 + dx, 0, page.width)
            const ny2 = clamp(interaction.origin.y2 + dy, 0, page.height)
            return { ...el, x1: nx1, y1: ny1, x2: nx2, y2: ny2 }
          })
        }), { persist: false })
        return
      }

      if (interaction.type === 'line-end') {
        setSnapGuides({ x: null, y: null })
        setPositionHint(null)
        updateActiveSlide(slide => ({
          ...slide,
          elements: slide.elements.map(el => {
            if (el.id !== interaction.elementId) return el
            if (!isLineElement(el)) return el
            const origin = interaction.origin
            if (interaction.end === 'start') {
              return {
                ...el,
                x1: clamp(origin.x1 + dx, 0, page.width),
                y1: clamp(origin.y1 + dy, 0, page.height)
              }
            }
            return {
              ...el,
              x2: clamp(origin.x2 + dx, 0, page.width),
              y2: clamp(origin.y2 + dy, 0, page.height)
            }
          })
        }), { persist: false })
        return
      }

      if (interaction.type === 'pen-draw') {
        setSnapGuides({ x: null, y: null })
        setPositionHint(null)
        const dist = Math.hypot(point.x - interaction.lastX, point.y - interaction.lastY)
        if (dist < 2) return
        interaction.lastX = point.x
        interaction.lastY = point.y
        const nextPoint = { x: clamp(point.x, 0, page.width), y: clamp(point.y, 0, page.height) }
        updateActiveSlide(slide => ({
          ...slide,
          elements: slide.elements.map(el =>
            el.id === interaction.elementId && isPenElement(el)
              ? { ...el, points: [...el.points, nextPoint] }
              : el
          )
        }), { persist: false })
        return
      }

      if (interaction.type === 'pen-move') {
        setSnapGuides({ x: null, y: null })
        setPositionHint(null)
        const originPoints = interaction.origin.points
        let minX = Infinity
        let minY = Infinity
        let maxX = -Infinity
        let maxY = -Infinity
        for (const p of originPoints) {
          minX = Math.min(minX, p.x)
          minY = Math.min(minY, p.y)
          maxX = Math.max(maxX, p.x)
          maxY = Math.max(maxY, p.y)
        }
        const safeMinX = Number.isFinite(minX) ? minX : 0
        const safeMinY = Number.isFinite(minY) ? minY : 0
        const safeMaxX = Number.isFinite(maxX) ? maxX : 0
        const safeMaxY = Number.isFinite(maxY) ? maxY : 0
        const clampedDx = clamp(dx, -safeMinX, page.width - safeMaxX)
        const clampedDy = clamp(dy, -safeMinY, page.height - safeMaxY)
        updateActiveSlide(slide => ({
          ...slide,
          elements: slide.elements.map(el =>
            el.id === interaction.elementId && isPenElement(el)
              ? {
                  ...el,
                  points: originPoints.map(p => ({ x: p.x + clampedDx, y: p.y + clampedDy }))
                }
              : el
          )
        }), { persist: false })
        return
      }
    },
    [activeSlide, deckData, getStagePoint, isGridOpen, isPresenting, updateActiveSlide]
  )

  const handleStagePointerUp = useCallback(() => {
    const interaction = interactionRef.current
    interactionRef.current = null
    setSnapGuides({ x: null, y: null })
    setPositionHint(null)
    if (!interaction) return
    if (interaction.type === 'pen-draw') {
      updateActiveSlide(slide => {
        const el = slide.elements.find(e => e.id === interaction.elementId)
        if (el && isPenElement(el) && el.points.length < 2) {
          return { ...slide, elements: slide.elements.filter(e => e.id !== interaction.elementId) }
        }
        return slide
      }, { persist: false })
    }
    finalizeTransientCommit()
  }, [finalizeTransientCommit, updateActiveSlide])

  const renderElement = (element: PptElement, options: { thumbnail?: boolean } = {}) => {
    const isSelected = selectedElementIdSet.has(element.id) && !options.thumbnail
    const commonProps = !options.thumbnail
      ? {
          onPointerDown: (event: React.PointerEvent) => handleElementPointerDown(event, element)
        }
      : {}

    if (isBoxElement(element)) {
      const style: React.CSSProperties = {
        left: element.x,
        top: element.y,
        width: element.w,
        height: element.h,
        opacity: element.opacity ?? 1
      }

      if (element.type === 'image') {
        const image = element as PptImageElement
        return (
          <div
            key={element.id}
            className={`ppt-el ppt-el-image ${isSelected ? 'selected' : ''}`}
            style={style}
            {...commonProps}
          >
            <img className="ppt-el-image-img" src={image.src} draggable={false} />
          </div>
        )
      }

      if (element.type === 'embed') {
        const embed = element as PptEmbedElement
        return (
          <div
            key={element.id}
            className={`ppt-el ppt-el-embed ${isSelected ? 'selected' : ''}`}
            style={style}
            {...commonProps}
          >
            {embed.thumbnail ? (
              <img className="ppt-el-embed-cover" src={embed.thumbnail} draggable={false} />
            ) : (
              <div className="ppt-el-embed-fallback">
                <div className="ppt-el-embed-fallback-title">{embed.provider === 'youtube' ? 'YouTube' : 'Bilibili'}</div>
              </div>
            )}
            <div className="ppt-el-embed-overlay">
              <MonitorPlay size={18} />
              <span>{embed.title ?? (embed.provider === 'youtube' ? 'YouTube Video' : 'Bilibili Video')}</span>
            </div>
          </div>
        )
      }

      if (element.type === 'rect' || element.type === 'ellipse') {
        const shape = element as PptShapeElement
        return (
          <div
            key={element.id}
            className={`ppt-el ppt-el-shape ${element.type} ${isSelected ? 'selected' : ''}`}
            style={{
              ...style,
              background: shape.fill ?? 'rgba(0,0,0,0.08)',
              borderColor: shape.stroke ?? '#111827',
              borderWidth: shape.strokeWidth ?? 2
            }}
            {...commonProps}
          />
        )
      }

      if (element.type === 'triangle') {
        const shape = element as PptShapeElement
        const w = Math.max(1, shape.w)
        const h = Math.max(1, shape.h)
        return (
          <svg
            key={element.id}
            className={`ppt-el ppt-el-triangle ${isSelected ? 'selected' : ''}`}
            style={style}
            viewBox={`0 0 ${w} ${h}`}
            overflow="visible"
            {...commonProps}
          >
            <polygon
              points={`${w / 2},0 0,${h} ${w},${h}`}
              fill={shape.fill ?? 'rgba(0,0,0,0.08)'}
              stroke={shape.stroke ?? '#111827'}
              strokeWidth={shape.strokeWidth ?? 2}
              strokeLinejoin="round"
            />
          </svg>
        )
      }

      if (element.type === 'table') {
        const table = element as PptTableElement
        const rows = clamp(Math.round(table.rows ?? 3), 1, 24)
        const cols = clamp(Math.round(table.cols ?? 4), 1, 24)
        const w = Math.max(1, table.w)
        const h = Math.max(1, table.h)
        const stroke = table.stroke ?? '#111827'
        const strokeWidth = table.strokeWidth ?? 2
        const fillRaw = table.fill ?? 'transparent'
        const fill = fillRaw === 'transparent' ? 'rgba(0,0,0,0.001)' : fillRaw
        const cellW = w / cols
        const cellH = h / rows
        return (
          <svg
            key={element.id}
            className={`ppt-el ppt-el-table ${isSelected ? 'selected' : ''}`}
            style={style}
            viewBox={`0 0 ${w} ${h}`}
            overflow="visible"
            pointerEvents="all"
            {...commonProps}
          >
            <rect x={0} y={0} width={w} height={h} fill={fill} stroke={stroke} strokeWidth={strokeWidth} />
            {Array.from({ length: cols - 1 }).map((_, idx) => {
              const x = Math.round((idx + 1) * cellW)
              return <line key={`c-${idx}`} x1={x} y1={0} x2={x} y2={h} stroke={stroke} strokeWidth={strokeWidth} />
            })}
            {Array.from({ length: rows - 1 }).map((_, idx) => {
              const y = Math.round((idx + 1) * cellH)
              return <line key={`r-${idx}`} x1={0} y1={y} x2={w} y2={y} stroke={stroke} strokeWidth={strokeWidth} />
            })}
          </svg>
        )
      }

      if (element.type !== 'text') return null

      const text = element as PptTextElement
      const align: PptTextAlign = text.align ?? 'left'
      return (
        <div
          key={element.id}
          className={`ppt-el ppt-el-text ${isSelected ? 'selected' : ''}`}
          style={{
            ...style,
            fontSize: text.fontSize ?? 28,
            fontFamily: text.fontFamily ?? 'Inter',
            color: text.color ?? '#111827',
            fontWeight: text.bold ? 700 : 400,
            fontStyle: text.italic ? 'italic' : 'normal',
            textAlign: align,
            textTransform: text.uppercase ? 'uppercase' : 'none',
            backgroundColor: text.backgroundColor ?? 'transparent',
            borderStyle: 'solid',
            borderColor: text.strokeColor ?? 'transparent',
            borderWidth: clamp(Math.round(text.strokeWidth ?? 0), 0, 12)
          }}
          onDoubleClick={event => {
            if (options.thumbnail) return
            event.stopPropagation()
            setSelectedElementId(text.id)
            beginEditingText(text)
          }}
          {...commonProps}
        >
          {text.text}
        </div>
      )
    }

    if (isLineElement(element)) {
      const line = element as PptLineElement
      const minX = Math.min(line.x1, line.x2)
      const minY = Math.min(line.y1, line.y2)
      const maxX = Math.max(line.x1, line.x2)
      const maxY = Math.max(line.y1, line.y2)
      const stroke = line.stroke ?? '#111827'
      const strokeWidth = line.strokeWidth ?? 4
      const pad = Math.max(6, strokeWidth * 0.7)
      const boxW = Math.max(1, maxX - minX)
      const boxH = Math.max(1, maxY - minY)
      const x1 = line.x1 - minX + pad
      const y1 = line.y1 - minY + pad
      const x2 = line.x2 - minX + pad
      const y2 = line.y2 - minY + pad

      const markerId = `ppt-arrow-${element.id}`
      return (
        <svg
          key={element.id}
          className={`ppt-el ppt-el-line ${isSelected ? 'selected' : ''}`}
          style={{
            left: minX - pad,
            top: minY - pad,
            width: boxW + pad * 2,
            height: boxH + pad * 2,
            opacity: line.opacity ?? 1
          }}
          viewBox={`0 0 ${boxW + pad * 2} ${boxH + pad * 2}`}
          {...commonProps}
        >
          {line.type === 'arrow' && (
            <defs>
              <marker
                id={markerId}
                markerWidth="10"
                markerHeight="10"
                refX="9"
                refY="3"
                orient="auto"
                markerUnits="strokeWidth"
              >
                <path d="M0,0 L9,3 L0,6 z" fill={stroke} />
              </marker>
            </defs>
          )}
          <line
            x1={x1}
            y1={y1}
            x2={x2}
            y2={y2}
            stroke={stroke}
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            markerEnd={line.type === 'arrow' ? `url(#${markerId})` : undefined}
          />
        </svg>
      )
    }

    if (isPenElement(element)) {
      const pen = element as PptPenElement
      const points = pen.points ?? []
      if (points.length === 0) return null
      const stroke = pen.stroke ?? '#EF4444'
      const strokeWidth = pen.strokeWidth ?? 4
      let minX = Infinity
      let minY = Infinity
      let maxX = -Infinity
      let maxY = -Infinity
      for (const p of points) {
        minX = Math.min(minX, p.x)
        minY = Math.min(minY, p.y)
        maxX = Math.max(maxX, p.x)
        maxY = Math.max(maxY, p.y)
      }
      const pad = Math.max(10, strokeWidth * 1.4)
      const left = minX - pad
      const top = minY - pad
      const w = Math.max(1, maxX - minX + pad * 2)
      const h = Math.max(1, maxY - minY + pad * 2)
      const d = points
        .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x - left} ${p.y - top}`)
        .join(' ')
      return (
        <svg
          key={element.id}
          className={`ppt-el ppt-el-pen ${isSelected ? 'selected' : ''}`}
          style={{ left, top, width: w, height: h, opacity: pen.opacity ?? 1 }}
          viewBox={`0 0 ${w} ${h}`}
          {...commonProps}
        >
          <path d={d} fill="none" stroke={stroke} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )
    }

    return null
  }

  const selectedElement = selectedElementIds.length === 1 ? findSelectedElement() : null

  const selectedBox = selectedElement && isBoxElement(selectedElement) ? selectedElement : null
  const selectedLine = selectedElement && isLineElement(selectedElement) ? selectedElement : null
  const selectedPen = selectedElement && isPenElement(selectedElement) ? selectedElement : null

  const renderSnapOverlays = () => {
    if (editingTextId) return null
    if (!snapGuides.x && !snapGuides.y && !positionHint) return null
    const hintTarget = selectedBox
    const hintX = hintTarget ? hintTarget.x + hintTarget.w / 2 : 0
    const hintY = hintTarget ? clamp(hintTarget.y - 34, 10, page.height - 10) : 0
    return (
      <>
        {snapGuides.x != null && <div className="ppt-guide-line vertical" style={{ left: snapGuides.x }} />}
        {snapGuides.y != null && <div className="ppt-guide-line horizontal" style={{ top: snapGuides.y }} />}
        {positionHint && hintTarget && (
          <div className="ppt-position-hint" style={{ left: hintX, top: hintY }}>
            {positionHint.x}, {positionHint.y}
          </div>
        )}
      </>
    )
  }

  const renderSelectionOverlays = () => {
    if (editingTextId) return null

    if (selectedBox) {
      const x = selectedBox.x
      const y = selectedBox.y
      const w = selectedBox.w
      const h = selectedBox.h
      return (
        <>
          <div
            className="ppt-selection-box"
            style={{ left: x, top: y, width: w, height: h }}
          />
          {(['nw', 'ne', 'sw', 'se'] as ResizeHandle[]).map(handle => {
            const left = handle.includes('w') ? x - 6 : x + w - 6
            const top = handle.includes('n') ? y - 6 : y + h - 6
            return (
              <div
                key={handle}
                className={`ppt-resize-handle ${handle}`}
                style={{ left, top }}
                onPointerDown={event => handleResizePointerDown(event, handle, selectedBox)}
              />
            )
          })}
        </>
      )
    }

    if (selectedLine) {
      const strokeWidth = selectedLine.strokeWidth ?? 4
      const handleSize = Math.max(10, strokeWidth * 2)
      const offset = handleSize / 2
      return (
        <>
          <div
            className="ppt-line-handle"
            style={{
              left: selectedLine.x1 - offset,
              top: selectedLine.y1 - offset,
              width: handleSize,
              height: handleSize
            }}
            onPointerDown={event => handleLineEndpointPointerDown(event, selectedLine, 'start')}
          />
          <div
            className="ppt-line-handle"
            style={{
              left: selectedLine.x2 - offset,
              top: selectedLine.y2 - offset,
              width: handleSize,
              height: handleSize
            }}
            onPointerDown={event => handleLineEndpointPointerDown(event, selectedLine, 'end')}
          />
        </>
      )
    }

    if (selectedPen) {
      const points = selectedPen.points ?? []
      if (points.length === 0) return null
      const strokeWidth = selectedPen.strokeWidth ?? 4
      let minX = Infinity
      let minY = Infinity
      let maxX = -Infinity
      let maxY = -Infinity
      for (const p of points) {
        minX = Math.min(minX, p.x)
        minY = Math.min(minY, p.y)
        maxX = Math.max(maxX, p.x)
        maxY = Math.max(maxY, p.y)
      }
      const pad = Math.max(10, strokeWidth * 1.4)
      return (
        <div
          className="ppt-selection-box"
          style={{
            left: minX - pad,
            top: minY - pad,
            width: maxX - minX + pad * 2,
            height: maxY - minY + pad * 2
          }}
        />
      )
    }

    return null
  }

  const activeTextElement =
    editingTextId && activeSlide
      ? (activeSlide.elements.find(el => el.id === editingTextId) as PptTextElement | undefined)
      : undefined

  const renderTextEditorOverlay = () => {
    if (!activeTextElement || !isBoxElement(activeTextElement) || activeTextElement.type !== 'text') return null
    return (
      <textarea
        ref={textAreaRef}
        className="ppt-text-editor"
        style={{
          left: activeTextElement.x,
          top: activeTextElement.y,
          width: activeTextElement.w,
          height: activeTextElement.h,
          fontSize: activeTextElement.fontSize ?? 28,
          fontFamily: activeTextElement.fontFamily ?? 'Inter',
          color: activeTextElement.color ?? '#111827',
          opacity: activeTextElement.opacity ?? 1,
          fontWeight: activeTextElement.bold ? 700 : 400,
          fontStyle: activeTextElement.italic ? 'italic' : 'normal',
          textAlign: (activeTextElement.align ?? 'left') as any,
          textTransform: activeTextElement.uppercase ? 'uppercase' : 'none',
          backgroundColor: activeTextElement.backgroundColor ?? 'transparent',
          borderStyle: 'solid',
          borderColor: activeTextElement.strokeColor ?? 'transparent',
          borderWidth: clamp(Math.round(activeTextElement.strokeWidth ?? 0), 0, 12)
        }}
        value={textDraft}
        onChange={event => {
          const nextValue = event.target.value
          setTextDraft(nextValue)
          const id = editingTextId
          if (!id) return
          updateActiveSlide(slide => ({
            ...slide,
            elements: slide.elements.map(el => (el.id === id ? { ...(el as PptTextElement), text: nextValue } : el))
          }), { persist: false })
        }}
        onBlur={() => commitTextEdit()}
        onKeyDown={event => {
          if (event.key === 'Escape') {
            event.preventDefault()
            commitTextEdit({ cancel: true })
          }
          if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
            event.preventDefault()
            commitTextEdit()
          }
        }}
      />
    )
  }

  const inspectorElement = (editingTextId && activeTextElement) ? (activeTextElement as PptElement) : selectedElement

  const patchElementById = useCallback(
    (elementId: string, updater: (el: PptElement) => PptElement) => {
      updateActiveSlide(slide => ({
        ...slide,
        elements: slide.elements.map(el => (el.id === elementId ? updater(el) : el))
      }))
    },
    [updateActiveSlide]
  )

  const toColorInputValue = (value: string | undefined, fallback: string) => {
    const raw = (value ?? '').trim()
    if (/^#[0-9a-fA-F]{6}$/.test(raw)) return raw
    if (/^#[0-9a-fA-F]{3}$/.test(raw)) {
      const r = raw[1]
      const g = raw[2]
      const b = raw[3]
      return `#${r}${r}${g}${g}${b}${b}`
    }
    return fallback
  }

  const rememberCustomColor = useCallback((value: string) => {
    const normalized = toColorInputValue(value, '#000000').toUpperCase()
    setCustomColors(prev => {
      const deduped = prev.filter(color => color.toUpperCase() !== normalized)
      return [normalized, ...deduped].slice(0, 12)
    })
  }, [])

  const applyListFormatting = useCallback((raw: string, style: 'dash' | 'number' | 'none') => {
    const lines = (raw ?? '').split('\n')
    const stripped = lines.map(line => line.replace(/^(\s*(?:[-•–]|\d+\.)\s+)/, ''))
    if (style === 'none') return stripped.join('\n')
    if (style === 'dash') {
      return stripped.map(line => (line.trim().length ? `- ${line}` : line)).join('\n')
    }
    let n = 1
    return stripped.map(line => (line.trim().length ? `${n++}. ${line}` : line)).join('\n')
  }, [])

  const renderFontPopover = (params: { value: string; onSelect: (value: string) => void; detached?: boolean }) => {
    const popoverClass = `ppt-popover ppt-font-popover${params.detached ? ' detached' : ''}`
    const groups = TEXT_FONT_OPTIONS.reduce<Record<string, FontOption[]>>((acc, option) => {
      acc[option.group] = acc[option.group] ? [...acc[option.group], option] : [option]
      return acc
    }, {})

    return (
      <div className={popoverClass} role="dialog" aria-label="Font options">
        {Object.entries(groups).map(([group, options]) => (
          <div key={group} className="ppt-popover-section">
            <div className="ppt-popover-title">{group}</div>
            <div className="ppt-font-options">
              {options.map(option => (
                <button
                  key={option.value}
                  type="button"
                  className={`ppt-font-option ${params.value === option.value ? 'active' : ''}`}
                  style={{ fontFamily: option.value }}
                  onClick={() => {
                    params.onSelect(option.value)
                    setOpenPopover(null)
                  }}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    )
  }

  const renderColorPopover = (params: {
    value: string
    onSelect: (value: string) => void
    label: string
    detached?: boolean
    onClear?: () => void
    clearLabel?: string
  }) => {
    const normalized = toColorInputValue(params.value, '#111827')
    const popoverClass = `ppt-popover ppt-color-popover${params.detached ? ' detached' : ''}`
    return (
      <div className={popoverClass} role="dialog" aria-label={params.label}>
        <div className="ppt-popover-title">Default solid colours</div>
        <div className="ppt-color-grid">
          {DEFAULT_SOLID_COLORS.map(color => (
            <button
              key={color}
              type="button"
              className={`ppt-color-swatch ${normalized.toUpperCase() === color ? 'active' : ''}`}
              style={{ backgroundColor: color }}
              onClick={() => {
                params.onSelect(color)
                setOpenPopover(null)
              }}
              aria-label={`Color ${color}`}
            />
          ))}
        </div>

        <div className="ppt-popover-divider" />

        <div className="ppt-popover-title">Custom</div>
        <div className="ppt-color-custom-row">
          <input
            className="ppt-color-input"
            type="color"
            value={normalized}
            onChange={event => {
              const next = event.target.value.toUpperCase()
              params.onSelect(next)
              if (!DEFAULT_SOLID_COLORS.includes(next)) {
                rememberCustomColor(next)
              }
            }}
            disabled={!canInteract}
            aria-label="Custom color"
          />
          <div className="ppt-color-hex">{normalized.toUpperCase()}</div>
        </div>

        {customColors.length > 0 && (
          <div className="ppt-color-grid custom">
            {customColors.map(color => (
              <button
                key={color}
                type="button"
                className={`ppt-color-swatch ${normalized.toUpperCase() === color.toUpperCase() ? 'active' : ''}`}
                style={{ backgroundColor: color }}
                onClick={() => {
                  rememberCustomColor(color)
                  params.onSelect(color)
                  setOpenPopover(null)
                }}
                aria-label={`Custom color ${color}`}
              />
            ))}
          </div>
        )}

        {params.onClear && (
          <button
            type="button"
            className="ppt-mini-option wide muted"
            onClick={() => {
              params.onClear?.()
              setOpenPopover(null)
            }}
          >
            <span className="ppt-mini-option-label">{params.clearLabel ?? 'Clear'}</span>
          </button>
        )}
      </div>
    )
  }

  const renderTextToolbar = (text: PptTextElement) => {
    const fontFamily = text.fontFamily ?? 'Inter'
    const fontSize = clamp(Math.round(text.fontSize ?? 28), 8, 160)
    const color = toColorInputValue(text.color, '#111827')
    const textBackgroundColor = toColorInputValue(text.backgroundColor, '#FFFFFF')
    const textStrokeColor = toColorInputValue(text.strokeColor, '#111827')
    const textStrokeWidth = clamp(Math.round(text.strokeWidth ?? 0), 0, 12)
    const align: PptTextAlign = text.align ?? 'left'
    const opacity = clamp(Math.round((text.opacity ?? 1) * 100), 0, 100)

    const alignIcon = align === 'center' ? <AlignCenter size={18} /> : align === 'right' ? <AlignRight size={18} /> : <AlignLeft size={18} />

    const renderTextToolbarPopover = () => {
      if (!openPopover) return null

      if (openPopover === 'text-font') {
        return renderFontPopover({
          value: fontFamily,
          detached: true,
          onSelect: next => {
            patchElementById(text.id, el => ({ ...(el as PptTextElement), fontFamily: next }))
          }
        })
      }

      if (openPopover === 'text-align') {
        return (
          <div className="ppt-popover ppt-mini-popover detached" role="dialog" aria-label="Alignment">
            <button
              type="button"
              className={`ppt-mini-option ${align === 'left' ? 'active' : ''}`}
              onClick={() => {
                patchElementById(text.id, el => ({ ...(el as PptTextElement), align: 'left' }))
                setOpenPopover(null)
              }}
              disabled={!canInteract}
            >
              <AlignLeft size={18} />
            </button>
            <button
              type="button"
              className={`ppt-mini-option ${align === 'center' ? 'active' : ''}`}
              onClick={() => {
                patchElementById(text.id, el => ({ ...(el as PptTextElement), align: 'center' }))
                setOpenPopover(null)
              }}
              disabled={!canInteract}
            >
              <AlignCenter size={18} />
            </button>
            <button
              type="button"
              className={`ppt-mini-option ${align === 'right' ? 'active' : ''}`}
              onClick={() => {
                patchElementById(text.id, el => ({ ...(el as PptTextElement), align: 'right' }))
                setOpenPopover(null)
              }}
              disabled={!canInteract}
            >
              <AlignRight size={18} />
            </button>
          </div>
        )
      }

      if (openPopover === 'text-list') {
        return (
          <div className="ppt-popover ppt-mini-popover list detached" role="dialog" aria-label="List styles">
            <button
              type="button"
              className="ppt-mini-option wide"
              onClick={() => {
                const next = applyListFormatting(text.text ?? '', 'dash')
                patchElementById(text.id, el => ({ ...(el as PptTextElement), text: next }))
                if (editingTextIdRef.current === text.id) setTextDraft(next)
                setOpenPopover(null)
              }}
              disabled={!canInteract}
            >
              <span className="ppt-mini-option-label">Dash</span>
            </button>
            <button
              type="button"
              className="ppt-mini-option wide"
              onClick={() => {
                const next = applyListFormatting(text.text ?? '', 'number')
                patchElementById(text.id, el => ({ ...(el as PptTextElement), text: next }))
                if (editingTextIdRef.current === text.id) setTextDraft(next)
                setOpenPopover(null)
              }}
              disabled={!canInteract}
            >
              <ListOrdered size={18} />
              <span className="ppt-mini-option-label">Number</span>
            </button>
            <button
              type="button"
              className="ppt-mini-option wide muted"
              onClick={() => {
                const next = applyListFormatting(text.text ?? '', 'none')
                patchElementById(text.id, el => ({ ...(el as PptTextElement), text: next }))
                if (editingTextIdRef.current === text.id) setTextDraft(next)
                setOpenPopover(null)
              }}
              disabled={!canInteract}
            >
              <span className="ppt-mini-option-label">None</span>
            </button>
          </div>
        )
      }

      if (openPopover === 'text-color') {
        return renderColorPopover({
          value: color,
          label: 'Text color',
          detached: true,
          onSelect: next => {
            patchElementById(text.id, el => ({ ...(el as PptTextElement), color: next }))
          }
        })
      }

      if (openPopover === 'text-bg') {
        return renderColorPopover({
          value: textBackgroundColor,
          label: 'Text background color',
          detached: true,
          onSelect: next => {
            patchElementById(text.id, el => ({ ...(el as PptTextElement), backgroundColor: next }))
          },
          onClear: () => {
            patchElementById(text.id, el => ({ ...(el as PptTextElement), backgroundColor: 'transparent' }))
          },
          clearLabel: 'No background'
        })
      }

      if (openPopover === 'text-stroke') {
        return (
          <div className="ppt-popover ppt-opacity-popover detached" role="dialog" aria-label="Text frame stroke">
            <div className="ppt-color-custom-row">
              <input
                className="ppt-color-input"
                type="color"
                value={textStrokeColor}
                onChange={event => {
                  const next = event.target.value.toUpperCase()
                  patchElementById(text.id, el => ({ ...(el as PptTextElement), strokeColor: next }))
                }}
                disabled={!canInteract}
                aria-label="Frame stroke color"
              />
              <div className="ppt-color-hex">{textStrokeColor.toUpperCase()}</div>
            </div>
            <input
              className="ppt-opacity-slider"
              type="range"
              min={0}
              max={12}
              value={textStrokeWidth}
              onChange={event => {
                const next = clamp(Number(event.target.value), 0, 12)
                patchElementById(text.id, el => ({ ...(el as PptTextElement), strokeWidth: next }))
              }}
              disabled={!canInteract}
            />
            <div className="ppt-opacity-readout">{textStrokeWidth}px</div>
          </div>
        )
      }

      if (openPopover === 'text-opacity') {
        return (
          <div className="ppt-popover ppt-opacity-popover detached" role="dialog" aria-label="Opacity">
            <input
              className="ppt-opacity-slider"
              type="range"
              min={0}
              max={100}
              value={opacity}
              onChange={event => {
                const next = clamp(Number(event.target.value), 0, 100)
                patchElementById(text.id, el => ({ ...(el as PptTextElement), opacity: next / 100 }))
              }}
              disabled={!canInteract}
            />
            <div className="ppt-opacity-readout">{opacity}%</div>
          </div>
        )
      }

      return null
    }

    const popover = renderTextToolbarPopover()

    return (
      <div className="ppt-text-toolbar-wrap">
        <div className="ppt-text-toolbar" role="toolbar" aria-label="Text toolbar">
          <div className="ppt-text-toolbar-group">
            <div className="ppt-text-toolbar-item">
              <button
                type="button"
                className={`ppt-text-toolbar-pill ${openPopover === 'text-font' ? 'active' : ''}`}
                onClick={() => setOpenPopover(prev => (prev === 'text-font' ? null : 'text-font'))}
                disabled={!canInteract}
                title="Font"
              >
                <span className="ppt-text-toolbar-pill-label">{deriveFontLabel(fontFamily)}</span>
                <ChevronDown size={16} />
              </button>
            </div>

            <div className="ppt-text-toolbar-item ppt-size-control" aria-label="Font size">
              <button
                type="button"
                className="ppt-text-toolbar-btn"
                onClick={() => patchElementById(text.id, el => ({ ...(el as PptTextElement), fontSize: clamp(((el as PptTextElement).fontSize ?? 28) - 2, 8, 160) }))}
                disabled={!canInteract}
                title="Decrease size"
              >
                <Minus size={18} />
              </button>
              <input
                className="ppt-text-size-input"
                type="number"
                min={8}
                max={160}
                value={fontSize}
                onChange={event => {
                  const next = clamp(Number(event.target.value), 8, 160)
                  if (!Number.isFinite(next)) return
                  patchElementById(text.id, el => ({ ...(el as PptTextElement), fontSize: next }))
                }}
                disabled={!canInteract}
                title="Font size"
              />
              <button
                type="button"
                className="ppt-text-toolbar-btn"
                onClick={() => patchElementById(text.id, el => ({ ...(el as PptTextElement), fontSize: clamp(((el as PptTextElement).fontSize ?? 28) + 2, 8, 160) }))}
                disabled={!canInteract}
                title="Increase size"
              >
                <Plus size={18} />
              </button>
            </div>
          </div>

          <div className="ppt-text-toolbar-divider" />

          <div className="ppt-text-toolbar-group">
            <button
              type="button"
              className={`ppt-text-toolbar-btn ${text.bold ? 'active' : ''}`}
              onClick={() => patchElementById(text.id, el => ({ ...(el as PptTextElement), bold: !(el as PptTextElement).bold }))}
              disabled={!canInteract}
              title="Bold"
            >
              <Bold size={18} />
            </button>
            <button
              type="button"
              className={`ppt-text-toolbar-btn ${text.italic ? 'active' : ''}`}
              onClick={() => patchElementById(text.id, el => ({ ...(el as PptTextElement), italic: !(el as PptTextElement).italic }))}
              disabled={!canInteract}
              title="Italic"
            >
              <Italic size={18} />
            </button>
            <button
              type="button"
              className={`ppt-text-toolbar-btn ${text.uppercase ? 'active' : ''}`}
              data-shrink="lg"
              onClick={() => patchElementById(text.id, el => ({ ...(el as PptTextElement), uppercase: !(el as PptTextElement).uppercase }))}
              disabled={!canInteract}
              title="Uppercase"
            >
              <CaseUpper size={18} />
            </button>
          </div>

          <div className="ppt-text-toolbar-divider" />

          <div className="ppt-text-toolbar-group">
            <div className="ppt-text-toolbar-item">
              <button
                type="button"
                className={`ppt-text-toolbar-btn ${openPopover === 'text-align' ? 'active' : ''}`}
                onClick={() => setOpenPopover(prev => (prev === 'text-align' ? null : 'text-align'))}
                disabled={!canInteract}
                title="Alignment"
              >
                {alignIcon}
              </button>
            </div>

            <div className="ppt-text-toolbar-item" data-shrink="lg">
              <button
                type="button"
                className={`ppt-text-toolbar-btn ${openPopover === 'text-list' ? 'active' : ''}`}
                onClick={() => setOpenPopover(prev => (prev === 'text-list' ? null : 'text-list'))}
                disabled={!canInteract}
                title="Bullets"
              >
                <List size={18} />
              </button>
            </div>
          </div>

          <div className="ppt-text-toolbar-divider" />

          <div className="ppt-text-toolbar-group">
            <div className="ppt-text-toolbar-item">
              <button
                type="button"
                className={`ppt-text-toolbar-btn ${openPopover === 'text-color' ? 'active' : ''}`}
                onClick={() => setOpenPopover(prev => (prev === 'text-color' ? null : 'text-color'))}
                disabled={!canInteract}
                title="Text color"
              >
                <Palette size={18} />
                <span className="ppt-color-dot" style={{ backgroundColor: color }} aria-hidden="true" />
              </button>
            </div>

            <div className="ppt-text-toolbar-item">
              <button
                type="button"
                className={`ppt-text-toolbar-btn ${openPopover === 'text-bg' ? 'active' : ''}`}
                onClick={() => setOpenPopover(prev => (prev === 'text-bg' ? null : 'text-bg'))}
                disabled={!canInteract}
                title="Text background"
              >
                <Square size={18} />
                <span className="ppt-color-dot" style={{ backgroundColor: textBackgroundColor }} aria-hidden="true" />
              </button>
            </div>

            <div className="ppt-text-toolbar-item">
              <button
                type="button"
                className={`ppt-text-toolbar-pill ${openPopover === 'text-stroke' ? 'active' : ''}`}
                onClick={() => setOpenPopover(prev => (prev === 'text-stroke' ? null : 'text-stroke'))}
                disabled={!canInteract}
                title="Frame stroke"
              >
                <Square size={16} />
                <span className="ppt-mini-option-label">{textStrokeWidth}px</span>
              </button>
            </div>

            <div className="ppt-text-toolbar-item" data-shrink="md">
              <button
                type="button"
                className={`ppt-text-toolbar-pill ${openPopover === 'text-opacity' ? 'active' : ''}`}
                onClick={() => setOpenPopover(prev => (prev === 'text-opacity' ? null : 'text-opacity'))}
                disabled={!canInteract}
                title="Opacity"
              >
                <Blend size={16} />
                <span className="ppt-opacity-label">{opacity}%</span>
              </button>
            </div>
          </div>
        </div>

        {popover && <div className="ppt-text-toolbar-popover-row">{popover}</div>}
      </div>
    )
  }

  const renderBackgroundToolbar = (slide: PptSlide) => {
    const bgColor = toColorInputValue(slide.background?.color, '#FFFFFF')
    const hasImage = Boolean(slide.background?.image?.src)
    return (
      <div className="ppt-bg-toolbar" role="toolbar" aria-label="Background toolbar">
        <span className="ppt-bg-toolbar-label">Background</span>
        <button
          type="button"
          className="ppt-text-toolbar-btn"
          onClick={() => void insertBackgroundImage()}
          disabled={!canInteract}
          title="Add background image"
        >
          <ImageIcon size={18} />
        </button>
        {hasImage && (
          <button
            type="button"
            className="ppt-text-toolbar-btn"
            onClick={() => {
              clearBackgroundImage()
            }}
            disabled={!canInteract}
            title="Remove background image"
          >
            <Trash2 size={18} />
          </button>
        )}

        <div className="ppt-text-toolbar-item">
          <button
            type="button"
            className={`ppt-text-toolbar-btn ${openPopover === 'bg-color' ? 'active' : ''}`}
            onClick={() => setOpenPopover(prev => (prev === 'bg-color' ? null : 'bg-color'))}
            disabled={!canInteract}
            title="Background color"
          >
            <Palette size={18} />
            <span className="ppt-color-dot" style={{ backgroundColor: bgColor }} aria-hidden="true" />
          </button>
          {openPopover === 'bg-color' &&
            renderColorPopover({
              value: bgColor,
              label: 'Background color',
              onSelect: next => {
                updateActiveSlide(current => ({
                  ...current,
                  background: { ...(current.background ?? {}), color: next }
                }))
              }
            })}
        </div>

        {(slide.background?.color || hasImage) && (
          <button
            type="button"
            className="ppt-text-toolbar-btn"
            onClick={() => {
              resetBackground()
              setOpenPopover(null)
            }}
            disabled={!canInteract}
            title="Reset background"
          >
            <RotateCcw size={18} />
          </button>
        )}
      </div>
    )
  }

  const renderInsertLinkPopover = () => {
    if (openPopover !== 'insert-link') return null
    return (
      <div className="ppt-popover ppt-mini-popover list" role="dialog" aria-label="Insert video link">
        <div className="ppt-popover-title">Insert YouTube / Bilibili Link</div>
        <input
          className="ppt-link-input"
          type="url"
          value={videoLinkInput}
          onChange={event => {
            setVideoLinkInput(event.target.value)
            if (videoLinkError) setVideoLinkError(null)
          }}
          onKeyDown={event => {
            if (event.key === 'Enter') {
              event.preventDefault()
              void insertVideoLink()
            }
          }}
          placeholder="https://youtube.com/watch?v=... or https://www.bilibili.com/video/BV..."
          autoFocus
        />
        {videoLinkError && <div className="ppt-link-error">{videoLinkError}</div>}
        <div className="ppt-link-actions">
          <button
            type="button"
            className="ppt-mini-option wide"
            onClick={() => void insertVideoLink()}
            disabled={!canInteract || isResolvingVideoLink}
          >
            <span className="ppt-mini-option-label">{isResolvingVideoLink ? 'Loading…' : 'Insert preview'}</span>
          </button>
        </div>
      </div>
    )
  }

  const renderPageNumberPopover = (style: PptPageNumberStyle, enabled: boolean) => {
    if (openPopover !== 'page-number') return null
    return (
      <div className="ppt-popover ppt-mini-popover list" role="dialog" aria-label="Page number indicator">
        <div className="ppt-popover-title">Page Number Indicator</div>
        <button
          type="button"
          className={`ppt-mini-option wide ${enabled ? 'active' : ''}`}
          onClick={() => setPageNumberEnabled(!enabled)}
          disabled={!canInteract}
        >
          <span className="ppt-mini-option-label">{enabled ? 'Hide indicator' : 'Show indicator'}</span>
        </button>
        <button
          type="button"
          className={`ppt-mini-option wide ${style === 'minimal' ? 'active' : ''}`}
          onClick={() => setPageNumberStyle('minimal')}
          disabled={!canInteract}
        >
          <span className="ppt-mini-option-label">Minimal style</span>
        </button>
        <button
          type="button"
          className={`ppt-mini-option wide ${style === 'pill' ? 'active' : ''}`}
          onClick={() => setPageNumberStyle('pill')}
          disabled={!canInteract}
        >
          <span className="ppt-mini-option-label">Glass pill style</span>
        </button>
        <button
          type="button"
          className={`ppt-mini-option wide ${style === 'progress' ? 'active' : ''}`}
          onClick={() => setPageNumberStyle('progress')}
          disabled={!canInteract}
        >
          <span className="ppt-mini-option-label">Progress style</span>
        </button>
      </div>
    )
  }

  const renderPageNumberIndicator = (enabled: boolean, style: PptPageNumberStyle) => {
    if (!enabled || !slides.length) return null
    const total = slides.length
    const current = activeSlideIndex + 1
    const progress = Math.round((current / total) * 100)
    if (style === 'pill') {
      return <div className="ppt-stage-page-indicator pill">{current} / {total}</div>
    }
    if (style === 'progress') {
      return (
        <div className="ppt-stage-page-indicator progress">
          <div className="ppt-stage-page-indicator-progress-bar" style={{ width: `${progress}%` }} />
          <span>{current} / {total}</span>
        </div>
      )
    }
    return <div className="ppt-stage-page-indicator minimal">{current}/{total}</div>
  }

  const renderSlideTransitionPopover = (transition: PptSlideTransition) => {
    if (openPopover !== 'slide-transition') return null
    return (
      <div className="ppt-popover ppt-mini-popover list" role="dialog" aria-label="Slide transition">
        <div className="ppt-popover-title">Slide Transition</div>
        <button
          type="button"
          className={`ppt-mini-option wide ${transition === 'none' ? 'active' : ''}`}
          onClick={() => setActiveSlideTransition('none')}
          disabled={!canInteract}
        >
          <span className="ppt-mini-option-label">None</span>
        </button>
        <button
          type="button"
          className={`ppt-mini-option wide ${transition === 'fade' ? 'active' : ''}`}
          onClick={() => setActiveSlideTransition('fade')}
          disabled={!canInteract}
        >
          <span className="ppt-mini-option-label">Fade</span>
        </button>
        <button
          type="button"
          className={`ppt-mini-option wide ${transition === 'slide-left' ? 'active' : ''}`}
          onClick={() => setActiveSlideTransition('slide-left')}
          disabled={!canInteract}
        >
          <span className="ppt-mini-option-label">Slide left</span>
        </button>
        <button
          type="button"
          className={`ppt-mini-option wide ${transition === 'zoom' ? 'active' : ''}`}
          onClick={() => setActiveSlideTransition('zoom')}
          disabled={!canInteract}
        >
          <span className="ppt-mini-option-label">Zoom</span>
        </button>
      </div>
    )
  }

  const renderInspector = (element: PptElement) => {
    const commonOpacity = clamp(Math.round(((element.opacity ?? 1) * 100)), 0, 100)

    if (element.type === 'text') {
      return renderTextToolbar(element as PptTextElement)
    }

    if (element.type === 'rect' || element.type === 'ellipse' || element.type === 'triangle') {
      const shape = element as PptShapeElement
      const fill = toColorInputValue(shape.fill, '#F3F4F6')
      const stroke = toColorInputValue(shape.stroke, '#111827')
      const strokeWidth = clamp(Math.round(shape.strokeWidth ?? 2), 0, 20)
      return (
        <div className="ppt-inspector" role="toolbar" aria-label="Shape properties">
          <div className="ppt-inspector-group">
            <span className="ppt-inspector-label">Fill</span>
            <input
              className="ppt-inspector-color"
              type="color"
              value={fill}
              onChange={event => {
                const next = event.target.value
                patchElementById(shape.id, el => ({ ...(el as PptShapeElement), fill: next }))
              }}
              disabled={!canInteract}
            />
          </div>

          <div className="ppt-inspector-group">
            <span className="ppt-inspector-label">Stroke</span>
            <input
              className="ppt-inspector-color"
              type="color"
              value={stroke}
              onChange={event => {
                const next = event.target.value
                patchElementById(shape.id, el => ({ ...(el as PptShapeElement), stroke: next }))
              }}
              disabled={!canInteract}
            />
            <input
              className="ppt-inspector-number"
              type="number"
              min={0}
              max={20}
              value={strokeWidth}
              onChange={event => {
                const next = clamp(Number(event.target.value), 0, 20)
                if (!Number.isFinite(next)) return
                patchElementById(shape.id, el => ({ ...(el as PptShapeElement), strokeWidth: next }))
              }}
              disabled={!canInteract}
              title="Stroke width"
            />
          </div>

          <div className="ppt-inspector-group">
            <div className="ppt-opacity-wrap" title="Opacity">
              <Blend size={16} />
              <input
                className="ppt-opacity-slider"
                type="range"
                min={0}
                max={100}
                value={commonOpacity}
                onChange={event => {
                  const next = clamp(Number(event.target.value), 0, 100)
                  patchElementById(shape.id, el => ({ ...(el as PptShapeElement), opacity: next / 100 }))
                }}
                disabled={!canInteract}
              />
            </div>
          </div>
        </div>
      )
    }

    if (element.type === 'line' || element.type === 'arrow') {
      const line = element as PptLineElement
      const stroke = toColorInputValue(line.stroke, '#111827')
      const strokeWidth = clamp(Math.round(line.strokeWidth ?? 4), 1, 30)
      return (
        <div className="ppt-inspector" role="toolbar" aria-label="Line properties">
          <div className="ppt-inspector-group">
            <span className="ppt-inspector-label">Stroke</span>
            <input
              className="ppt-inspector-color"
              type="color"
              value={stroke}
              onChange={event => {
                const next = event.target.value
                patchElementById(line.id, el => ({ ...(el as PptLineElement), stroke: next }))
              }}
              disabled={!canInteract}
            />
            <input
              className="ppt-inspector-number"
              type="number"
              min={1}
              max={30}
              value={strokeWidth}
              onChange={event => {
                const next = clamp(Number(event.target.value), 1, 30)
                if (!Number.isFinite(next)) return
                patchElementById(line.id, el => ({ ...(el as PptLineElement), strokeWidth: next }))
              }}
              disabled={!canInteract}
              title="Stroke width"
            />
          </div>

          <div className="ppt-inspector-group">
            <button
              type="button"
              className="ppt-inspector-btn"
              onClick={() =>
                patchElementById(line.id, el => ({ ...(el as PptLineElement), type: (el as PptLineElement).type === 'arrow' ? 'line' : 'arrow' }))
              }
              disabled={!canInteract}
              title="Toggle arrow"
            >
              <ArrowRight size={16} />
            </button>
          </div>

          <div className="ppt-inspector-group">
            <div className="ppt-opacity-wrap" title="Opacity">
              <Blend size={16} />
              <input
                className="ppt-opacity-slider"
                type="range"
                min={0}
                max={100}
                value={commonOpacity}
                onChange={event => {
                  const next = clamp(Number(event.target.value), 0, 100)
                  patchElementById(line.id, el => ({ ...(el as PptLineElement), opacity: next / 100 }))
                }}
                disabled={!canInteract}
              />
            </div>
          </div>
        </div>
      )
    }

    if (element.type === 'image') {
      const image = element as PptImageElement
      return (
        <div className="ppt-inspector" role="toolbar" aria-label="Image properties">
          <div className="ppt-inspector-group">
            <div className="ppt-opacity-wrap" title="Opacity">
              <Blend size={16} />
              <input
                className="ppt-opacity-slider"
                type="range"
                min={0}
                max={100}
                value={commonOpacity}
                onChange={event => {
                  const next = clamp(Number(event.target.value), 0, 100)
                  patchElementById(image.id, el => ({ ...(el as PptImageElement), opacity: next / 100 }))
                }}
                disabled={!canInteract}
              />
            </div>
          </div>
        </div>
      )
    }

    if (element.type === 'embed') {
      const embed = element as PptEmbedElement
      return (
        <div className="ppt-inspector" role="toolbar" aria-label="Video preview properties">
          <div className="ppt-inspector-group">
            <button
              type="button"
              className="ppt-inspector-action"
              onClick={() => {
                void window.open(embed.url, '_blank')
              }}
              disabled={!canInteract}
            >
              Open Link
            </button>
          </div>
          <div className="ppt-inspector-group">
            <div className="ppt-opacity-wrap" title="Opacity">
              <Blend size={16} />
              <input
                className="ppt-opacity-slider"
                type="range"
                min={0}
                max={100}
                value={commonOpacity}
                onChange={event => {
                  const next = clamp(Number(event.target.value), 0, 100)
                  patchElementById(embed.id, el => ({ ...(el as PptEmbedElement), opacity: next / 100 }))
                }}
                disabled={!canInteract}
              />
            </div>
          </div>
        </div>
      )
    }

    if (element.type === 'table') {
      const table = element as PptTableElement
      const rows = clamp(Math.round(table.rows ?? 3), 1, 24)
      const cols = clamp(Math.round(table.cols ?? 4), 1, 24)
      const stroke = toColorInputValue(table.stroke, '#111827')
      const strokeWidth = clamp(Math.round(table.strokeWidth ?? 2), 1, 20)
      const fill = toColorInputValue(table.fill === 'transparent' ? undefined : table.fill, '#FFFFFF')
      return (
        <div className="ppt-inspector" role="toolbar" aria-label="Table properties">
          <div className="ppt-inspector-group">
            <span className="ppt-inspector-label">Rows</span>
            <input
              className="ppt-inspector-number"
              type="number"
              min={1}
              max={24}
              value={rows}
              onChange={event => {
                const next = clamp(Number(event.target.value), 1, 24)
                if (!Number.isFinite(next)) return
                patchElementById(table.id, el => ({ ...(el as PptTableElement), rows: next }))
              }}
              disabled={!canInteract}
            />
            <span className="ppt-inspector-label">Cols</span>
            <input
              className="ppt-inspector-number"
              type="number"
              min={1}
              max={24}
              value={cols}
              onChange={event => {
                const next = clamp(Number(event.target.value), 1, 24)
                if (!Number.isFinite(next)) return
                patchElementById(table.id, el => ({ ...(el as PptTableElement), cols: next }))
              }}
              disabled={!canInteract}
            />
          </div>

          <div className="ppt-inspector-group">
            <span className="ppt-inspector-label">Fill</span>
            <input
              className="ppt-inspector-color"
              type="color"
              value={fill}
              onChange={event => {
                const next = event.target.value
                patchElementById(table.id, el => ({ ...(el as PptTableElement), fill: next }))
              }}
              disabled={!canInteract}
            />
          </div>

          <div className="ppt-inspector-group">
            <span className="ppt-inspector-label">Stroke</span>
            <input
              className="ppt-inspector-color"
              type="color"
              value={stroke}
              onChange={event => {
                const next = event.target.value
                patchElementById(table.id, el => ({ ...(el as PptTableElement), stroke: next }))
              }}
              disabled={!canInteract}
            />
            <input
              className="ppt-inspector-number"
              type="number"
              min={1}
              max={20}
              value={strokeWidth}
              onChange={event => {
                const next = clamp(Number(event.target.value), 1, 20)
                if (!Number.isFinite(next)) return
                patchElementById(table.id, el => ({ ...(el as PptTableElement), strokeWidth: next }))
              }}
              disabled={!canInteract}
              title="Stroke width"
            />
          </div>

          <div className="ppt-inspector-group">
            <div className="ppt-opacity-wrap" title="Opacity">
              <Blend size={16} />
              <input
                className="ppt-opacity-slider"
                type="range"
                min={0}
                max={100}
                value={commonOpacity}
                onChange={event => {
                  const next = clamp(Number(event.target.value), 0, 100)
                  patchElementById(table.id, el => ({ ...(el as PptTableElement), opacity: next / 100 }))
                }}
                disabled={!canInteract}
              />
            </div>
          </div>
        </div>
      )
    }

    if (element.type === 'pen') {
      const pen = element as PptPenElement
      const stroke = toColorInputValue(pen.stroke, '#EF4444')
      const strokeWidth = clamp(Math.round(pen.strokeWidth ?? 4), 1, 30)
      return (
        <div className="ppt-inspector" role="toolbar" aria-label="Pen properties">
          <div className="ppt-inspector-group">
            <span className="ppt-inspector-label">Stroke</span>
            <input
              className="ppt-inspector-color"
              type="color"
              value={stroke}
              onChange={event => {
                const next = event.target.value
                patchElementById(pen.id, el => ({ ...(el as PptPenElement), stroke: next }))
              }}
              disabled={!canInteract}
            />
            <input
              className="ppt-inspector-number"
              type="number"
              min={1}
              max={30}
              value={strokeWidth}
              onChange={event => {
                const next = clamp(Number(event.target.value), 1, 30)
                if (!Number.isFinite(next)) return
                patchElementById(pen.id, el => ({ ...(el as PptPenElement), strokeWidth: next }))
              }}
              disabled={!canInteract}
              title="Stroke width"
            />
          </div>

          <div className="ppt-inspector-group">
            <div className="ppt-opacity-wrap" title="Opacity">
              <Blend size={16} />
              <input
                className="ppt-opacity-slider"
                type="range"
                min={0}
                max={100}
                value={commonOpacity}
                onChange={event => {
                  const next = clamp(Number(event.target.value), 0, 100)
                  patchElementById(pen.id, el => ({ ...(el as PptPenElement), opacity: next / 100 }))
                }}
                disabled={!canInteract}
              />
            </div>
          </div>
        </div>
      )
    }

    return null
  }

  const thumbScale = Math.min(132 / page.width, 74 / page.height)
  const gridThumbScale = Math.min(260 / page.width, 146 / page.height)

  const filmstripTotalWidth = Math.max(0, slides.length * FILMSTRIP_TOTAL_ITEM_WIDTH - FILMSTRIP_ITEM_GAP)
  const filmstripWindow = useMemo(() => {
    if (slides.length === 0) {
      return { start: 0, end: -1 }
    }
    const viewport = Math.max(1, filmstripViewportWidth)
    const start = Math.max(0, Math.floor(filmstripScrollLeft / FILMSTRIP_TOTAL_ITEM_WIDTH) - THUMBNAIL_OVERSCAN)
    const visibleCount = Math.ceil(viewport / FILMSTRIP_TOTAL_ITEM_WIDTH) + THUMBNAIL_OVERSCAN * 2
    const end = Math.min(slides.length - 1, start + visibleCount - 1)
    return { start, end }
  }, [filmstripScrollLeft, filmstripViewportWidth, slides.length])

  const filmstripVisibleSlides = useMemo(() => {
    if (slides.length === 0 || filmstripWindow.end < filmstripWindow.start) return []
    const visible: Array<{ slide: PptSlide; index: number; signature: string }> = []
    for (let index = filmstripWindow.start; index <= filmstripWindow.end; index += 1) {
      const slide = slides[index]
      if (!slide) continue
      visible.push({
        slide,
        index,
        signature: buildSlideSignature(slide)
      })
    }
    return visible
  }, [filmstripWindow.end, filmstripWindow.start, slides])

  const gridColumns = useMemo(() => {
    const width = Math.max(gridViewport.width, GRID_MIN_CARD_WIDTH)
    return Math.max(1, Math.floor((width + GRID_GAP) / (GRID_MIN_CARD_WIDTH + GRID_GAP)))
  }, [gridViewport.width])

  const gridCardWidth = useMemo(() => {
    const width = Math.max(gridViewport.width, GRID_MIN_CARD_WIDTH)
    const totalGap = Math.max(0, (gridColumns - 1) * GRID_GAP)
    return Math.max(180, (width - totalGap) / gridColumns)
  }, [gridColumns, gridViewport.width])

  const gridTotalRows = Math.max(1, Math.ceil(Math.max(1, slides.length) / gridColumns))
  const gridTotalHeight = Math.max(gridTotalRows * GRID_CARD_HEIGHT, GRID_CARD_HEIGHT)
  const gridVisibleWindow = useMemo(() => {
    if (slides.length === 0) return { start: 0, end: -1 }
    const viewportHeight = Math.max(1, gridViewport.height)
    const startRow = Math.max(0, Math.floor(gridScrollTop / GRID_CARD_HEIGHT) - 1)
    const endRow = Math.min(
      gridTotalRows - 1,
      Math.ceil((gridScrollTop + viewportHeight) / GRID_CARD_HEIGHT) + 1
    )
    const start = Math.max(0, startRow * gridColumns)
    const end = Math.min(slides.length - 1, (endRow + 1) * gridColumns - 1)
    return { start, end }
  }, [gridColumns, gridScrollTop, gridTotalRows, gridViewport.height, slides.length])

  const gridVisibleSlides = useMemo(() => {
    if (slides.length === 0 || gridVisibleWindow.end < gridVisibleWindow.start) return []
    const visible: Array<{ slide: PptSlide; index: number; signature: string }> = []
    for (let index = gridVisibleWindow.start; index <= gridVisibleWindow.end; index += 1) {
      const slide = slides[index]
      if (!slide) continue
      visible.push({
        slide,
        index,
        signature: buildSlideSignature(slide)
      })
    }
    return visible
  }, [gridVisibleWindow.end, gridVisibleWindow.start, slides])

  const activeSlideIndex = activeSlide ? Math.max(0, slides.findIndex(s => s.id === activeSlide.id)) : 0
  const activeSlideTransition: PptSlideTransition = activeSlide?.transition ?? 'none'
  const activeSlideNotes = activeSlide?.notes ?? ''
  const nextSlide = slides[activeSlideIndex + 1] ?? null
  const pageNumberEnabled = deck?.deckData.pageNumber?.enabled ?? false
  const pageNumberStyle: PptPageNumberStyle = deck?.deckData.pageNumber?.style ?? 'minimal'
  const zoomPercentRaw = Math.round(stageScale * 100)
  const zoomPercent = clamp(zoomPercentRaw, 10, 200)
  const hasElementSelection = selectedElementIds.length > 0
  const hasClipboardElements = useMemo(() => {
    return Boolean(elementClipboardRef.current?.elements.length)
  }, [clipboardRevision])
  const layerEntries = useMemo(() => {
    if (!activeSlide) return [] as Array<{ element: PptElement; index: number; label: string }>
    return activeSlide.elements
      .map((element, index) => ({
        element,
        index,
        label: getElementLabel(element, index)
      }))
      .reverse()
  }, [activeSlide])

  useEffect(() => {
    const node = filmstripRef.current
    if (!node || isGridOpen || isPresenting) return
    const itemStart = activeSlideIndex * FILMSTRIP_TOTAL_ITEM_WIDTH
    const itemEnd = itemStart + FILMSTRIP_ITEM_WIDTH
    const viewportStart = node.scrollLeft
    const viewportEnd = viewportStart + node.clientWidth
    if (itemStart < viewportStart) {
      node.scrollTo({ left: Math.max(0, itemStart - FILMSTRIP_TOTAL_ITEM_WIDTH) })
      return
    }
    if (itemEnd > viewportEnd) {
      node.scrollTo({ left: Math.max(0, itemEnd - node.clientWidth + FILMSTRIP_TOTAL_ITEM_WIDTH) })
    }
  }, [activeSlideIndex, isGridOpen, isPresenting])

  const handleZoomChange = (value: number) => {
    const nextScale = clamp(value / 100, 0.1, 2)
    const viewport = stageViewportRef.current
    const currentDeck = deckRef.current
    if (!viewport || !currentDeck) {
      zoomModeRef.current = 'custom'
      customScaleRef.current = nextScale
      setZoomMode('custom')
      setCustomScale(nextScale)
      return
    }

    const vw = viewport.clientWidth
    const vh = viewport.clientHeight
    if (!vw || !vh) return

    const page = currentDeck.deckData.page ?? DEFAULT_PAGE

    const currentZoomMode = zoomModeRef.current
    const currentScale = currentZoomMode === 'fit' ? fitScaleRef.current : customScaleRef.current
    const currentPan = panRef.current

    const sw = page.width * currentScale
    const sh = page.height * currentScale
    const baseX = (vw - sw) / 2
    const baseY = (vh - sh) / 2
    const translationX = baseX + currentPan.x
    const translationY = baseY + currentPan.y

    const anchorX = vw / 2
    const anchorY = vh / 2
    const stagePointX = (anchorX - translationX) / currentScale
    const stagePointY = (anchorY - translationY) / currentScale

    const swNew = page.width * nextScale
    const shNew = page.height * nextScale
    const baseNewX = (vw - swNew) / 2
    const baseNewY = (vh - shNew) / 2
    const nextTranslationX = anchorX - stagePointX * nextScale
    const nextTranslationY = anchorY - stagePointY * nextScale

    const margin = 80
    const minTx = margin - swNew
    const maxTx = vw - margin
    const minTy = margin - shNew
    const maxTy = vh - margin
    const tx = clamp(nextTranslationX, minTx, maxTx)
    const ty = clamp(nextTranslationY, minTy, maxTy)

    const panNext = { x: tx - baseNewX, y: ty - baseNewY }

    zoomModeRef.current = 'custom'
    customScaleRef.current = nextScale
    panRef.current = panNext
    setZoomMode('custom')
    setCustomScale(nextScale)
    setPan(panNext)
  }

  const selectSlideByIndex = (index: number) => {
    if (editingTextId) {
      commitTextEdit()
    }
    const safe = clamp(index, 0, Math.max(0, slides.length - 1))
    const next = slides[safe]
    if (!next) return
    setSelectedSlideId(next.id)
    setLayerSelectionIds([])
    setSelectedElementId(null)
  }

  const handleDeleteAction = () => {
    if (!deck || isPresenting) return
    if (selectedElementIds.length > 0) {
      deleteSelectedElement()
      return
    }
    if (slides.length > 1) {
      deleteSlide()
    }
  }

  const handleShare = async () => {
    if (!currentDeckId) return
    try {
      const resolved = await window.api.pptResolvePath(currentDeckId)
      const target = resolved ?? currentDeckId
      await navigator.clipboard.writeText(target)
    } catch (error) {
      console.error('Failed to share presentation:', error)
    }
  }

  const editorRootRef = useRef<HTMLDivElement | null>(null)

  const enterPresent = useCallback(async (mode: 'audience' | 'presenter' = 'audience') => {
    if (!deck) return
    const root = editorRootRef.current
    if (!root) return
    try {
      if (editingTextIdRef.current) {
        commitTextEdit()
      }
      zoomModeRef.current = 'fit'
      panRef.current = { x: 0, y: 0 }
      setPan({ x: 0, y: 0 })
      setZoomMode('fit')
      setTool('select')
      setSelectedElementId(null)
      setIsGridOpen(false)
      setOpenPopover(null)
      setShapeMenuOpen(false)
      setPageJumpOpen(false)
      setPresentMode(mode)
      setPresentStartAt(Date.now())
      setPresentElapsedSeconds(0)
      await root.requestFullscreen()
    } catch (error) {
      setPresentMode('audience')
      setPresentStartAt(null)
      setPresentElapsedSeconds(0)
      console.error('Failed to enter fullscreen:', error)
    }
  }, [commitTextEdit, deck])

  const exitPresent = useCallback(async () => {
    if (!document.fullscreenElement) return
    try {
      await document.exitFullscreen()
    } catch (error) {
      console.error('Failed to exit fullscreen:', error)
    }
  }, [])

  useEffect(() => {
    const handleFullscreenChange = () => {
      const presenting = Boolean(document.fullscreenElement)
      setIsPresenting(presenting)
      if (!presenting) {
        zoomModeRef.current = 'fit'
        panRef.current = { x: 0, y: 0 }
        setPan({ x: 0, y: 0 })
        setZoomMode('fit')
        setPresentMode('audience')
      }
    }
    document.addEventListener('fullscreenchange', handleFullscreenChange)
    return () => document.removeEventListener('fullscreenchange', handleFullscreenChange)
  }, [])

  const currentTitle = deck?.title ?? deckTitle ?? 'Untitled Presentation'
  const isTextToolbarMode = inspectorElement?.type === 'text' && !isPresenting && !isGridOpen
  const activeSlideBackgroundColor = activeSlide ? toColorInputValue(activeSlide.background?.color, '#FFFFFF') : '#FFFFFF'
  const activeSlideBackgroundImage = activeSlide?.background?.image?.src ?? null

  return (
    <div className={`ppt-editor ${isPresenting ? 'presenting' : ''} ${isPresenting && presentMode === 'presenter' ? 'presenter-view' : ''}`} ref={editorRootRef}>
      <div className="ppt-body">
        <section className="ppt-canvas">
          <div
            className="ppt-stage-viewport"
            ref={stageViewportRef}
            onDragOver={handleViewportDragOver}
            onDrop={handleViewportDrop}
            onPointerDown={handleViewportPointerDown}
          >
            {deck && (
	              <div className={`ppt-top-overlay ${isTextToolbarMode ? 'text-mode' : ''}`} ref={topOverlayRef}>
                {!isTextToolbarMode && (
                  <div className="ppt-top-left">
                    {!isTitleEditing ? (
                      <button
                        type="button"
                        className="ppt-title-card"
                        disabled={!deck || isPresenting}
                        onClick={() => setIsTitleEditing(true)}
                        title="Rename"
                      >
                        {currentTitle || 'Untitled Presentation'}
                      </button>
                    ) : (
                      <input
                        className="ppt-title-input-floating"
                        value={currentTitle}
                        onChange={event => commitTitleChange(event.target.value)}
                        onBlur={() => setIsTitleEditing(false)}
                        onKeyDown={event => {
                          if (event.key === 'Enter') {
                            event.preventDefault()
                            setIsTitleEditing(false)
                          }
                          if (event.key === 'Escape') {
                            event.preventDefault()
                            setIsTitleEditing(false)
                          }
                        }}
                        autoFocus
                      />
                    )}
                  </div>
                )}

                <div className="ppt-top-center">
                  {inspectorElement ? (
                    renderInspector(inspectorElement)
                  ) : isBackgroundSelected && activeSlide ? (
                    renderBackgroundToolbar(activeSlide)
                  ) : (
                    <div className="ppt-tool-palette">
                      <button
                        type="button"
                        className={`ppt-tool-pill ${tool === 'select' ? 'active' : ''}`}
                        data-tool="select"
                        title="Select"
                        onClick={() => setTool('select')}
                      >
                        <MousePointer2 size={18} />
                      </button>
                      <button
                        type="button"
                        className={`ppt-tool-pill ${tool === 'text' ? 'active' : ''}`}
                        data-tool="text"
                        title="Text"
                        onClick={() => setTool(prev => (prev === 'text' ? 'select' : 'text'))}
                        disabled={!canInteract}
                      >
                        <Type size={18} />
                      </button>
                      <button
                        type="button"
                        className="ppt-tool-pill"
                        data-tool="image"
                        title="Pic"
                        onClick={() => void insertImage()}
                        disabled={!canInteract}
                      >
                        <ImageIcon size={18} />
                      </button>
                      <div className="ppt-tool-item-wrap" data-tool="link">
                        <button
                          type="button"
                          className={`ppt-tool-pill ${openPopover === 'insert-link' ? 'active' : ''}`}
                          data-tool="link"
                          title="Insert video link"
                          onClick={() => {
                            setOpenPopover(prev => (prev === 'insert-link' ? null : 'insert-link'))
                            setShapeMenuOpen(false)
                          }}
                          disabled={!canInteract}
                        >
                          <Link2 size={18} />
                        </button>
                        {renderInsertLinkPopover()}
                      </div>
                      <div className="ppt-shape-menu-wrap">
                        <button
                          type="button"
                          className={`ppt-tool-pill ${(tool === 'rect' || tool === 'ellipse' || tool === 'triangle' || tool === 'line' || tool === 'arrow' || shapeMenuOpen) ? 'active' : ''}`}
                          data-tool="shape"
                          title="Shape"
                          onClick={() => setShapeMenuOpen(prev => !prev)}
                          disabled={!canInteract}
                        >
                          {shapeTool === 'rect' && <Square size={18} />}
                          {shapeTool === 'ellipse' && <Circle size={18} />}
                          {shapeTool === 'triangle' && <Triangle size={18} />}
                          {shapeTool === 'line' && <Minus size={18} />}
                          {shapeTool === 'arrow' && <ArrowRight size={18} />}
                        </button>
                        {shapeMenuOpen && (
                          <div className="ppt-shape-menu">
                            <button
                              type="button"
                              className="ppt-shape-item"
                              onClick={() => {
                                setShapeTool('rect')
                                setTool('rect')
                                setShapeMenuOpen(false)
                              }}
                            >
                              <Square size={18} />
                              <span>Rect</span>
                            </button>
                            <button
                              type="button"
                              className="ppt-shape-item"
                              onClick={() => {
                                setShapeTool('ellipse')
                                setTool('ellipse')
                                setShapeMenuOpen(false)
                              }}
                            >
                              <Circle size={18} />
                              <span>Ellipse</span>
                            </button>
                            <button
                              type="button"
                              className="ppt-shape-item"
                              onClick={() => {
                                setShapeTool('triangle')
                                setTool('triangle')
                                setShapeMenuOpen(false)
                              }}
                            >
                              <Triangle size={18} />
                              <span>Triangle</span>
                            </button>
                            <div className="ppt-shape-divider" />
                            <button
                              type="button"
                              className="ppt-shape-item"
                              onClick={() => {
                                setShapeTool('line')
                                setTool('line')
                                setShapeMenuOpen(false)
                              }}
                            >
                              <Minus size={18} />
                              <span>Line</span>
                            </button>
                            <button
                              type="button"
                              className="ppt-shape-item"
                              onClick={() => {
                                setShapeTool('arrow')
                                setTool('arrow')
                                setShapeMenuOpen(false)
                              }}
                            >
                              <ArrowRight size={18} />
                              <span>Arrow</span>
                            </button>
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        className={`ppt-tool-pill ${tool === 'pen' ? 'active' : ''}`}
                        data-tool="pen"
                        title="Pen"
                        onClick={() => setTool(prev => (prev === 'pen' ? 'select' : 'pen'))}
                        disabled={!canInteract}
                      >
                        <PencilLine size={18} />
                      </button>
                      <button
                        type="button"
                        className={`ppt-tool-pill ${tool === 'table' ? 'active' : ''}`}
                        data-tool="table"
                        title="Table"
                        onClick={() => setTool(prev => (prev === 'table' ? 'select' : 'table'))}
                        disabled={!canInteract}
                      >
                        <Table size={18} />
                      </button>
                      <div className="ppt-tool-item-wrap" data-tool="page-number">
                        <button
                          type="button"
                          className={`ppt-tool-pill ${openPopover === 'page-number' ? 'active' : ''}`}
                          data-tool="page-number"
                          title="Page number indicator"
                          onClick={() => {
                            setOpenPopover(prev => (prev === 'page-number' ? null : 'page-number'))
                            setShapeMenuOpen(false)
                          }}
                          disabled={!canInteract}
                        >
                          <ListOrdered size={18} />
                        </button>
                        {renderPageNumberPopover(pageNumberStyle, pageNumberEnabled)}
                      </div>
                      <div className="ppt-tool-item-wrap" data-tool="transition">
                        <button
                          type="button"
                          className={`ppt-tool-pill ${openPopover === 'slide-transition' ? 'active' : ''}`}
                          data-tool="transition"
                          title="Slide transition"
                          onClick={() => {
                            setOpenPopover(prev => (prev === 'slide-transition' ? null : 'slide-transition'))
                            setShapeMenuOpen(false)
                          }}
                          disabled={!canInteract}
                        >
                          <MonitorPlay size={18} />
                        </button>
                        {renderSlideTransitionPopover(activeSlideTransition)}
                      </div>
                    </div>
                  )}
                </div>

                {!isTextToolbarMode && (
                  <div className="ppt-top-right">
                    <button
                      type="button"
                      className="ppt-top-action"
                      title="Undo"
                      onClick={undoDeckChange}
                      disabled={!deck || !canInteract || !canUndo}
                    >
                      <Undo2 size={18} />
                    </button>
                    <button
                      type="button"
                      className="ppt-top-action"
                      title="Redo"
                      onClick={redoDeckChange}
                      disabled={!deck || !canInteract || !canRedo}
                    >
                      <Redo2 size={18} />
                    </button>
                    <button
                      type="button"
                      className="ppt-top-action"
                      title="Copy selected"
                      onClick={copySelectedElements}
                      disabled={!deck || !canInteract || !hasElementSelection}
                    >
                      <Copy size={18} />
                    </button>
                    <button
                      type="button"
                      className="ppt-top-action"
                      title="Cut selected"
                      onClick={cutSelectedElements}
                      disabled={!deck || !canInteract || !hasElementSelection}
                    >
                      <Scissors size={18} />
                    </button>
                    <button
                      type="button"
                      className="ppt-top-action"
                      title="Paste"
                      onClick={pasteElementsFromClipboard}
                      disabled={!deck || !canInteract || !hasClipboardElements}
                    >
                      <ClipboardPaste size={18} />
                    </button>
                    <button
                      type="button"
                      className={`ppt-top-action ${isLayerPanelOpen ? 'active' : ''}`}
                      title="Layers"
                      onClick={() => setIsLayerPanelOpen(prev => !prev)}
                      disabled={!deck || !canInteract || !activeSlide}
                    >
                      <Layers size={18} />
                    </button>
                    <button
                      type="button"
                      className="ppt-top-action"
                      title={selectedElementIds.length > 0 ? 'Delete selected' : 'Delete page'}
                      onClick={handleDeleteAction}
                      disabled={!deck || !canInteract || (slides.length <= 1 && selectedElementIds.length === 0)}
                    >
                      <Trash2 size={18} />
                    </button>
                    <button
                      type="button"
                      className="ppt-top-action"
                      title="Share (copy path)"
                      onClick={() => void handleShare()}
                      disabled={!deck || !canInteract}
                    >
                      <Share2 size={18} />
                    </button>
                  </div>
                )}
              </div>
            )}

            {deck && activeSlide && !isPresenting && !isGridOpen && isLayerPanelOpen && (
              <aside className="ppt-layer-panel" ref={layerPanelRef}>
                <div className="ppt-layer-panel-header">
                  <div className="ppt-layer-panel-title">Layers</div>
                  <button
                    type="button"
                    className="ppt-layer-panel-close"
                    onClick={() => setIsLayerPanelOpen(false)}
                    title="Close layers"
                  >
                    ✕
                  </button>
                </div>
                <div className="ppt-layer-panel-actions">
                  <button
                    type="button"
                    className="ppt-layer-action"
                    onClick={() => reorderSelectedElements('front')}
                    disabled={!hasElementSelection}
                    title="Bring to front"
                  >
                    Top
                  </button>
                  <button
                    type="button"
                    className="ppt-layer-action"
                    onClick={() => reorderSelectedElements('forward')}
                    disabled={!hasElementSelection}
                    title="Bring forward"
                  >
                    <ArrowUp size={14} />
                  </button>
                  <button
                    type="button"
                    className="ppt-layer-action"
                    onClick={() => reorderSelectedElements('backward')}
                    disabled={!hasElementSelection}
                    title="Send backward"
                  >
                    <ArrowDown size={14} />
                  </button>
                  <button
                    type="button"
                    className="ppt-layer-action"
                    onClick={() => reorderSelectedElements('back')}
                    disabled={!hasElementSelection}
                    title="Send to back"
                  >
                    Bottom
                  </button>
                </div>
                <div className="ppt-layer-list">
                  {layerEntries.length === 0 && (
                    <div className="ppt-layer-empty">No elements on this slide.</div>
                  )}
                  {layerEntries.map((entry, visualIndex) => {
                    const isSelected = selectedElementIdSet.has(entry.element.id)
                    const stackLabel =
                      visualIndex === 0
                        ? 'Top'
                        : visualIndex === layerEntries.length - 1
                          ? 'Bottom'
                          : `Z${entry.index + 1}`
                    return (
                      <button
                        key={entry.element.id}
                        type="button"
                        className={`ppt-layer-row ${isSelected ? 'active' : ''}`}
                        onClick={event => {
                          const isToggle = event.metaKey || event.ctrlKey || event.shiftKey
                          setIsBackgroundSelected(false)
                          setTool('select')
                          if (isToggle) {
                            toggleElementInSelection(entry.element.id, true)
                            return
                          }
                          setSelectionIds([entry.element.id], entry.element.id)
                        }}
                        title={entry.label}
                      >
                        <span className="ppt-layer-index">{entry.index + 1}</span>
                        <span className="ppt-layer-label">{entry.label}</span>
                        <span className="ppt-layer-order">{stackLabel}</span>
                      </button>
                    )
                  })}
                </div>
              </aside>
            )}

            {isLoading && <div className="ppt-loading">Loading presentation…</div>}
            {!deck && !isLoading && (
              <div className="ppt-editor-empty">
                <div className="ppt-editor-title">Open a presentation to start</div>
                <div className="ppt-editor-subtitle">
                  Click the PPT card again to create a deck, or open a `.pptdeck.json` file from the sidebar.
                </div>
              </div>
            )}

            {deck && isGridOpen && (
              <div className="ppt-grid-overlay">
                <div className="ppt-grid-header">
                  <div className="ppt-grid-title">Pages</div>
                  <div className="ppt-grid-actions">
                    <button
                      type="button"
                      className="ppt-grid-btn"
                      onClick={() => {
                        addSlide()
                      }}
                      disabled={!canInteract}
                      title="Add page"
                    >
                      <Plus size={18} />
                    </button>
                    <button
                      type="button"
                      className="ppt-grid-btn"
                      onClick={() => setIsGridOpen(false)}
                      title="Close"
                    >
                      ✕
                    </button>
                  </div>
                </div>
                <div className="ppt-grid" ref={gridRef}>
                  <div className="ppt-grid-virtual" style={{ height: gridTotalHeight }}>
                    {gridVisibleSlides.map(({ slide, index, signature }) => {
                      const row = Math.floor(index / gridColumns)
                      const col = index % gridColumns
                      const left = col * (gridCardWidth + GRID_GAP)
                      const top = row * GRID_CARD_HEIGHT
                      const isActive = slide.id === activeSlide?.id
                      return (
                        <button
                          key={`${slide.id}-${signature}`}
                          type="button"
                          className={`ppt-grid-card ${isActive ? 'active' : ''}`}
                          style={{
                            left,
                            top,
                            width: gridCardWidth,
                            height: GRID_CARD_HEIGHT - GRID_GAP
                          }}
                          onClick={() => {
                            selectSlideByIndex(index)
                            setIsGridOpen(false)
                          }}
                        >
                          <div className="ppt-grid-thumb">
                            <div
                              className="ppt-grid-thumb-canvas"
                              style={{
                                transform: `scale(${gridThumbScale})`,
                                width: page.width,
                                height: page.height,
                                backgroundColor: toColorInputValue(slide.background?.color, '#FFFFFF'),
                                backgroundImage: slide.background?.image?.src ? `url(${slide.background.image.src})` : undefined,
                                backgroundSize: slide.background?.image?.src ? 'cover' : undefined,
                                backgroundPosition: slide.background?.image?.src ? 'center' : undefined,
                                backgroundRepeat: slide.background?.image?.src ? 'no-repeat' : undefined
                              }}
                            >
                              {slide.elements.map(el => renderElement(el, { thumbnail: true }))}
                            </div>
                          </div>
                          <div className="ppt-grid-label">Page {index + 1}</div>
                        </button>
                      )
                    })}
                  </div>
                </div>
              </div>
            )}

	            {deck && activeSlide && !isGridOpen && (
	              <div className="ppt-stage-shell">
	                <div
	                  className="ppt-stage-transform"
	                  style={{
	                    transform: `translate3d(${stageTranslate.x}px, ${stageTranslate.y}px, 0) scale(${stageScale})`
                  }}
                >
                  <div
                    key={isPresenting ? `p-${activeSlide.id}-${stageTransitionSeq}` : activeSlide.id}
                    ref={stageRef}
                    className={`ppt-stage ${tool !== 'select' ? 'inserting' : ''} ${isBackgroundSelected ? 'background-selected' : ''} ${stageTransitionClass}`}
                    style={{
                      width: page.width,
                      height: page.height,
                      backgroundColor: activeSlideBackgroundColor,
                      backgroundImage: activeSlideBackgroundImage ? `url(${activeSlideBackgroundImage})` : undefined,
                      backgroundSize: activeSlideBackgroundImage ? 'cover' : undefined,
                      backgroundPosition: activeSlideBackgroundImage ? 'center' : undefined,
                      backgroundRepeat: activeSlideBackgroundImage ? 'no-repeat' : undefined
                    }}
                    onPointerDown={handleStagePointerDown}
                    onPointerMove={handleStagePointerMove}
                    onPointerUp={handleStagePointerUp}
                  >
                    {activeSlide.elements.map(el => renderElement(el))}
                    {renderPageNumberIndicator(pageNumberEnabled, pageNumberStyle)}
                    {renderSnapOverlays()}
                    {renderSelectionOverlays()}
                    {renderTextEditorOverlay()}
                  </div>
                </div>
	              </div>
	            )}

            {deck && activeSlide && !isPresenting && !isGridOpen && isNotesOpen && (
              <div className="ppt-notes-panel">
                <div className="ppt-notes-panel-header">
                  <span>Speaker notes</span>
                  <button
                    type="button"
                    className="ppt-notes-close"
                    onClick={() => setIsNotesOpen(false)}
                    title="Close notes"
                  >
                    ✕
                  </button>
                </div>
                <textarea
                  className="ppt-notes-input"
                  value={activeSlideNotes}
                  onChange={event => setActiveSlideNotes(event.target.value)}
                  placeholder="Add notes for this slide. These appear in Presenter View."
                />
              </div>
            )}

            {deck && activeSlide && isPresenting && presentMode === 'presenter' && (
              <div className="ppt-presenter-hud">
                <div className="ppt-presenter-row">
                  <div className="ppt-presenter-meta">
                    <span>Slide {activeSlideIndex + 1} / {slides.length}</span>
                    <span>Time {formatDuration(presentElapsedSeconds)}</span>
                    <span>Transition {activeSlideTransition}</span>
                  </div>
                  <div className="ppt-presenter-controls">
                    <button
                      type="button"
                      className="ppt-presenter-btn"
                      onClick={() => selectSlideByIndex(activeSlideIndex - 1)}
                      disabled={activeSlideIndex <= 0}
                    >
                      Prev
                    </button>
                    <button
                      type="button"
                      className="ppt-presenter-btn"
                      onClick={() => selectSlideByIndex(activeSlideIndex + 1)}
                      disabled={activeSlideIndex >= slides.length - 1}
                    >
                      Next
                    </button>
                    <button
                      type="button"
                      className="ppt-presenter-btn danger"
                      onClick={() => void exitPresent()}
                    >
                      Exit
                    </button>
                  </div>
                </div>
                <div className="ppt-presenter-grid">
                  <section className="ppt-presenter-card">
                    <div className="ppt-presenter-card-title">Current notes</div>
                    <div className="ppt-presenter-notes-content">
                      {activeSlideNotes.trim().length > 0 ? activeSlideNotes : 'No notes for this slide.'}
                    </div>
                  </section>
                  <section className="ppt-presenter-card">
                    <div className="ppt-presenter-card-title">Next slide</div>
                    {nextSlide ? (
                      <div className="ppt-presenter-next-thumb">
                        <div
                          className="ppt-presenter-next-canvas"
                          style={{
                            transform: `scale(${Math.min(240 / page.width, 136 / page.height)})`,
                            width: page.width,
                            height: page.height,
                            backgroundColor: toColorInputValue(nextSlide.background?.color, '#FFFFFF'),
                            backgroundImage: nextSlide.background?.image?.src ? `url(${nextSlide.background.image.src})` : undefined,
                            backgroundSize: nextSlide.background?.image?.src ? 'cover' : undefined,
                            backgroundPosition: nextSlide.background?.image?.src ? 'center' : undefined,
                            backgroundRepeat: nextSlide.background?.image?.src ? 'no-repeat' : undefined
                          }}
                        >
                          {nextSlide.elements.map(el => renderElement(el, { thumbnail: true }))}
                        </div>
                      </div>
                    ) : (
                      <div className="ppt-presenter-end">Last slide in deck.</div>
                    )}
                  </section>
                </div>
              </div>
            )}

	            {deck && !isPresenting && !isGridOpen && (
	              <aside className="ppt-bottom-bar" ref={bottomBarRef}>
	                <div className="ppt-bottom-surface ppt-controls-surface">
	                  <div className="ppt-bottom-controls">
	                    <div className="ppt-bottom-center">
	                      <input
	                        className="ppt-zoom-slider"
	                        type="range"
	                        min={10}
	                        max={200}
	                        value={zoomPercent}
	                        onChange={event => handleZoomChange(Number(event.target.value))}
	                        disabled={!deck}
	                      />
	                      <button
	                        type="button"
	                        className="ppt-zoom-pill"
	                        onClick={() => {
	                          zoomModeRef.current = 'fit'
	                          panRef.current = { x: 0, y: 0 }
	                          setPan({ x: 0, y: 0 })
	                          setZoomMode('fit')
	                        }}
	                        title="Fit to window"
	                      >
	                        {zoomPercent}%
	                      </button>
	                    </div>

	                    <div className="ppt-bottom-right">
	                      <div className="ppt-page-indicator-wrap">
	                        <button
	                          type="button"
	                          className="ppt-page-indicator"
	                          onClick={() => {
	                            setPageJumpOpen(prev => !prev)
	                            setPageJumpValue(String(activeSlideIndex + 1))
	                          }}
	                          title="Jump to page"
	                        >
	                          {activeSlideIndex + 1} / {slides.length}
	                        </button>
	                        {pageJumpOpen && (
	                          <div className="ppt-page-jump">
	                            <input
	                              className="ppt-page-jump-input"
	                              type="number"
	                              min={1}
	                              max={slides.length}
	                              value={pageJumpValue}
	                              onChange={event => setPageJumpValue(event.target.value)}
	                              onKeyDown={event => {
	                                if (event.key === 'Enter') {
	                                  const n = Number(pageJumpValue)
	                                  if (Number.isFinite(n)) selectSlideByIndex(n - 1)
	                                  setPageJumpOpen(false)
	                                }
	                                if (event.key === 'Escape') {
	                                  setPageJumpOpen(false)
	                                }
	                              }}
	                              onBlur={() => {
	                                window.setTimeout(() => setPageJumpOpen(false), 80)
	                              }}
	                              autoFocus
	                            />
	                          </div>
	                        )}
	                      </div>
                      <button
                        type="button"
                        className={`ppt-bottom-btn ppt-bottom-btn-label ${isNotesOpen ? 'active' : ''}`}
                        onClick={() => setIsNotesOpen(prev => !prev)}
                        title="Speaker notes"
                      >
                        Notes
                      </button>

	                      <button
	                        type="button"
	                        className={`ppt-bottom-btn ${isGridOpen ? 'active' : ''}`}
	                        onClick={() => setIsGridOpen(prev => !prev)}
	                        title="Grid view"
	                      >
	                        <LayoutGrid size={18} />
	                      </button>
	                      <button
	                        type="button"
                        className="ppt-bottom-btn ppt-bottom-btn-label"
                        onClick={() => void enterPresent('presenter')}
                        title="Presenter view"
                      >
                        PV
                      </button>
                      <button
                        type="button"
	                        className="ppt-bottom-btn"
	                        onClick={() => void enterPresent('audience')}
	                        title="Present (fullscreen)"
	                      >
	                        <MonitorPlay size={18} />
	                      </button>
	                    </div>
	                  </div>
	                </div>

	                <div className="ppt-bottom-surface ppt-filmstrip-surface">
	                  <div className="ppt-filmstrip" ref={filmstripRef}>
                      <div className="ppt-filmstrip-virtual" style={{ width: filmstripTotalWidth }}>
                        {filmstripVisibleSlides.map(({ slide, index, signature }) => {
                          const isActive = slide.id === activeSlide?.id
                          return (
                            <button
                              key={`${slide.id}-${signature}`}
                              type="button"
                              className={`ppt-page-card ${isActive ? 'active' : ''}`}
                              style={{ left: index * FILMSTRIP_TOTAL_ITEM_WIDTH }}
                              onClick={() => selectSlideByIndex(index)}
                            >
                              <div className="ppt-page-thumb">
                                <div
                                  className="ppt-page-thumb-canvas"
                                  style={{
                                    transform: `scale(${thumbScale})`,
                                    width: page.width,
                                    height: page.height,
                                    backgroundColor: toColorInputValue(slide.background?.color, '#FFFFFF'),
                                    backgroundImage: slide.background?.image?.src ? `url(${slide.background.image.src})` : undefined,
                                    backgroundSize: slide.background?.image?.src ? 'cover' : undefined,
                                    backgroundPosition: slide.background?.image?.src ? 'center' : undefined,
                                    backgroundRepeat: slide.background?.image?.src ? 'no-repeat' : undefined
                                  }}
                                >
                                  {slide.elements.map(el => renderElement(el, { thumbnail: true }))}
                                </div>
                                <div className="ppt-page-badge">{index + 1}</div>
                              </div>
                            </button>
                          )
                        })}
                      </div>
	                  </div>

	                  <button
	                    type="button"
	                    className="ppt-filmstrip-add"
	                    onClick={addSlide}
	                    disabled={!canInteract}
	                    title="Add page"
	                  >
	                    <Plus size={18} />
	                  </button>
	                </div>
	              </aside>
	            )}
	          </div>
	        </section>
	      </div>
	    </div>
	  )
}
