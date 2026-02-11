export type GraphNodeKind = 'annotator' | 'notebook' | 'draw' | 'doc' | 'ppt' | 'file'

export type GraphSemanticTone = 'source' | 'notes' | 'tasks' | 'presentation' | 'other'

export type GraphDateFilter = 'all' | 'week' | 'month'

export type GraphTypeFilter = 'all' | 'source' | 'notes' | 'tasks' | 'presentation' | 'other'

export type GraphNodePreview = {
  snippet: string
  status: 'ok' | 'unavailable'
}

export type GraphLayoutNodeInput = {
  id: string
  label: string
  subtitle?: string
  kind: GraphNodeKind
  createdAt?: number
  updatedAt?: number
  fileExtension?: string
}

export type GraphLayoutEdgeInput = {
  id: string
  sourceId: string
  targetId: string
  updatedAt: number
  weight?: number
}

export type GraphLayoutNode = GraphLayoutNodeInput & {
  x: number
  y: number
  anchorX: number
  anchorY: number
  radius: number
  pillWidth: number
  shortLabel: string
  labelWidth: number
  labelHeight: number
  weight: number
  tone: GraphSemanticTone
  incomplete: boolean
}

export type DuplicateNameGroup = {
  key: string
  nodeIds: string[]
  sampleLabel: string
}

export type BezierEdgeInput = {
  sourceX: number
  sourceY: number
  targetX: number
  targetY: number
  sourceTone?: GraphSemanticTone
  targetTone?: GraphSemanticTone
}

export type TaperedEdgeInput = BezierEdgeInput & {
  startWidth: number
  endWidth?: number
  sampleCount?: number
}

export type GraphEdgeRenderModel = {
  id: string
  sourceId: string
  targetId: string
  bezierPath: string
  taperedPath: string
  sourceX: number
  sourceY: number
  targetX: number
  targetY: number
  startWidth: number
  endWidth: number
}

type Box = {
  left: number
  right: number
  top: number
  bottom: number
}

const GRAPH_PADDING = 20

const LANE_ORDER: GraphSemanticTone[] = ['source', 'other', 'notes', 'tasks', 'presentation']

const LANE_X_RATIO: Record<GraphSemanticTone, number> = {
  source: 0.19,
  other: 0.48,
  notes: 0.74,
  tasks: 0.87,
  presentation: 0.62
}

const TONE_VERTICAL_BIAS: Record<GraphSemanticTone, number> = {
  source: -18,
  other: -4,
  notes: 8,
  tasks: 16,
  presentation: 4
}

const TEXT_PREVIEW_EXTENSIONS = new Set<string>([
  '.json',
  '.txt',
  '.md',
  '.csv',
  '.tsv',
  '.pptdeck.json'
])

function clamp(value: number, min: number, max: number) {
  if (Number.isNaN(value)) return min
  return Math.max(min, Math.min(max, value))
}

export function hashString(input: string) {
  let hash = 0
  for (let index = 0; index < input.length; index += 1) {
    hash = (hash * 31 + input.charCodeAt(index)) >>> 0
  }
  return hash
}

function splitExtension(label: string): { base: string; extension: string } {
  const trimmed = label.trim()
  const dotIndex = trimmed.lastIndexOf('.')
  if (dotIndex <= 0 || dotIndex >= trimmed.length - 1) {
    return { base: trimmed, extension: '' }
  }
  const extension = trimmed.slice(dotIndex).toLowerCase()
  if (extension.length > 12) {
    return { base: trimmed, extension: '' }
  }
  return {
    base: trimmed.slice(0, dotIndex),
    extension
  }
}

export function truncateGraphLabel(label: string, maxChars = 26): string {
  if (label.length <= maxChars) return label
  const { base, extension } = splitExtension(label)
  if (extension && maxChars > extension.length + 8) {
    const keep = Math.max(8, maxChars - extension.length - 3)
    return `${base.slice(0, keep)}...${extension.slice(1)}`
  }
  return `${label.slice(0, Math.max(0, maxChars - 3))}...`
}

export function estimateLabelWidth(label: string): number {
  const safeLength = Math.max(4, Math.min(44, label.length))
  return clamp(Math.round(20 + safeLength * 6.6), 56, 314)
}

