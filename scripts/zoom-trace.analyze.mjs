#!/usr/bin/env node

import { readFile } from 'fs/promises'
import { basename, resolve } from 'path'

const toFinite = (value, fallback = 0) => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

const percentile = (sortedValues, p) => {
  if (sortedValues.length === 0) return null
  if (sortedValues.length === 1) return sortedValues[0]
  const rank = (sortedValues.length - 1) * p
  const low = Math.floor(rank)
  const high = Math.ceil(rank)
  if (low === high) return sortedValues[low]
  const ratio = rank - low
  return sortedValues[low] + (sortedValues[high] - sortedValues[low]) * ratio
}

const summarizeSeries = (values) => {
  if (!Array.isArray(values) || values.length === 0) {
    return { count: 0, median: null, p95: null, min: null, max: null }
  }
  const sorted = values
    .map((value) => toFinite(value, Number.NaN))
    .filter((value) => Number.isFinite(value))
    .sort((a, b) => a - b)
  if (sorted.length === 0) {
    return { count: 0, median: null, p95: null, min: null, max: null }
  }
  return {
    count: sorted.length,
    median: percentile(sorted, 0.5),
    p95: percentile(sorted, 0.95),
    min: sorted[0],
    max: sorted[sorted.length - 1]
  }
}

const asTimestamp = (event) =>
  Number.isFinite(Number(event?.absTsMs)) ? Number(event.absTsMs) : toFinite(event?.ts, 0)

const analyzeTrace = (trace, filePath) => {
  const events = Array.isArray(trace?.events) ? trace.events : []
  const inputDebugEvents = events.filter(
    (event) =>
      event &&
      typeof event === 'object' &&
      event.type === 'input-debug' &&
      typeof event.inputChannel === 'string'
  )

  if (inputDebugEvents.length === 0) {
    return {
      file: filePath,
      traceName: typeof trace?.name === 'string' ? trace.name : basename(filePath),
      status: 'insufficient-input-debug',
      reason:
        'Trace does not include `input-debug` events. Capture with zoom input debug enabled and re-export.'
    }
  }

  const wheelEvents = inputDebugEvents.filter((event) => event.inputChannel === 'wheel')
  const wheelApplyEvents = wheelEvents
    .filter((event) => event.inputAllowed === true && event.inputReason === 'apply')
    .sort((a, b) => asTimestamp(a) - asTimestamp(b))
  const wheelPromoteEvents = wheelEvents.filter(
    (event) => event.inputAllowed === true && event.inputReason === 'promote-wheel'
  )

  const pinchWindowWheelEvents = wheelEvents.filter(
    (event) => event.inputWheelMode === 'trackpad-pinch' || event.latchedContinuation === true
  )
  const ctrlZeroInsidePinch = pinchWindowWheelEvents.filter((event) => event.ctrlKey === false).length
  const ctrlZeroPctInsidePinch =
    pinchWindowWheelEvents.length > 0
      ? (ctrlZeroInsidePinch / pinchWindowWheelEvents.length) * 100
      : 0

  const interactionApplyMap = new Map()
  const interactionPromoteMap = new Map()
  for (const event of wheelApplyEvents) {
    const interactionId = toFinite(event.inputInteractionId, 0)
    if (interactionId <= 0) continue
    const bucket = interactionApplyMap.get(interactionId) ?? []
    bucket.push(event)
    interactionApplyMap.set(interactionId, bucket)
  }
  for (const event of wheelPromoteEvents) {
    const interactionId = toFinite(event.inputInteractionId, 0)
    if (interactionId <= 0) continue
    interactionPromoteMap.set(interactionId, (interactionPromoteMap.get(interactionId) ?? 0) + 1)
  }

  const interactionIds = Array.from(interactionApplyMap.keys()).sort((a, b) => a - b)
  const packetsPerInteraction = []
  let continuityOkInteractions = 0
  let interactionsWithThreePlusPackets = 0
  const continuityBreaks = []

  for (const interactionId of interactionIds) {
    const bucket = (interactionApplyMap.get(interactionId) ?? []).sort(
      (a, b) => asTimestamp(a) - asTimestamp(b)
    )
    const packetSeries = bucket.map((event, index) => {
      const explicit = Number(event.inputWheelPacketCount)
      return Number.isFinite(explicit) && explicit > 0 ? explicit : index + 1
    })
    const packetMax = packetSeries.reduce((max, value) => Math.max(max, value), 0)
    packetsPerInteraction.push(packetMax)
    if (packetMax >= 3) interactionsWithThreePlusPackets += 1

    let contiguous = packetSeries.length > 0
    for (let i = 1; i < packetSeries.length; i += 1) {
      if (packetSeries[i] !== packetSeries[i - 1] + 1) {
        contiguous = false
        break
      }
    }
    if (contiguous) {
      continuityOkInteractions += 1
    } else {
      continuityBreaks.push({
        interactionId,
        packetSeries
      })
    }
  }

  const applyIdTransitions = []
  for (let i = 1; i < wheelApplyEvents.length; i += 1) {
    const prev = toFinite(wheelApplyEvents[i - 1].inputInteractionId, 0)
    const next = toFinite(wheelApplyEvents[i].inputInteractionId, 0)
    if (prev > 0 && next > 0 && prev !== next) {
      applyIdTransitions.push({
        from: prev,
        to: next,
        gapMs: asTimestamp(wheelApplyEvents[i]) - asTimestamp(wheelApplyEvents[i - 1])
      })
    }
  }
  const interactionChurnRate =
    wheelApplyEvents.length > 1 ? applyIdTransitions.length / (wheelApplyEvents.length - 1) : 0

  const applyGapMs = []
  for (let i = 1; i < wheelApplyEvents.length; i += 1) {
    const gap = asTimestamp(wheelApplyEvents[i]) - asTimestamp(wheelApplyEvents[i - 1])
    if (Number.isFinite(gap) && gap >= 0) applyGapMs.push(gap)
  }

  const promoteByInteraction = Object.fromEntries(
    Array.from(interactionPromoteMap.entries()).sort((a, b) => a[0] - b[0])
  )

  const interactionsCount = interactionIds.length
  const interactionThreePlusRate =
    interactionsCount > 0 ? (interactionsWithThreePlusPackets / interactionsCount) * 100 : 0
  const promoteSingleRate =
    interactionsCount > 0
      ? (interactionIds.filter((id) => (interactionPromoteMap.get(id) ?? 0) === 1).length /
          interactionsCount) *
        100
      : 0
  const promoteExactlyOnceAll =
    interactionsCount === 0 ||
    interactionIds.every((id) => (interactionPromoteMap.get(id) ?? 0) === 1)

  return {
    file: filePath,
    traceName: typeof trace?.name === 'string' ? trace.name : basename(filePath),
    status: 'ok',
    summary: {
      events: events.length,
      inputDebugEvents: inputDebugEvents.length,
      wheelEvents: wheelEvents.length,
      wheelApplyEvents: wheelApplyEvents.length,
      wheelPromoteEvents: wheelPromoteEvents.length,
      interactionsCount
    },
    ctrlZeroInsidePinchWindow: {
      packets: ctrlZeroInsidePinch,
      totalPinchWindowPackets: pinchWindowWheelEvents.length,
      pct: ctrlZeroPctInsidePinch
    },
    promoteWheelPerInteraction: promoteByInteraction,
    packetsPerInteraction: {
      values: packetsPerInteraction,
      distribution: summarizeSeries(packetsPerInteraction),
      interactionsWithThreePlusPackets,
      interactionsWithThreePlusRatePct: interactionThreePlusRate
    },
    interactionChurn: {
      idTransitions: applyIdTransitions.length,
      churnRate: interactionChurnRate,
      transitionSamples: applyIdTransitions.slice(0, 12)
    },
    applyPacketContinuity: {
      interactionsChecked: interactionsCount,
      interactionsContiguous: continuityOkInteractions,
      continuityRatePct:
        interactionsCount > 0 ? (continuityOkInteractions / interactionsCount) * 100 : 0,
      breaks: continuityBreaks.slice(0, 8)
    },
    acceptedWheelGapMs: summarizeSeries(applyGapMs),
    passCriteria: {
      interactionsWithThreePlusPacketsAtLeast70Pct: interactionThreePlusRate >= 70,
      promoteWheelOncePerInteraction: promoteExactlyOnceAll
    }
  }
}

