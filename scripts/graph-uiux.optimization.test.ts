import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildBezierEdgePath,
  buildDuplicateToastSignature,
  buildTaperedEdgePolygon,
  canDeleteGraphNode,
  computeLabelOpacity,
  createGraphLayout,
  detectDuplicateNameGroups,
  edgeStrokeWidth,
  extractPreviewSnippet,
  matchesDateFilter,
  matchesTypeFilter,
  supportsTextPreview,
  truncateGraphLabel
} from '../src/components/LandingPage/components/graph-utils.ts'

test('truncateGraphLabel preserves extension and readability', () => {
  const longLabel = 'GRE_Study_Plan_Mathematics_February_2026_Final_Version.pdf'
  const truncated = truncateGraphLabel(longLabel, 24)

  assert.ok(truncated.endsWith('pdf'))
  assert.ok(truncated.includes('...'))
  assert.ok(truncated.startsWith('GRE_Study_'))
  assert.ok(truncated.length <= 24)
})

test('detectDuplicateNameGroups finds copy-style version debt', () => {
  const duplicates = detectDuplicateNameGroups([
    { id: 'a', label: 'project-notes (1) (1) (1).pdf' },
    { id: 'b', label: 'project-notes.pdf' },
    { id: 'c', label: 'plan copy 2.pdf' },
    { id: 'd', label: 'plan.pdf' },
    { id: 'e', label: 'unique.pdf' }
  ])

  assert.equal(duplicates.length, 2)
  assert.ok(duplicates.some(group => group.nodeIds.includes('a') && group.nodeIds.includes('b')))
  assert.ok(duplicates.some(group => group.nodeIds.includes('c') && group.nodeIds.includes('d')))
})

test('edgeStrokeWidth increases with weight for semantic hierarchy', () => {
  const base = edgeStrokeWidth(1)
  const medium = edgeStrokeWidth(3)
  const heavy = edgeStrokeWidth(10)

  assert.ok(base < medium)
  assert.ok(medium < heavy)
})

test('computeLabelOpacity fades labels as zoom decreases', () => {
  assert.equal(computeLabelOpacity(1), 1)
  assert.equal(computeLabelOpacity(0.72), 0)
  assert.ok(computeLabelOpacity(0.86) > 0 && computeLabelOpacity(0.86) < 1)
})

test('type and date filters support practical graph controls', () => {
  const now = Date.now()
  const noteNode = {
    kind: 'notebook' as const,
    label: 'Research notebook',
    subtitle: 'notes/research.json',
    fileExtension: '.json'
  }

  assert.equal(matchesTypeFilter(noteNode, 'notes', false), true)
  assert.equal(matchesTypeFilter(noteNode, 'notes', true), false)

  assert.equal(matchesDateFilter({ updatedAt: now - 2 * 24 * 60 * 60 * 1000 }, 'week', now), true)
  assert.equal(matchesDateFilter({ updatedAt: now - 12 * 24 * 60 * 60 * 1000 }, 'week', now), false)
  assert.equal(matchesDateFilter({ createdAt: now - 20 * 24 * 60 * 60 * 1000 }, 'month', now), true)
})

test('createGraphLayout resolves label collisions for dense lane', () => {
  const denseNodes = Array.from({ length: 18 }, (_, index) => ({
    id: `node-${index}`,
    kind: 'notebook' as const,
    label: `GRE_Study_Plan_${index}_with_really_long_filename_suffix_for_collision_test.pdf`,
    subtitle: `notes/${index}.json`
  }))

  const denseEdges = denseNodes.slice(1).map((node, index) => ({
    id: `edge-${index}`,
    sourceId: denseNodes[0].id,
    targetId: node.id,
    updatedAt: Date.now(),
    weight: index % 3 === 0 ? 3 : 1
  }))

  const layout = createGraphLayout(denseNodes, denseEdges, 1200, 720)

  for (let i = 0; i < layout.length; i += 1) {
    for (let j = i + 1; j < layout.length; j += 1) {
      const left = layout[i]
      const right = layout[j]

      const leftBounds = {
        left: left.x - left.radius - 10,
        right: left.x + left.radius + 16 + left.labelWidth,
        top: left.y - Math.max(left.radius, left.labelHeight * 0.5) - 6,
        bottom: left.y + Math.max(left.radius, left.labelHeight * 0.5) + 6
      }

      const rightBounds = {
        left: right.x - right.radius - 10,
        right: right.x + right.radius + 16 + right.labelWidth,
        top: right.y - Math.max(right.radius, right.labelHeight * 0.5) - 6,
        bottom: right.y + Math.max(right.radius, right.labelHeight * 0.5) + 6
      }

      const overlapX = Math.min(leftBounds.right, rightBounds.right) - Math.max(leftBounds.left, rightBounds.left)
      const overlapY = Math.min(leftBounds.bottom, rightBounds.bottom) - Math.max(leftBounds.top, rightBounds.top)
      const overlapArea = Math.max(0, overlapX) * Math.max(0, overlapY)

      assert.ok(
        overlapX <= 8 || overlapY <= 8 || overlapArea <= 48,
        `Nodes overlap too much: ${left.id} and ${right.id}`
      )
    }
  }
})

