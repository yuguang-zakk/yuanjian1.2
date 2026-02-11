import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  CircleHelp,
  ExternalLink,
  PanelRightOpen,
  Pencil,
  RotateCcw,
  Search,
  Trash2,
  X,
  ZoomIn,
  ZoomOut
} from 'lucide-react'

import {
  type GraphDateFilter,
  type GraphEdgeRenderModel,
  type GraphLayoutEdgeInput,
  type GraphLayoutNode,
  type GraphLayoutNodeInput,
  type GraphNodePreview,
  type GraphTypeFilter,
  buildBezierEdgePath,
  canDeleteGraphNode,
  buildDuplicateToastSignature,
  buildTaperedEdgePolygon,
  computeLabelOpacity,
  createGraphLayout,
  detectDuplicateNameGroups,
  edgeStrokeWidth,
  hashString,
  matchesDateFilter,
  matchesTypeFilter
} from './graph-utils'

export type GraphNodeKind = GraphLayoutNodeInput['kind']

export interface GraphNode extends GraphLayoutNodeInput {}

export interface GraphEdge extends GraphLayoutEdgeInput {}

interface GraphViewProps {
  nodes: GraphNode[]
  edges: GraphEdge[]
  onOpenInMain?: (nodeId: string) => void
  onOpenInWorkspace?: (nodeId: string) => void
  onRenameNode?: (nodeId: string, nextName: string) => Promise<void> | void
  onDeleteNode?: (nodeId: string) => Promise<void> | void
  onRequestNodePreview?: (nodeId: string) => Promise<GraphNodePreview>
}

type ContextMenuState = {
  nodeId: string
  x: number
  y: number
}

const GRAPH_WIDTH = 1200
const GRAPH_HEIGHT = 720
const GRAPH_CENTER_X = GRAPH_WIDTH / 2
const GRAPH_CENTER_Y = GRAPH_HEIGHT / 2
const PREVIEW_DELAY_MS = 180
const DUPLICATE_TOAST_MS = 6000

const DATE_FILTER_LABELS: Record<GraphDateFilter, string> = {
  all: 'All time',
  week: 'This week',
  month: 'This month'
}

const TYPE_FILTER_LABELS: Record<GraphTypeFilter, string> = {
  all: 'All files',
  source: 'External PDFs',
  notes: 'Notes & writing',
  tasks: 'To-do / incomplete',
  presentation: 'Presentations',
  other: 'Other files'
}

const HELP_TONE_ROWS: Array<{ tone: GraphLayoutNode['tone']; label: string }> = [
  { tone: 'source', label: 'Source docs' },
  { tone: 'notes', label: 'Notes & writing' },
  { tone: 'tasks', label: 'Needs attention' },
  { tone: 'presentation', label: 'Presentation files' },
  { tone: 'other', label: 'Other files' }
]

function formatTimestamp(timestamp: number | undefined): string {
  if (!timestamp) return 'Unknown date'
  return new Date(timestamp).toLocaleDateString([], {
    month: 'short',
    day: 'numeric',
    year: 'numeric'
  })
}

function getSvgPoint(event: { clientX: number; clientY: number }, svg: SVGSVGElement) {
  const matrix = svg.getScreenCTM()
  if (!matrix) return null
  const point = svg.createSVGPoint()
  point.x = event.clientX
  point.y = event.clientY
  return point.matrixTransform(matrix.inverse())
}

function nodeGlyph(kind: GraphNodeKind) {
  if (kind === 'annotator') return 'P'
  if (kind === 'notebook') return 'N'
  if (kind === 'draw') return 'D'
  if (kind === 'doc') return 'W'
  if (kind === 'ppt') return 'S'
  return 'F'
}

function nodeKindLabel(kind: GraphNodeKind) {
  if (kind === 'annotator') return 'PDF source'
  if (kind === 'notebook') return 'Notebook'
  if (kind === 'draw') return 'Drawing'
  if (kind === 'doc') return 'Document'
  if (kind === 'ppt') return 'Presentation'
  return 'File'
}

function fallbackPreview(node: GraphLayoutNode | undefined): GraphNodePreview {
  const label = node ? nodeKindLabel(node.kind) : 'File'
  return {
    status: 'unavailable',
    snippet: `No text preview available for this ${label.toLowerCase()}.`
  }
}