export function isNodeIncomplete(label: string, subtitle = ''): boolean {
  const lower = `${label} ${subtitle}`.toLowerCase()
  return (
    lower.includes('untitled') ||
    lower.includes('todo') ||
    lower.includes('to-do') ||
    lower.includes('incomplete') ||
    lower.includes('draft')
  )
}

export function resolveNodeTone(kind: GraphNodeKind, incomplete: boolean): GraphSemanticTone {
  if (incomplete) return 'tasks'
  if (kind === 'annotator') return 'source'
  if (kind === 'notebook' || kind === 'draw' || kind === 'doc') return 'notes'
  if (kind === 'ppt') return 'presentation'
  return 'other'
}

export function isJsonLikeExtension(extension: string | undefined): boolean {
  if (!extension) return false
  const lower = extension.toLowerCase()
  return lower === '.json' || lower === '.pptdeck.json' || lower.endsWith('.json')
}

function buildWeightedDegreeMap(nodes: GraphLayoutNodeInput[], edges: GraphLayoutEdgeInput[]) {
  const degree = new Map<string, number>()
  nodes.forEach(node => degree.set(node.id, 0))
  edges.forEach(edge => {
    const edgeWeight = Math.max(1, edge.weight ?? 1)
    if (degree.has(edge.sourceId)) {
      degree.set(edge.sourceId, (degree.get(edge.sourceId) ?? 0) + edgeWeight)
    }
    if (degree.has(edge.targetId)) {
      degree.set(edge.targetId, (degree.get(edge.targetId) ?? 0) + edgeWeight)
    }
  })
  return degree
}

function createNodeBox(node: GraphLayoutNode): Box {
  const halfWidth = node.pillWidth * 0.5 + 10
  const halfHeight = Math.max(17, node.radius * 0.8) + 6
  return {
    left: node.x - halfWidth,
    right: node.x + halfWidth,
    top: node.y - halfHeight,
    bottom: node.y + halfHeight
  }
}