const parseArgs = (argv) => {
  const pretty = argv.includes('--pretty')
  const files = argv.filter((arg) => !arg.startsWith('--'))
  return { pretty, files }
}

const readJsonFile = async (filePath) => {
  const raw = await readFile(filePath, 'utf8')
  return JSON.parse(raw)
}

const analyzeFile = async (filePath) => {
  const resolved = resolve(process.cwd(), filePath)
  const payload = await readJsonFile(resolved)
  if (payload && typeof payload === 'object' && Array.isArray(payload.events)) {
    return analyzeTrace(payload, resolved)
  }
  if (payload && typeof payload === 'object' && payload.scenarios && typeof payload.scenarios === 'object') {
    return {
      file: resolved,
      status: 'unsupported-replay-scenarios',
      reason:
        'File contains replay scenarios, not a captured trace with input-debug telemetry. Use exported capture traces.'
    }
  }
  return {
    file: resolved,
    status: 'unsupported-format',
    reason: 'Expected a JSON object with an `events` array.'
  }
}

const main = async () => {
  const { pretty, files } = parseArgs(process.argv.slice(2))
  if (files.length === 0) {
    throw new Error('Usage: node scripts/zoom-trace.analyze.mjs <trace.json> [more.json] [--pretty]')
  }

  const reports = []
  for (const file of files) {
    try {
      reports.push(await analyzeFile(file))
    } catch (error) {
      reports.push({
        file: resolve(process.cwd(), file),
        status: 'error',
        reason: error instanceof Error ? error.message : String(error)
      })
    }
  }

  const output = {
    generatedAt: new Date().toISOString(),
    reports
  }
  console.log(JSON.stringify(output, null, pretty ? 2 : 0))
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
})