function clampToRange(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value))
}

export const GraphView: React.FC<GraphViewProps> = ({
  nodes,
  edges,
  onOpenInMain,
  onOpenInWorkspace,
  onRenameNode,
  onDeleteNode,
  onRequestNodePreview
}) => {
  const [query, setQuery] = useState('')
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null)
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null)
  const [dateFilter, setDateFilter] = useState<GraphDateFilter>('all')
  const [typeFilter, setTypeFilter] = useState<GraphTypeFilter>('all')
  const [hideJson, setHideJson] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)
  const [zoomLevel, setZoomLevel] = useState(1)
  const [manualPositionById, setManualPositionById] = useState<Record<string, { x: number; y: number }>>({})
  const [previewNodeId, setPreviewNodeId] = useState<string | null>(null)
  const [previewAnchor, setPreviewAnchor] = useState<{ x: number; y: number } | null>(null)
  const [previewByNodeId, setPreviewByNodeId] = useState<Record<string, GraphNodePreview>>({})
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null)
  const [duplicateToastVisible, setDuplicateToastVisible] = useState(false)
  const [dismissedToastSignature, setDismissedToastSignature] = useState<string>('')

  const svgRef = useRef<SVGSVGElement | null>(null)
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef<{
    nodeId: string
    startX: number
    startY: number
    nodeX: number
    nodeY: number
    moved: boolean
  } | null>(null)
  const suppressClickRef = useRef(false)
  const hoverTimerRef = useRef<number | null>(null)
  const previewCacheRef = useRef<Map<string, GraphNodePreview>>(new Map())
  const previewPendingRef = useRef<Map<string, Promise<GraphNodePreview>>>(new Map())

  const normalizedQuery = query.trim().toLowerCase()

  const filteredNodes = useMemo(() => {
    const now = Date.now()
    return nodes.filter(
      node =>
        matchesTypeFilter(node, typeFilter, hideJson) &&
        matchesDateFilter(node, dateFilter, now)
    )
  }, [dateFilter, hideJson, nodes, typeFilter])

  const filteredNodeIds = useMemo(() => {
    return new Set(filteredNodes.map(node => node.id))
  }, [filteredNodes])

  useEffect(() => {
    if (selectedNodeId && !filteredNodeIds.has(selectedNodeId)) {
      setSelectedNodeId(null)
    }
    if (hoveredNodeId && !filteredNodeIds.has(hoveredNodeId)) {
      setHoveredNodeId(null)
    }
    if (previewNodeId && !filteredNodeIds.has(previewNodeId)) {
      setPreviewNodeId(null)
      setPreviewAnchor(null)
    }
  }, [filteredNodeIds, hoveredNodeId, previewNodeId, selectedNodeId])

  const visibleEdges = useMemo(() => {
    return edges.filter(edge => filteredNodeIds.has(edge.sourceId) && filteredNodeIds.has(edge.targetId))
  }, [edges, filteredNodeIds])

  const adjacency = useMemo(() => {
    const map = new Map<string, Set<string>>()
    filteredNodes.forEach(node => map.set(node.id, new Set<string>()))
    visibleEdges.forEach(edge => {
      map.get(edge.sourceId)?.add(edge.targetId)
      map.get(edge.targetId)?.add(edge.sourceId)
    })
    return map
  }, [filteredNodes, visibleEdges])

  const relationCountByNodeId = useMemo(() => {
    const map = new Map<string, number>()
    filteredNodes.forEach(node => {
      map.set(node.id, adjacency.get(node.id)?.size ?? 0)
    })
    return map
  }, [adjacency, filteredNodes])

  const matchedNodeIds = useMemo(() => {
    if (!normalizedQuery) return new Set<string>()
    return new Set(
      filteredNodes
        .filter(node => {
          const inLabel = node.label.toLowerCase().includes(normalizedQuery)
          const inSubtitle = (node.subtitle ?? '').toLowerCase().includes(normalizedQuery)
          return inLabel || inSubtitle
        })
        .map(node => node.id)
    )
  }, [filteredNodes, normalizedQuery])

  const searchContextNodeIds = useMemo(() => {
    if (!normalizedQuery) return new Set<string>()
    const set = new Set<string>()
    matchedNodeIds.forEach(nodeId => {
      set.add(nodeId)
      adjacency.get(nodeId)?.forEach(neighborId => set.add(neighborId))
    })
    return set
  }, [adjacency, matchedNodeIds, normalizedQuery])

  const baseLayout = useMemo(() => {
    return createGraphLayout(filteredNodes, visibleEdges, GRAPH_WIDTH, GRAPH_HEIGHT)
  }, [filteredNodes, visibleEdges])

  useEffect(() => {
    setManualPositionById(previous => {
      const validIds = new Set(baseLayout.map(node => node.id))
      const next: Record<string, { x: number; y: number }> = {}
      let changed = false
      Object.entries(previous).forEach(([nodeId, position]) => {
        if (!validIds.has(nodeId)) {
          changed = true
          return
        }
        next[nodeId] = position
      })
      if (!changed && Object.keys(next).length === Object.keys(previous).length) {
        return previous
      }
      return next
    })
  }, [baseLayout])

  const positionedNodes = useMemo(() => {
    return baseLayout.map(node => {
      const manual = manualPositionById[node.id]
      if (!manual) return node
      return {
        ...node,
        x: manual.x,
        y: manual.y
      }
    })
  }, [baseLayout, manualPositionById])

  const positionedById = useMemo(() => {
    const map = new Map<string, GraphLayoutNode>()
    positionedNodes.forEach(node => {
      map.set(node.id, node)
    })
    return map
  }, [positionedNodes])

  const focusNodeId = hoveredNodeId ?? selectedNodeId

  const focusContextNodeIds = useMemo(() => {
    if (!focusNodeId) return new Set<string>()
    const set = new Set<string>([focusNodeId])
    adjacency.get(focusNodeId)?.forEach(nodeId => set.add(nodeId))
    return set
  }, [adjacency, focusNodeId])

  const displayContextNodeIds = useMemo(() => {
    if (focusNodeId) return focusContextNodeIds
    if (normalizedQuery) return searchContextNodeIds
    return new Set(filteredNodes.map(node => node.id))
  }, [filteredNodes, focusContextNodeIds, focusNodeId, normalizedQuery, searchContextNodeIds])

  const selectedNode = selectedNodeId ? positionedById.get(selectedNodeId) ?? null : null

  const duplicateGroups = useMemo(() => {
    return detectDuplicateNameGroups(filteredNodes)
  }, [filteredNodes])

  const duplicateNodeIds = useMemo(() => {
    const set = new Set<string>()
    duplicateGroups.forEach(group => {
      group.nodeIds.forEach(nodeId => set.add(nodeId))
    })
    return set
  }, [duplicateGroups])

  const duplicateToastSignature = useMemo(() => {
    return buildDuplicateToastSignature(duplicateGroups)
  }, [duplicateGroups])

  useEffect(() => {
    if (!duplicateToastSignature) {
      setDuplicateToastVisible(false)
      return
    }
    if (dismissedToastSignature === duplicateToastSignature) {
      setDuplicateToastVisible(false)
      return
    }
    setDuplicateToastVisible(true)
    const timer = window.setTimeout(() => {
      setDuplicateToastVisible(false)
    }, DUPLICATE_TOAST_MS)
    return () => window.clearTimeout(timer)
  }, [dismissedToastSignature, duplicateToastSignature])

  const edgeRenderModels = useMemo<GraphEdgeRenderModel[]>(() => {
    const models: GraphEdgeRenderModel[] = []
    visibleEdges.forEach(edge => {
      const source = positionedById.get(edge.sourceId)
      const target = positionedById.get(edge.targetId)
      if (!source || !target) return
      const startWidth = edgeStrokeWidth(edge.weight)
      const endWidth = Math.max(0.9, startWidth * 0.52)
      models.push({
        id: edge.id,
        sourceId: edge.sourceId,
        targetId: edge.targetId,
        bezierPath: buildBezierEdgePath({
          sourceX: source.x,
          sourceY: source.y,
          targetX: target.x,
          targetY: target.y,
          sourceTone: source.tone,
          targetTone: target.tone
        }),
        taperedPath: buildTaperedEdgePolygon({
          sourceX: source.x,
          sourceY: source.y,
          targetX: target.x,
          targetY: target.y,
          sourceTone: source.tone,
          targetTone: target.tone,
          startWidth,
          endWidth
        }),
        sourceX: source.x,
        sourceY: source.y,
        targetX: target.x,
        targetY: target.y,
        startWidth,
        endWidth
      })
    })
    return models
  }, [positionedById, visibleEdges])

  const labelOpacity = computeLabelOpacity(zoomLevel)

  const viewportTransform = useMemo(() => {
    const offsetX = GRAPH_CENTER_X * (1 - zoomLevel)
    const offsetY = GRAPH_CENTER_Y * (1 - zoomLevel)
    return `translate(${offsetX} ${offsetY}) scale(${zoomLevel})`
  }, [zoomLevel])

  const mutedGraph = focusNodeId ? focusContextNodeIds.size > 0 : normalizedQuery.length > 0

  const resetView = useCallback(() => {
    setZoomLevel(1)
    setManualPositionById({})
  }, [])

  const clearHoverTimer = useCallback(() => {
    if (hoverTimerRef.current) {
      window.clearTimeout(hoverTimerRef.current)
      hoverTimerRef.current = null
    }
  }, [])

  useEffect(() => {
    return () => {
      clearHoverTimer()
    }
  }, [clearHoverTimer])

  const handleNodeRename = useCallback(
    async (nodeId: string) => {
      if (!onRenameNode) return
      const node = positionedById.get(nodeId)
      if (!node) return
      const nextName = window.prompt('Rename file', node.label)
      if (!nextName || !nextName.trim()) return
      const trimmedName = nextName.trim()
      if (trimmedName === node.label) return
      try {
        await onRenameNode(nodeId, trimmedName)
      } catch (error) {
        console.error('Failed to rename from graph:', error)
      }
    },
    [onRenameNode, positionedById]
  )

  const handleNodeDelete = useCallback(
    async (nodeId: string) => {
      if (!onDeleteNode) return
      const node = positionedById.get(nodeId)
      if (!node) return
      const confirmed = window.confirm(
        `Delete "${node.label}" permanently?\n\nThis action cannot be undone.`
      )
      if (!confirmed) return
      try {
        await onDeleteNode(nodeId)
        if (selectedNodeId === nodeId) {
          setSelectedNodeId(null)
        }
        setContextMenu(null)
      } catch (error) {
        console.error('Failed to delete from graph:', error)
      }
    },
    [onDeleteNode, positionedById, selectedNodeId]
  )

  const toGraphPoint = useCallback(
    (event: { clientX: number; clientY: number }) => {
      const svg = svgRef.current
      if (!svg) return null
      const screenPoint = getSvgPoint(event, svg)
      if (!screenPoint) return null
      const offsetX = GRAPH_CENTER_X * (1 - zoomLevel)
      const offsetY = GRAPH_CENTER_Y * (1 - zoomLevel)
      return {
        x: (screenPoint.x - offsetX) / zoomLevel,
        y: (screenPoint.y - offsetY) / zoomLevel
      }
    },
    [zoomLevel]
  )

  const beginDrag = useCallback(
    (event: React.PointerEvent<SVGGElement>, node: GraphLayoutNode) => {
      if (event.button !== 0) return
      const point = toGraphPoint(event)
      if (!point) return
      dragRef.current = {
        nodeId: node.id,
        startX: point.x,
        startY: point.y,
        nodeX: node.x,
        nodeY: node.y,
        moved: false
      }
      svgRef.current?.setPointerCapture(event.pointerId)
      event.preventDefault()
      event.stopPropagation()
    },
    [toGraphPoint]
  )

  const handleSvgPointerMove = useCallback(
    (event: React.PointerEvent<SVGSVGElement>) => {
      const drag = dragRef.current
      if (!drag) return
      const point = toGraphPoint(event)
      if (!point) return
      const deltaX = point.x - drag.startX
      const deltaY = point.y - drag.startY
      if (!drag.moved && (Math.abs(deltaX) > 1.5 || Math.abs(deltaY) > 1.5)) {
        drag.moved = true
      }
      setManualPositionById(previous => ({
        ...previous,
        [drag.nodeId]: {
          x: drag.nodeX + deltaX,
          y: drag.nodeY + deltaY
        }
      }))
    },
    [toGraphPoint]
  )

  const handleSvgPointerUp = useCallback(() => {
    if (dragRef.current?.moved) {
      suppressClickRef.current = true
    }
    dragRef.current = null
  }, [])

  const handleSvgWheel = useCallback((event: React.WheelEvent<SVGSVGElement>) => {
    if (!event.metaKey && !event.ctrlKey) return
    event.preventDefault()
    const direction = Math.sign(event.deltaY)
    setZoomLevel(previous => {
      const candidate = direction > 0 ? previous - 0.08 : previous + 0.08
      return Math.max(0.62, Math.min(1.48, candidate))
    })
  }, [])

  const getPreviewForNode = useCallback(
    async (nodeId: string): Promise<GraphNodePreview> => {
      const cached = previewCacheRef.current.get(nodeId)
      if (cached) return cached

      const pending = previewPendingRef.current.get(nodeId)
      if (pending) return pending

      const node = positionedById.get(nodeId)
      const nextPromise = (async () => {
        if (!node || !onRequestNodePreview) {
          return fallbackPreview(node)
        }
        try {
          const preview = await onRequestNodePreview(nodeId)
          if (!preview?.snippet) {
            return fallbackPreview(node)
          }
          return preview
        } catch {
          return fallbackPreview(node)
        }
      })()

      previewPendingRef.current.set(nodeId, nextPromise)

      try {
        const resolved = await nextPromise
        previewCacheRef.current.set(nodeId, resolved)
        return resolved
      } finally {
        previewPendingRef.current.delete(nodeId)
      }
    },
    [onRequestNodePreview, positionedById]
  )

  useEffect(() => {
    if (!previewNodeId) return
    let active = true
    void (async () => {
      const preview = await getPreviewForNode(previewNodeId)
      if (!active) return
      setPreviewByNodeId(previous => {
        const prior = previous[previewNodeId]
        if (prior && prior.snippet === preview.snippet && prior.status === preview.status) {
          return previous
        }
        return {
          ...previous,
          [previewNodeId]: preview
        }
      })
    })()
    return () => {
      active = false
    }
  }, [getPreviewForNode, previewNodeId])

  const setHoverAnchorFromEvent = useCallback((event: { clientX: number; clientY: number }) => {
    const wrap = wrapRef.current
    if (!wrap) return
    const rect = wrap.getBoundingClientRect()
    setPreviewAnchor({
      x: clampToRange(event.clientX - rect.left, 8, rect.width - 8),
      y: clampToRange(event.clientY - rect.top, 8, rect.height - 8)
    })
  }, [])

  const handleNodeMouseEnter = useCallback(
    (event: React.MouseEvent<SVGGElement>, nodeId: string) => {
      setHoveredNodeId(nodeId)
      setHoverAnchorFromEvent(event)
      clearHoverTimer()
      hoverTimerRef.current = window.setTimeout(() => {
        setPreviewNodeId(nodeId)
      }, PREVIEW_DELAY_MS)
    },
    [clearHoverTimer, setHoverAnchorFromEvent]
  )

  const handleNodeMouseMove = useCallback(
    (event: React.MouseEvent<SVGGElement>, nodeId: string) => {
      if (previewNodeId !== nodeId) return
      setHoverAnchorFromEvent(event)
    },
    [previewNodeId, setHoverAnchorFromEvent]
  )

  const handleNodeMouseLeave = useCallback(
    (nodeId: string) => {
      clearHoverTimer()
      setHoveredNodeId(previous => (previous === nodeId ? null : previous))
      setPreviewNodeId(previous => (previous === nodeId ? null : previous))
      setPreviewAnchor(previous => (previewNodeId === nodeId ? null : previous))
    },
    [clearHoverTimer, previewNodeId]
  )

  const handleNodeContextMenu = useCallback(
    (event: React.MouseEvent<SVGGElement>, nodeId: string) => {
      event.preventDefault()
      event.stopPropagation()
      const wrap = wrapRef.current
      if (!wrap) return
      const rect = wrap.getBoundingClientRect()
      setSelectedNodeId(nodeId)
      setContextMenu({
        nodeId,
        x: clampToRange(event.clientX - rect.left, 8, rect.width - 8),
        y: clampToRange(event.clientY - rect.top, 8, rect.height - 8)
      })
    },
    []
  )

  useEffect(() => {
    const handleWindowPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      if (target?.closest('.graph-context-menu')) return
      setContextMenu(null)
      if (!target?.closest('.graph-help-popover') && !target?.closest('.graph-help-btn')) {
        setHelpOpen(false)
      }
    }

    const handleWindowKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setContextMenu(null)
        setHelpOpen(false)
      }
    }

    window.addEventListener('pointerdown', handleWindowPointerDown)
    window.addEventListener('keydown', handleWindowKeyDown)
    return () => {
      window.removeEventListener('pointerdown', handleWindowPointerDown)
      window.removeEventListener('keydown', handleWindowKeyDown)
    }
  }, [])

  const previewNode = previewNodeId ? positionedById.get(previewNodeId) ?? null : null
  const previewData = previewNodeId ? previewByNodeId[previewNodeId] : undefined

  const selectedRelationCount = selectedNode
    ? relationCountByNodeId.get(selectedNode.id) ?? 0
    : 0

  const contextNode = contextMenu ? positionedById.get(contextMenu.nodeId) ?? null : null
  const contextNodeHasPath = canDeleteGraphNode(contextNode)
  const canDeleteContextNode = Boolean(onDeleteNode && contextNodeHasPath)

  return (
    <section className="graph-view" data-tone="soft-atmosphere">
      <div className="graph-canvas-wrap" ref={wrapRef}>
        <svg
          ref={svgRef}
          className="graph-canvas"
          viewBox={`0 0 ${GRAPH_WIDTH} ${GRAPH_HEIGHT}`}
          role="img"
          aria-label="File relationship graph"
          onPointerMove={handleSvgPointerMove}
          onPointerUp={handleSvgPointerUp}
          onPointerCancel={handleSvgPointerUp}
          onWheel={handleSvgWheel}
        >
          <defs>
            <radialGradient id="graph-bg-glow" cx="50%" cy="45%" r="70%">
              <stop offset="0%" stopColor="var(--graph-bg-overlay-1)" />
              <stop offset="65%" stopColor="var(--graph-bg-overlay-2)" />
              <stop offset="100%" stopColor="transparent" />
            </radialGradient>
            {edgeRenderModels.map(model => {
              const gradientId = `graph-vine-${hashString(model.id)}`
              return (
                <linearGradient
                  key={model.id}
                  id={gradientId}
                  gradientUnits="userSpaceOnUse"
                  x1={model.sourceX}
                  y1={model.sourceY}
                  x2={model.targetX}
                  y2={model.targetY}
                >
                  <stop offset="0%" stopColor="var(--graph-edge-color)" stopOpacity="0.3" />
                  <stop offset="100%" stopColor="var(--graph-edge-color)" stopOpacity="0.14" />
                </linearGradient>
              )
            })}
          </defs>

          <rect x={0} y={0} width={GRAPH_WIDTH} height={GRAPH_HEIGHT} fill="url(#graph-bg-glow)" />

          <g className="graph-viewport" transform={viewportTransform}>
            {edgeRenderModels.map(model => {
              const activeByFocus =
                !!focusNodeId && (model.sourceId === focusNodeId || model.targetId === focusNodeId)
              const activeBySearch =
                !focusNodeId &&
                normalizedQuery.length > 0 &&
                (matchedNodeIds.has(model.sourceId) || matchedNodeIds.has(model.targetId))
              const activeByDefault = !focusNodeId && normalizedQuery.length === 0
              const active = activeByFocus || activeBySearch || activeByDefault
              const gradientId = `graph-vine-${hashString(model.id)}`

              return (
                <g key={model.id}>
                  <path
                    d={model.taperedPath}
                    className={`graph-edge-vine ${active ? 'active' : 'muted'}`}
                    fill={`url(#${gradientId})`}
                  />
                  <path
                    d={model.bezierPath}
                    className={`graph-edge-vine-guide ${active ? 'active' : 'muted'}`}
                  />
                </g>
              )
            })}

            {positionedNodes.map(node => {
              const inContext = displayContextNodeIds.has(node.id)
              const muted = mutedGraph && !inContext
              const selected = selectedNodeId === node.id
              const needsAttention = duplicateNodeIds.has(node.id) || node.incomplete
              const pillWidth = node.pillWidth
              const halfPill = pillWidth * 0.5

              return (
                <g
                  key={node.id}
                  className={`graph-node ${muted ? 'muted' : 'active'} ${selected ? 'selected' : ''}`}
                  transform={`translate(${node.x}, ${node.y})`}
                  onPointerDown={event => beginDrag(event, node)}
                  onClick={() => {
                    if (suppressClickRef.current) {
                      suppressClickRef.current = false
                      return
                    }
                    setSelectedNodeId(node.id)
                  }}
                  onContextMenu={event => handleNodeContextMenu(event, node.id)}
                  onDoubleClick={event => {
                    event.preventDefault()
                    event.stopPropagation()
                    void handleNodeRename(node.id)
                  }}
                  onMouseEnter={event => handleNodeMouseEnter(event, node.id)}
                  onMouseMove={event => handleNodeMouseMove(event, node.id)}
                  onMouseLeave={() => handleNodeMouseLeave(node.id)}
                >
                  <title>{node.label}</title>

                  <rect
                    x={-halfPill}
                    y={-17}
                    width={pillWidth}
                    height={34}
                    rx={17}
                    className="graph-node-pill"
                    data-tone={node.tone}
                  />

                  <circle cx={-halfPill + 16} cy={0} r={10} className="graph-node-glyph" data-tone={node.tone} />
                  <text x={-halfPill + 16} y={4.1} className="graph-node-glyph-text">
                    {nodeGlyph(node.kind)}
                  </text>

                  <text
                    className="graph-node-label-pill"
                    x={-halfPill + 32}
                    y={4}
                    style={{ opacity: labelOpacity }}
                  >
                    {node.shortLabel}
                  </text>

                  {needsAttention && (
                    <circle
                      className="graph-node-attention-dot"
                      cx={halfPill - 9}
                      cy={-10}
                      r={4.4}
                    />
                  )}
                </g>
              )
            })}
          </g>
        </svg>

        <div className="graph-top-island">
          <div className="graph-island-title">Workspace Orchard</div>
          <div className="graph-controls-row">
            <label className="graph-search-field">
              <Search size={14} />
              <input
                value={query}
                onChange={event => setQuery(event.target.value)}
                placeholder="Search and highlight context"
              />
            </label>

            <label className="graph-filter-pill">
              <span>Date</span>
              <select
                value={dateFilter}
                onChange={event => setDateFilter(event.target.value as GraphDateFilter)}
              >
                {Object.entries(DATE_FILTER_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>

            <label className="graph-filter-pill">
              <span>Type</span>
              <select
                value={typeFilter}
                onChange={event => setTypeFilter(event.target.value as GraphTypeFilter)}
              >
                {Object.entries(TYPE_FILTER_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>

            <label className="graph-toggle-pill" title="Hide JSON files from graph">
              <input
                type="checkbox"
                checked={hideJson}
                onChange={event => setHideJson(event.target.checked)}
              />
              Hide JSON
            </label>

            <div className="graph-zoom-group">
              <button
                type="button"
                className="graph-icon-btn"
                onClick={() => setZoomLevel(previous => Math.max(0.62, previous - 0.08))}
                aria-label="Zoom out"
              >
                <ZoomOut size={14} />
              </button>
              <span className="graph-zoom-readout">{Math.round(zoomLevel * 100)}%</span>
              <button
                type="button"
                className="graph-icon-btn"
                onClick={() => setZoomLevel(previous => Math.min(1.48, previous + 0.08))}
                aria-label="Zoom in"
              >
                <ZoomIn size={14} />
              </button>
              <button
                type="button"
                className="graph-icon-btn"
                onClick={resetView}
                aria-label="Reset graph view"
                title="Reset zoom and dragged positions"
              >
                <RotateCcw size={14} />
              </button>
              <button
                type="button"
                className="graph-help-btn"
                onClick={() => setHelpOpen(previous => !previous)}
                aria-label="Open graph help"
                title="Graph help"
              >
                <CircleHelp size={15} />
              </button>
            </div>
          </div>

          {helpOpen && (
            <div className="graph-help-popover">
              <p>Organic layout: select to focus neighbors, drag to reposition, right-click for actions.</p>
              <div className="graph-help-list">
                {HELP_TONE_ROWS.map(row => (
                  <div key={row.tone} className="graph-help-row">
                    <span className="graph-help-swatch" data-tone={row.tone} />
                    <span>{row.label}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {previewNode && previewAnchor && (
          <div
            className="graph-hover-card"
            style={{
              left: `${previewAnchor.x + 12}px`,
              top: `${previewAnchor.y + 14}px`
            }}
          >
            <div className="graph-hover-card-title">{previewNode.label}</div>
            <div className="graph-hover-card-meta">
              <span>{nodeKindLabel(previewNode.kind)}</span>
              <span>{relationCountByNodeId.get(previewNode.id) ?? 0} links</span>
            </div>
            <div className="graph-hover-card-meta">
              <span>Updated {formatTimestamp(previewNode.updatedAt)}</span>
            </div>
            <div className="graph-hover-card-path">{previewNode.subtitle ?? 'Unknown path'}</div>
            <div className="graph-hover-card-snippet" data-status={previewData?.status ?? 'unavailable'}>
              {previewData?.snippet ?? 'Loading preview...'}
            </div>
          </div>
        )}

        {contextMenu && contextNode && (
          <div
            className="graph-context-menu"
            style={{
              left: `${contextMenu.x}px`,
              top: `${contextMenu.y}px`
            }}
          >
            <button type="button" className="graph-context-item" onClick={() => {
              onOpenInMain?.(contextNode.id)
              setContextMenu(null)
            }}>
              <ExternalLink size={13} />
              Open in main
            </button>
            <button type="button" className="graph-context-item" onClick={() => {
              onOpenInWorkspace?.(contextNode.id)
              setContextMenu(null)
            }}>
              <PanelRightOpen size={13} />
              Open in workspace
            </button>
            <button type="button" className="graph-context-item" onClick={() => {
              void handleNodeRename(contextNode.id)
              setContextMenu(null)
            }}>
              <Pencil size={13} />
              Rename
            </button>
            <div className="graph-context-divider" />
            <button
              type="button"
              className={`graph-context-item danger ${canDeleteContextNode ? '' : 'disabled'}`}
              disabled={!canDeleteContextNode}
              onClick={() => {
                if (!canDeleteContextNode) return
                void handleNodeDelete(contextNode.id)
              }}
            >
              <Trash2 size={13} />
              Delete
            </button>
          </div>
        )}

        {duplicateToastVisible && duplicateGroups.length > 0 && (
          <div className="graph-toast" role="status">
            <div>
              Duplicate versions detected. Right-click nodes to rename or delete quickly.
            </div>
            <button
              type="button"
              aria-label="Dismiss duplicate toast"
              onClick={() => {
                setDuplicateToastVisible(false)
                setDismissedToastSignature(duplicateToastSignature)
              }}
            >
              <X size={13} />
            </button>
          </div>
        )}

        <div className="graph-bottom-island">
          <div className="graph-bottom-stats">
            <span className="graph-bottom-chip">{filteredNodes.length} files</span>
            <span className="graph-bottom-chip">{visibleEdges.length} relations</span>
            <span className="graph-bottom-chip">{duplicateGroups.length} duplicate groups</span>
          </div>

          {selectedNode ? (
            <div className="graph-bottom-selected">
              <div className="graph-bottom-selected-meta">
                <strong>{selectedNode.label}</strong>
                <span>
                  {selectedRelationCount} direct links · Updated {formatTimestamp(selectedNode.updatedAt)}
                </span>
              </div>
              <div className="graph-bottom-actions">
                <button type="button" className="graph-mini-btn" onClick={() => onOpenInMain?.(selectedNode.id)}>
                  <ExternalLink size={13} />
                  Main
                </button>
                <button
                  type="button"
                  className="graph-mini-btn"
                  onClick={() => onOpenInWorkspace?.(selectedNode.id)}
                >
                  <PanelRightOpen size={13} />
                  Workspace
                </button>
                <button type="button" className="graph-mini-btn" onClick={() => void handleNodeRename(selectedNode.id)}>
                  <Pencil size={13} />
                  Rename
                </button>
              </div>
            </div>
          ) : (
            <div className="graph-bottom-selected graph-bottom-hint">
              Select a node to focus context. Right-click for rename/delete actions.
            </div>
          )}
        </div>
      </div>
    </section>
  )
}
