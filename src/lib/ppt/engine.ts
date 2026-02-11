import type { PptDeckDataV1, PptDeckFile, PptSlide } from './types'

const DEFAULT_PAGE = { width: 960, height: 540 }

const isObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

const normalizeTransition = (value: unknown): PptSlide['transition'] => {
  if (value === 'fade' || value === 'slide-left' || value === 'zoom' || value === 'none') return value
  return 'none'
}

export const normalizeDeckData = (value: unknown): PptDeckDataV1 => {
  if (!isObject(value)) {
    return {
      version: 1,
      page: DEFAULT_PAGE,
      slides: []
    }
  }
  const version = value.version === 1 ? 1 : 1
  const pageObj = isObject(value.page) ? value.page : {}
  const width = typeof pageObj.width === 'number' && Number.isFinite(pageObj.width) ? pageObj.width : DEFAULT_PAGE.width
  const height = typeof pageObj.height === 'number' && Number.isFinite(pageObj.height) ? pageObj.height : DEFAULT_PAGE.height
  const pageNumberObj = isObject(value.pageNumber) ? value.pageNumber : null
  const pageNumberEnabled = pageNumberObj && typeof pageNumberObj.enabled === 'boolean' ? pageNumberObj.enabled : false
  const pageNumberStyleRaw = pageNumberObj && typeof pageNumberObj.style === 'string' ? pageNumberObj.style : 'minimal'
  const pageNumberStyle: 'minimal' | 'pill' | 'progress' =
    pageNumberStyleRaw === 'pill' || pageNumberStyleRaw === 'progress' || pageNumberStyleRaw === 'minimal'
      ? pageNumberStyleRaw
      : 'minimal'
  const pageNumber = pageNumberEnabled ? { enabled: true, style: pageNumberStyle } : undefined
  const slides = Array.isArray(value.slides) ? (value.slides as unknown[]) : []
  const normalizedSlides: PptSlide[] = slides
    .map(slide => {
      if (!isObject(slide)) return null
      const id = typeof slide.id === 'string' ? slide.id : crypto.randomUUID()
      const name = typeof slide.name === 'string' ? slide.name : 'Slide'
      const notes = typeof slide.notes === 'string' ? slide.notes : ''
      const transition = normalizeTransition(slide.transition)
      const bgObj = isObject(slide.background) ? slide.background : null
      const bgColor = bgObj && typeof bgObj.color === 'string' ? bgObj.color : undefined
      const bgImageObj = bgObj && isObject(bgObj.image) ? bgObj.image : null
      const bgImageSrc = bgImageObj && typeof bgImageObj.src === 'string' ? bgImageObj.src : undefined
      const bgImageMime = bgImageObj && typeof bgImageObj.mime === 'string' ? bgImageObj.mime : undefined
      const background =
        bgColor || bgImageSrc
          ? {
              ...(bgColor ? { color: bgColor } : {}),
              ...(bgImageSrc ? { image: { src: bgImageSrc, ...(bgImageMime ? { mime: bgImageMime } : {}) } } : {})
            }
          : undefined
      const elements = Array.isArray(slide.elements) ? (slide.elements as any[]) : []
      return { id, name, notes, transition, background, elements } as PptSlide
    })
    .filter((slide): slide is PptSlide => Boolean(slide))

  return {
    version,
    page: { width, height },
    pageNumber,
    slides: normalizedSlides.length ? normalizedSlides : [
      { id: crypto.randomUUID(), name: 'Slide 1', notes: '', transition: 'none', elements: [] }
    ]
  }
}

export const normalizeDeckFile = (value: unknown): PptDeckFile | null => {
  if (!isObject(value)) return null
  if (typeof value.id !== 'string') return null
  const title = typeof value.title === 'string' ? value.title : 'Untitled Presentation'
  const createdAt = typeof value.createdAt === 'number' ? value.createdAt : Date.now()
  const updatedAt = typeof value.updatedAt === 'number' ? value.updatedAt : Date.now()
  const deckData = normalizeDeckData(value.deckData)
  return { id: value.id, title, createdAt, updatedAt, deckData }
}

export const loadDeck = async (deckId: string): Promise<PptDeckFile | null> => {
  const raw = await window.api.pptRead(deckId)
  return normalizeDeckFile(raw)
}

export const saveDeck = async (deckId: string, file: PptDeckFile): Promise<PptDeckFile> => {
  const saved = await window.api.pptWrite(deckId, file as any)
  const normalized = normalizeDeckFile(saved)
  if (!normalized) {
    return file
  }
  return normalized
}
