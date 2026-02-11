export type PptDeckDataV1 = {
  version: 1
  page: { width: number; height: number }
  pageNumber?: PptPageNumberConfig
  slides: PptSlide[]
}

export type PptPageNumberStyle = 'minimal' | 'pill' | 'progress'

export type PptPageNumberConfig = {
  enabled: boolean
  style?: PptPageNumberStyle
}

export type PptSlideBackground = {
  color?: string
  image?: { src: string; mime?: string }
}

export type PptSlideTransition = 'none' | 'fade' | 'slide-left' | 'zoom'

export type PptSlide = {
  id: string
  name: string
  background?: PptSlideBackground
  notes?: string
  transition?: PptSlideTransition
  elements: PptElement[]
}

export type PptBaseElement = {
  id: string
  locked?: boolean
  opacity?: number
}

export type PptTextAlign = 'left' | 'center' | 'right'

export type PptTextElement = PptBaseElement & {
  type: 'text'
  x: number
  y: number
  w: number
  h: number
  text: string
  fontSize?: number
  fontFamily?: string
  color?: string
  bold?: boolean
  italic?: boolean
  uppercase?: boolean
  align?: PptTextAlign
  backgroundColor?: string
  strokeColor?: string
  strokeWidth?: number
}

export type PptShapeElement = PptBaseElement & {
  type: 'rect' | 'ellipse' | 'triangle'
  x: number
  y: number
  w: number
  h: number
  fill?: string
  stroke?: string
  strokeWidth?: number
}

export type PptImageElement = PptBaseElement & {
  type: 'image'
  x: number
  y: number
  w: number
  h: number
  src: string
  mime?: string
}

export type PptEmbedElement = PptBaseElement & {
  type: 'embed'
  x: number
  y: number
  w: number
  h: number
  url: string
  provider: 'youtube' | 'bilibili'
  thumbnail?: string
  title?: string
}

export type PptLineElement = PptBaseElement & {
  type: 'line' | 'arrow'
  x1: number
  y1: number
  x2: number
  y2: number
  stroke?: string
  strokeWidth?: number
}

export type PptTableElement = PptBaseElement & {
  type: 'table'
  x: number
  y: number
  w: number
  h: number
  rows: number
  cols: number
  fill?: string
  stroke?: string
  strokeWidth?: number
}

export type PptPenPoint = { x: number; y: number }

export type PptPenElement = PptBaseElement & {
  type: 'pen'
  points: PptPenPoint[]
  stroke?: string
  strokeWidth?: number
}

export type PptElement = PptTextElement | PptShapeElement | PptImageElement | PptEmbedElement | PptLineElement | PptTableElement | PptPenElement

export type PptDeckFile = {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  deckData: PptDeckDataV1
}