export function createGraphLayout(
  nodes: GraphLayoutNodeInput[],
  edges: GraphLayoutEdgeInput[],
  width: number,
  height: number
): GraphLayoutNode[] {
  if (nodes.length === 0) return []

  const degreeById = buildWeightedDegreeMap(nodes, edges)

  const prepared: GraphLayoutNode[] = nodes.map(node => {
    const weight = Math.max(1, degreeById.get(node.id) ?? 0)
    const incomplete = isNodeIncomplete(node.label, node.subtitle)
    const tone = resolveNodeTone(node.kind, incomplete)
    const radius = clamp(11 + Math.sqrt(weight) * 1.8, 11, 24)
    const shortLabel = truncateGraphLabel(node.label)
    const labelWidth = estimateLabelWidth(shortLabel)
    const pillWidth = clamp(labelWidth + 42, 88, 286)
    return {
      ...node,
      x: width * 0.5,
      y: height * 0.5,
      anchorX: width * 0.5,
      anchorY: height * 0.5,
      radius,
      pillWidth,
      shortLabel,
      labelWidth,
      labelHeight: 16,
      weight,
      tone,
      incomplete
    }
  })

  const nodesByLane = new Map<GraphSemanticTone, GraphLayoutNode[]>()
  LANE_ORDER.forEach(lane => nodesByLane.set(lane, []))

  prepared.forEach(node => {
    const lane = nodesByLane.get(node.tone)
    if (lane) lane.push(node)
  })

  nodesByLane.forEach(laneNodes => {
    laneNodes.sort((left, right) => {
      const weightDelta = right.weight - left.weight
      if (weightDelta !== 0) return weightDelta
      return left.label.localeCompare(right.label)
    })
  })

  LANE_ORDER.forEach(lane => {
    const laneNodes = nodesByLane.get(lane) ?? []
    const laneX = width * LANE_X_RATIO[lane]
    const columnCount =
      laneNodes.length > 14 ? 4 : laneNodes.length > 9 ? 3 : laneNodes.length > 4 ? 2 : 1
    const rowCount = Math.ceil(laneNodes.length / columnCount)
    const spacing = height / (rowCount + 1)
    laneNodes.forEach((node, index) => {
      const jitterSeed = hashString(node.id)
      const xJitter = ((jitterSeed % 7) - 3) * 7
      const yJitter = ((Math.floor(jitterSeed / 11) % 5) - 2) * 7
      const columnIndex = index % columnCount
      const rowIndex = Math.floor(index / columnCount)
      const columnOffset = (columnIndex - (columnCount - 1) * 0.5) * 96
      node.anchorX = laneX + columnOffset + xJitter
      node.anchorY = spacing * (rowIndex + 1) + yJitter
      node.x = node.anchorX
      node.y = node.anchorY
    })
  })

  const iterations = clamp(66 + prepared.length * 3, 72, 190)

  const constrainNode = (node: GraphLayoutNode) => {
    const halfWidth = node.pillWidth * 0.5
    const minX = GRAPH_PADDING + halfWidth + 4
    const maxX = width - GRAPH_PADDING - halfWidth - 4
    const minY = GRAPH_PADDING + 18
    const maxY = height - GRAPH_PADDING - 18

    node.x = clamp(node.x, minX, maxX)
    node.y = clamp(node.y, minY, maxY)
  }

  for (let iter = 0; iter < iterations; iter += 1) {
    const forceX = new Array<number>(prepared.length).fill(0)
    const forceY = new Array<number>(prepared.length).fill(0)

    for (let i = 0; i < prepared.length; i += 1) {
      const node = prepared[i]
      forceX[i] += (node.anchorX - node.x) * 0.052
      forceY[i] += (node.anchorY - node.y) * 0.052
    }

    for (let i = 0; i < prepared.length; i += 1) {
      const leftNode = prepared[i]
      const leftBox = createNodeBox(leftNode)

      for (let j = i + 1; j < prepared.length; j += 1) {
        const rightNode = prepared[j]
        const rightBox = createNodeBox(rightNode)

        const overlapX = Math.min(leftBox.right, rightBox.right) - Math.max(leftBox.left, rightBox.left)
        const overlapY = Math.min(leftBox.bottom, rightBox.bottom) - Math.max(leftBox.top, rightBox.top)

        if (overlapX <= 0 || overlapY <= 0) continue

        const leftCenterX = (leftBox.left + leftBox.right) * 0.5
        const leftCenterY = (leftBox.top + leftBox.bottom) * 0.5
        const rightCenterX = (rightBox.left + rightBox.right) * 0.5
        const rightCenterY = (rightBox.top + rightBox.bottom) * 0.5

        let centerDx = rightCenterX - leftCenterX
        let centerDy = rightCenterY - leftCenterY
        if (centerDx === 0 && centerDy === 0) {
          const seed = hashString(`${leftNode.id}:${rightNode.id}`)
          centerDx = seed % 2 === 0 ? -1 : 1
          centerDy = Math.floor(seed / 2) % 2 === 0 ? -1 : 1
        }

        const centerDistance = Math.hypot(centerDx, centerDy) || 1
        const pushX = overlapX * 0.56 + 1.4
        const pushY = overlapY * 0.56 + 1.4
        const push = Math.max(pushX, pushY)
        const directionX = centerDx / centerDistance
        const directionY = centerDy / centerDistance

        forceX[i] -= directionX * push
        forceY[i] -= directionY * push
        forceX[j] += directionX * push
        forceY[j] += directionY * push
      }
    }

    for (let i = 0; i < prepared.length; i += 1) {
      const node = prepared[i]
      node.x += clamp(forceX[i] * 0.24, -16, 16)
      node.y += clamp(forceY[i] * 0.24, -14, 14)
      constrainNode(node)
    }
  }

  for (let pass = 0; pass < 26; pass += 1) {
    let adjusted = false
    for (let i = 0; i < prepared.length; i += 1) {
      const leftNode = prepared[i]
      const leftBox = createNodeBox(leftNode)
      for (let j = i + 1; j < prepared.length; j += 1) {
        const rightNode = prepared[j]
        const rightBox = createNodeBox(rightNode)

        const overlapX = Math.min(leftBox.right, rightBox.right) - Math.max(leftBox.left, rightBox.left)
        const overlapY = Math.min(leftBox.bottom, rightBox.bottom) - Math.max(leftBox.top, rightBox.top)
        if (overlapX <= 0 || overlapY <= 0) continue

        adjusted = true
        const centerDx = rightNode.x - leftNode.x
        const centerDy = rightNode.y - leftNode.y

        if (overlapX >= overlapY) {
          const direction =
            centerDy === 0
              ? hashString(`${leftNode.id}|${rightNode.id}|final-y`) % 2 === 0
                ? -1
                : 1
              : Math.sign(centerDy)
          const push = overlapY * 0.62 + 1
          leftNode.y -= direction * push * 0.5
          rightNode.y += direction * push * 0.5
        } else {
          const direction =
            centerDx === 0
              ? hashString(`${leftNode.id}|${rightNode.id}|final-x`) % 2 === 0
                ? -1
                : 1
              : Math.sign(centerDx)
          const push = overlapX * 0.62 + 1
          leftNode.x -= direction * push * 0.5
          rightNode.x += direction * push * 0.5
        }

        constrainNode(leftNode)
        constrainNode(rightNode)
      }
    }
    if (!adjusted) break
  }

  return prepared
}