test('buildBezierEdgePath returns deterministic cubic path geometry', () => {
  const path = buildBezierEdgePath({
    sourceX: 100,
    sourceY: 100,
    targetX: 420,
    targetY: 280,
    sourceTone: 'source',
    targetTone: 'notes'
  })

  assert.equal(path, 'M 100.00 100.00 C 208.80 89.56 311.20 284.64 420.00 280.00')
})

test('buildTaperedEdgePolygon narrows branch thickness towards target', () => {
  const polygon = buildTaperedEdgePolygon({
    sourceX: 120,
    sourceY: 120,
    targetX: 430,
    targetY: 265,
    sourceTone: 'source',
    targetTone: 'notes',
    startWidth: 8,
    endWidth: 3,
    sampleCount: 12
  })

  const numbers = polygon.match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? []
  const points: Array<{ x: number; y: number }> = []
  for (let index = 0; index < numbers.length; index += 2) {
    points.push({ x: numbers[index], y: numbers[index + 1] })
  }

  assert.ok(points.length >= 27)

  const sourceLeft = points[0]
  const sourceRight = points[points.length - 1]
  const targetLeft = points[13]
  const targetRight = points[14]

  const sourceWidth = Math.hypot(sourceLeft.x - sourceRight.x, sourceLeft.y - sourceRight.y)
  const targetWidth = Math.hypot(targetLeft.x - targetRight.x, targetLeft.y - targetRight.y)

  assert.ok(sourceWidth > targetWidth)
  assert.ok(targetWidth > 0)
})

test('buildDuplicateToastSignature is stable by group key and count', () => {
  const groups = [
    { key: 'alpha|.pdf', nodeIds: ['a', 'b'], sampleLabel: 'alpha.pdf' },
    { key: 'beta|.pdf', nodeIds: ['c', 'd', 'e'], sampleLabel: 'beta.pdf' }
  ]

  const signatureA = buildDuplicateToastSignature(groups)
  const signatureB = buildDuplicateToastSignature([...groups].reverse())
  const signatureChanged = buildDuplicateToastSignature([
    { key: 'alpha|.pdf', nodeIds: ['a', 'b'], sampleLabel: 'alpha.pdf' },
    { key: 'beta|.pdf', nodeIds: ['c', 'd'], sampleLabel: 'beta.pdf' }
  ])

  assert.equal(signatureA, signatureB)
  assert.notEqual(signatureA, signatureChanged)
  assert.equal(buildDuplicateToastSignature([]), '')
})

test('preview helpers extract snippets and gate unsupported file types', () => {
  const snippet = extractPreviewSnippet('\n\n  First meaningful line for preview   \nSecond line', 160)
  const longSnippet = extractPreviewSnippet(
    'A very long first line that should be trimmed to fit within the configured preview width limit for the hover card.',
    52
  )

  assert.equal(snippet, 'First meaningful line for preview')
  assert.ok(longSnippet.endsWith('...'))
  assert.ok(longSnippet.length <= 52)
  assert.equal(supportsTextPreview('.md'), true)
  assert.equal(supportsTextPreview('.PPTDECK.JSON'), true)
  assert.equal(supportsTextPreview('.pdf'), false)
})

test('canDeleteGraphNode requires a concrete node path', () => {
  assert.equal(canDeleteGraphNode(undefined), false)
  assert.equal(canDeleteGraphNode({ subtitle: '' }), false)
  assert.equal(canDeleteGraphNode({ subtitle: '   ' }), false)
  assert.equal(canDeleteGraphNode({ subtitle: 'notes/graph.md' }), true)
})