function buildBezierControlPoints(input: BezierEdgeInput) {
  const { sourceX, sourceY, targetX, targetY, sourceTone, targetTone } = input
  const dx = targetX - sourceX
  const direction = dx >= 0 ? 1 : -1
  const curveX = clamp(Math.abs(dx) * 0.34, 48, 180)
  const sourceBias = sourceTone ? TONE_VERTICAL_BIAS[sourceTone] : 0
  const targetBias = targetTone ? TONE_VERTICAL_BIAS[targetTone] : 0

  const c1x = sourceX + curveX * direction
  const c2x = targetX - curveX * direction
  const c1y = sourceY + sourceBias * 0.58
  const c2y = targetY + targetBias * 0.58

  return { c1x, c1y, c2x, c2y }
}

function cubicPointAt(t: number, p0: number, p1: number, p2: number, p3: number) {
  const mt = 1 - t
  return mt * mt * mt * p0 + 3 * mt * mt * t * p1 + 3 * mt * t * t * p2 + t * t * t * p3
}

function cubicTangentAt(t: number, p0: number, p1: number, p2: number, p3: number) {
  const mt = 1 - t
  return (
    3 * mt * mt * (p1 - p0) +
    6 * mt * t * (p2 - p1) +
    3 * t * t * (p3 - p2)
  )
}

export function buildBezierEdgePath(input: BezierEdgeInput): string {
  const { sourceX, sourceY, targetX, targetY } = input
  const { c1x, c1y, c2x, c2y } = buildBezierControlPoints(input)
  return `M ${sourceX.toFixed(2)} ${sourceY.toFixed(2)} C ${c1x.toFixed(2)} ${c1y.toFixed(2)} ${c2x.toFixed(2)} ${c2y.toFixed(2)} ${targetX.toFixed(2)} ${targetY.toFixed(2)}`
}

export function buildTaperedEdgePolygon(input: TaperedEdgeInput): string {
  const {
    sourceX,
    sourceY,
    targetX,
    targetY,
    startWidth,
    endWidth = Math.max(0.9, startWidth * 0.52),
    sampleCount = 16
  } = input
  const { c1x, c1y, c2x, c2y } = buildBezierControlPoints(input)

  const safeSamples = clamp(Math.round(sampleCount), 8, 44)
  const leftPoints: Array<{ x: number; y: number }> = []
  const rightPoints: Array<{ x: number; y: number }> = []

  for (let index = 0; index <= safeSamples; index += 1) {
    const t = index / safeSamples
    const x = cubicPointAt(t, sourceX, c1x, c2x, targetX)
    const y = cubicPointAt(t, sourceY, c1y, c2y, targetY)

    const tangentX = cubicTangentAt(t, sourceX, c1x, c2x, targetX)
    const tangentY = cubicTangentAt(t, sourceY, c1y, c2y, targetY)

    const tangentLength = Math.hypot(tangentX, tangentY) || 1
    const normalX = -tangentY / tangentLength
    const normalY = tangentX / tangentLength

    const width = startWidth + (endWidth - startWidth) * t
    const halfWidth = width * 0.5

    leftPoints.push({
      x: x + normalX * halfWidth,
      y: y + normalY * halfWidth
    })

    rightPoints.push({
      x: x - normalX * halfWidth,
      y: y - normalY * halfWidth
    })
  }

  const start = leftPoints[0]
  if (!start) return ''

  const leftPath = leftPoints.map(point => `${point.x.toFixed(2)} ${point.y.toFixed(2)}`).join(' L ')
  const rightPath = rightPoints
    .slice()
    .reverse()
    .map(point => `${point.x.toFixed(2)} ${point.y.toFixed(2)}`)
    .join(' L ')

  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} L ${leftPath} L ${rightPath} Z`
}

export function computeLabelOpacity(zoomLevel: number): number {
  if (zoomLevel >= 1) return 1
  if (zoomLevel <= 0.72) return 0
  const opacity = (zoomLevel - 0.72) / 0.28
  return Number(clamp(opacity, 0, 1).toFixed(3))
}

export function edgeStrokeWidth(weight: number | undefined): number {
  const safeWeight = Math.max(1, weight ?? 1)
  return Number((1.2 + Math.min(4.4, Math.log2(safeWeight + 1) * 1.3)).toFixed(2))
}

export function matchesDateFilter(
  node: Pick<GraphLayoutNodeInput, 'createdAt' | 'updatedAt'>,
  filter: GraphDateFilter,
  now = Date.now()
): boolean {
  if (filter === 'all') return true
  const timestamp = node.updatedAt ?? node.createdAt
  if (!timestamp) return false
  const dayMs = 24 * 60 * 60 * 1000
  if (filter === 'week') {
    return now - timestamp <= dayMs * 7
  }
  return now - timestamp <= dayMs * 31
}

export function matchesTypeFilter(
  node: Pick<GraphLayoutNodeInput, 'kind' | 'label' | 'subtitle' | 'fileExtension'>,
  filter: GraphTypeFilter,
  hideJson: boolean
): boolean {
  if (hideJson && isJsonLikeExtension(node.fileExtension)) {
    return false
  }

  const incomplete = isNodeIncomplete(node.label, node.subtitle)
  const tone = resolveNodeTone(node.kind, incomplete)
  if (filter === 'all') return true
  return tone === filter
}

function normalizeDuplicateName(label: string) {
  const { base, extension } = splitExtension(label)
  let normalized = base
    .toLowerCase()
    .replace(/\s*\(\d+\)\s*$/g, '')
    .replace(/\s+copy(?:\s+\d+)?$/g, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  while (/\(\d+\)$/.test(normalized)) {
    normalized = normalized.replace(/\s*\(\d+\)\s*$/, '').trim()
  }

  return `${normalized}|${extension}`
}

export function detectDuplicateNameGroups(
  nodes: Pick<GraphLayoutNodeInput, 'id' | 'label'>[]
): DuplicateNameGroup[] {
  const groups = new Map<string, DuplicateNameGroup>()

  nodes.forEach(node => {
    const key = normalizeDuplicateName(node.label)
    if (!key || key.startsWith('|')) return
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        nodeIds: [node.id],
        sampleLabel: node.label
      })
      return
    }
    const existing = groups.get(key)
    if (!existing) return
    existing.nodeIds.push(node.id)
  })

  return Array.from(groups.values())
    .filter(group => group.nodeIds.length > 1)
    .sort((left, right) => right.nodeIds.length - left.nodeIds.length)
}

export function buildDuplicateToastSignature(groups: DuplicateNameGroup[]): string {
  if (groups.length === 0) return ''
  return groups
    .map(group => `${group.key}:${group.nodeIds.length}`)
    .sort()
    .join('|')
}

export function supportsTextPreview(extension: string | undefined): boolean {
  if (!extension) return false
  return TEXT_PREVIEW_EXTENSIONS.has(extension.toLowerCase())
}

export function extractPreviewSnippet(content: string, maxChars = 160): string {
  const normalizedLines = content
    .replace(/\r/g, '\n')
    .split('\n')
    .map(line => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)

  const firstMeaningful = normalizedLines[0] ?? ''
  if (!firstMeaningful) return ''

  if (firstMeaningful.length <= maxChars) {
    return firstMeaningful
  }

  return `${firstMeaningful.slice(0, Math.max(0, maxChars - 3)).trimEnd()}...`
}

export function canDeleteGraphNode(
  node: Pick<GraphLayoutNodeInput, 'subtitle'> | undefined | null
): boolean {
  if (!node?.subtitle) return false
  return node.subtitle.trim().length > 0
}

export function inferFileExtension(path: string | undefined, fallbackLabel: string): string | undefined {
  const source = (path || fallbackLabel).trim().toLowerCase()
  if (!source) return undefined

  if (source.endsWith('.pptdeck.json')) return '.pptdeck.json'

  const slash = Math.max(source.lastIndexOf('/'), source.lastIndexOf('\\'))
  const fileName = slash >= 0 ? source.slice(slash + 1) : source
  const dot = fileName.lastIndexOf('.')
  if (dot < 0 || dot >= fileName.length - 1) return undefined
  return fileName.slice(dot)
}
