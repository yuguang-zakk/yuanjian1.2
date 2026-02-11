#!/usr/bin/env node

import { spawn } from 'child_process'
import { access, readFile } from 'fs/promises'
import { constants as fsConstants } from 'fs'
import { resolve } from 'path'

const ROOT = process.cwd()
const DEBUG_PORT = Number(process.env.PDFVIEWER_DEBUG_PORT || 24888)
const START_TIMEOUT_MS = Number(process.env.ZOOM_TEST_START_TIMEOUT_MS || 120000)
const SCENARIO_SETTLE_WAIT_MS = Number(process.env.ZOOM_TEST_SETTLE_WAIT_MS || 900)

const TRACE_FILE = resolve(ROOT, 'debug/traces/zoom/macos-pinch-real.json')
const PDF_FILE = resolve(ROOT, 'localfolder/prml-web-sol-2009-09-08.pdf')

const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms))

async function fetchJson(pathname, options = {}) {
  const response = await fetch(`http://127.0.0.1:${DEBUG_PORT}${pathname}`, options)
  let payload = null
  try {
    payload = await response.json()
  } catch {
    payload = null
  }
  if (!response.ok) {
    const details =
      payload && typeof payload.error === 'string' ? `: ${payload.error}` : ''
    throw new Error(`${pathname} failed (${response.status})${details}`)
  }
  return payload
}

async function waitForServerReady(timeoutMs, childLogsRef) {
  const startedAt = Date.now()
  while (Date.now() - startedAt < timeoutMs) {
    try {
      const health = await fetchJson('/health')
      if (health?.status === 'ok') {
        return
      }
    } catch {
      // Keep polling.
    }
    await sleep(250)
  }
  throw new Error(`Timed out waiting for debug server on port ${DEBUG_PORT}\n${childLogsRef()}`)
}

async function waitForRendererReady(timeoutMs, childLogsRef) {
  const startedAt = Date.now()
  while (Date.now() - startedAt < timeoutMs) {
    try {
      const report = await fetchJson('/report')
      if (report?.readyAt) return
    } catch {
      // Keep polling.
    }
    await sleep(250)
  }
  throw new Error(`Timed out waiting for renderer readiness\n${childLogsRef()}`)
}

function extractPrimaryInteraction(metrics) {
  const withInteraction = metrics.filter(
    (row) => Number.isFinite(row?.interactionId) && row.interactionId > 0
  )
  if (withInteraction.length === 0) return []
  const grouped = new Map()
  for (const row of withInteraction) {
    const id = row.interactionId
    const bucket = grouped.get(id)
    if (bucket) {
      bucket.push(row)
    } else {
      grouped.set(id, [row])
    }
  }
  const groups = Array.from(grouped.values())
  groups.sort((a, b) => {
    const aVisual = a.map((row) => Number(row.visualScale) || 0)
    const bVisual = b.map((row) => Number(row.visualScale) || 0)
    const aDelta = Math.max(...aVisual) - Math.min(...aVisual)
    const bDelta = Math.max(...bVisual) - Math.min(...bVisual)
    if (Math.abs(aDelta - bDelta) > 0.00001) return bDelta - aDelta
    return b.length - a.length
  })
  return groups[0] ?? []
}

function analyzeScenario(name, rows) {
  if (rows.length < 3) {
    return {
      pass: false,
      reason: 'insufficient telemetry rows',
      metrics: { count: rows.length }
    }
  }

  const pdfScales = rows.map((row) => Number(row.pdfScale) || 0)
  const visualRows = rows.filter((row) => row.isZooming === true)
  const visualScales = visualRows.map((row) => Number(row.visualScale) || 0)
  const deltas = []
  for (let i = 1; i < visualScales.length; i += 1) {
    const delta = visualScales[i] - visualScales[i - 1]
    if (Math.abs(delta) > 0.0001) deltas.push(delta)
  }

  const positive = deltas.filter((delta) => delta > 0).length
  const negative = deltas.filter((delta) => delta < 0).length
  const dominantSign = positive >= negative ? 1 : -1
  const monotonicUpdates = deltas.filter((delta) => delta * dominantSign > 0).length
  const tinyStepRatio =
    deltas.length === 0
      ? 1
      : deltas.filter((delta) => Math.abs(delta) <= 0.01).length / deltas.length

  const netPdfDelta = Math.max(...pdfScales) - Math.min(...pdfScales)
  const netVisualDelta =
    visualScales.length > 0 ? Math.max(...visualScales) - Math.min(...visualScales) : 0
  const gestureSamples = rows.filter((row) => row.source === 'gesture').length
  const wheelApplyRows = rows.filter(
    (row) => row.inputChannel === 'wheel' && row.inputAllowed === true && row.inputReason === 'apply'
  )
  const unknownWheelModeApplyCount = wheelApplyRows.filter(
    (row) => row.inputWheelMode === 'unknown'
  ).length
  const pinchPendingRows = wheelApplyRows.filter(
    (row) => row.inputWheelMode === 'trackpad-pinch' && row.inputAuthority === 'mixed-pending'
  )
  const maxPinchPendingWheelPackets = pinchPendingRows.reduce((max, row) => {
    const packets = Number(row.inputWheelPacketCount) || 0
    return Math.max(max, packets)
  }, 0)
  const pinchPendingBeyondTwoPackets = maxPinchPendingWheelPackets > 2

  let settleWindowMaxDrift = null
  if (name === 'real_pinch_continuity_edge') {
    let settleStartTs = null
    for (let i = 1; i < rows.length; i += 1) {
      if (rows[i - 1].isZooming === true && rows[i].isZooming === false) {
        settleStartTs = rows[i].timestamp
        break
      }
    }
    if (settleStartTs != null) {
      const settleRows = rows.filter(
        (row) => row.timestamp >= settleStartTs && row.timestamp <= settleStartTs + 250
      )
      if (settleRows.length > 0) {
        const base = settleRows[0].visualScale
        settleWindowMaxDrift = Math.max(
          ...settleRows.map((row) => Math.abs((Number(row.visualScale) || base) - base))
        )
      }
    }
  }

  const requiredMonotonicUpdates = Math.max(3, Math.min(6, Math.ceil(deltas.length * 0.7)))
  const commonPass =
    netPdfDelta >= 0.08 &&
    monotonicUpdates >= requiredMonotonicUpdates &&
    tinyStepRatio <= 0.7

  const dominantDirection = positive >= negative ? 1 : -1
  const oppositeLargeMoves = deltas.filter(
    (delta) => delta * dominantDirection < 0 && Math.abs(delta) >= 0.02
  )
  const maxBackwardJump = oppositeLargeMoves.reduce(
    (max, delta) => Math.max(max, Math.abs(delta)),
    0
  )
  const interactionRows = rows.filter((row) => row.isZooming === true)
  const snapshotOrStaleDuringInteraction = interactionRows.filter(
    (row) =>
      row.snapshotActive === true ||
      row.staleLayerActive === true
  ).length
  let settleMismatchMax = null
  let settleStartTs = null
  for (let i = 1; i < rows.length; i += 1) {
    if (rows[i - 1].isZooming === true && rows[i].isZooming === false) {
      settleStartTs = Number(rows[i].timestamp) || null
      break
    }
  }
  if (settleStartTs != null) {
    const settleRows = rows.filter(
      (row) => Number(row.timestamp) >= settleStartTs && Number(row.timestamp) <= settleStartTs + 300
    )
    if (settleRows.length > 0) {
      settleMismatchMax = Math.max(
        ...settleRows.map((row) => Math.abs((Number(row.visualScale) || 0) - (Number(row.pdfScale) || 0)))
      )
    }
  }

  let thresholdPass = commonPass
  if (name === 'real_pinch_continuity_edge') {
    thresholdPass = thresholdPass && settleWindowMaxDrift != null && settleWindowMaxDrift <= 0.01
  }
  if (name === 'mixed_noise_wheel_and_pinch') {
    thresholdPass = thresholdPass && gestureSamples > 0 && netPdfDelta >= 0.06 && tinyStepRatio <= 0.7
  }
  if (name === 'real_ctrl_wheel_trackpad_stream') {
    thresholdPass =
      netPdfDelta >= 0.14 &&
      netVisualDelta >= 0.14 &&
      monotonicUpdates >= 7 &&
      tinyStepRatio <= 0.45
  }
  const visualConsistencyPass =
    snapshotOrStaleDuringInteraction === 0 &&
    oppositeLargeMoves.length <= 1 &&
    maxBackwardJump <= 0.03 &&
    (settleMismatchMax == null || settleMismatchMax <= 0.03)
  thresholdPass = thresholdPass && visualConsistencyPass
  const failureReasons = []
  if (!thresholdPass) failureReasons.push('threshold failed')
  if (unknownWheelModeApplyCount > 0) {
    failureReasons.push(`wheel-mode-unknown-apply=${unknownWheelModeApplyCount}`)
  }
  if (pinchPendingBeyondTwoPackets) {
    failureReasons.push(`pinch-mixed-pending-packets=${maxPinchPendingWheelPackets}`)
  }
  if (snapshotOrStaleDuringInteraction > 0) {
    failureReasons.push(`snapshot-or-stale-active=${snapshotOrStaleDuringInteraction}`)
  }
  if (oppositeLargeMoves.length > 1 || maxBackwardJump > 0.03) {
    failureReasons.push(`backward-jump=${maxBackwardJump.toFixed(4)}`)
  }
  if (settleMismatchMax != null && settleMismatchMax > 0.03) {
    failureReasons.push(`settle-mismatch=${settleMismatchMax.toFixed(4)}`)
  }
  const pass = failureReasons.length === 0

  const metrics = {
    count: rows.length,
    netPdfDelta,
    netVisualDelta,
    monotonicUpdates,
    requiredMonotonicUpdates,
    tinyStepRatio,
    gestureSamples,
    settleWindowMaxDrift,
    settleMismatchMax,
    wheelApplySamples: wheelApplyRows.length,
    unknownWheelModeApplyCount,
    maxPinchPendingWheelPackets,
    snapshotOrStaleDuringInteraction,
    oppositeLargeMoves: oppositeLargeMoves.length,
    maxBackwardJump
  }

  return {
    pass,
    reason: pass ? 'ok' : failureReasons.join(', '),
    metrics
  }
}

async function assertMetricsPipeline() {
  await fetchJson('/input/zoom-reset', { method: 'POST' })
  await sleep(250)
  await fetchJson('/zoom-metrics/reset', { method: 'POST' })
  await fetchJson('/input/pinch-replay', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      events: [
        { type: 'wheel', deltaY: -4, ctrlKey: true, metaKey: false, dtMs: 0 },
        { type: 'wheel', deltaY: -4, ctrlKey: true, metaKey: false, dtMs: 16 },
        { type: 'wheel', deltaY: -4, ctrlKey: true, metaKey: false, dtMs: 16 }
      ]
    })
  })
  await sleep(500)
  const payload = await fetchJson('/zoom-metrics')
  const rows = Array.isArray(payload?.metrics) ? payload.metrics : []
  const interactionRows = extractPrimaryInteraction(rows)
  if (rows.length === 0 || interactionRows.length === 0) {
    throw new Error(
      `Zoom metrics pipeline unavailable before scenarios (rows=${rows.length}, interactionRows=${interactionRows.length})`
    )
  }
}

async function runScenario(name, events) {
  await fetchJson('/input/zoom-reset', { method: 'POST' })
  await sleep(300)
  await fetchJson('/zoom-metrics/reset', { method: 'POST' })
  const replay = await fetchJson('/input/pinch-replay', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ events })
  })
  const durationMs = Number(replay?.durationMs) || 0
  await sleep(durationMs + SCENARIO_SETTLE_WAIT_MS)
  const payload = await fetchJson('/zoom-metrics')
  const allRows = Array.isArray(payload?.metrics) ? payload.metrics : []
  if (allRows.length === 0) {
    return {
      pass: false,
      reason: 'zoom-metrics stream empty',
      metrics: { count: 0 }
    }
  }
  const rows = extractPrimaryInteraction(allRows)
  if (rows.length === 0) {
    return {
      pass: false,
      reason: 'no interaction rows in zoom-metrics',
      metrics: { count: allRows.length }
    }
  }
  return analyzeScenario(name, rows)
}

async function run() {
  console.log('[info] replay-based zoom regression (secondary check); use analyze:zoom-trace on real captures as primary signal')
  await access(TRACE_FILE, fsConstants.R_OK)
  await access(PDF_FILE, fsConstants.R_OK)
  const traceDoc = JSON.parse(await readFile(TRACE_FILE, 'utf8'))
  const scenarios = traceDoc?.scenarios
  if (!scenarios || typeof scenarios !== 'object') {
    throw new Error(`Invalid scenarios payload in ${TRACE_FILE}`)
  }

  let child = null
  let recentLogs = ''
  const appendLog = (chunk) => {
    recentLogs += chunk
    if (recentLogs.length > 12000) {
      recentLogs = recentLogs.slice(recentLogs.length - 12000)
    }
  }
  const getLogs = () => recentLogs

  const cleanup = async () => {
    try {
      await fetch(`http://127.0.0.1:${DEBUG_PORT}/quit`, { method: 'POST' })
    } catch {
      // Ignore quit errors.
    }
    if (child) {
      child.kill('SIGTERM')
    }
  }

  try {
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm'
    child = spawn(npmCmd, ['run', 'dev'], {
      cwd: ROOT,
      env: {
        ...process.env,
        PDFVIEWER_DEBUG: '1',
        PDFVIEWER_DEBUG_PORT: String(DEBUG_PORT)
      },
      stdio: ['ignore', 'pipe', 'pipe']
    })
    child.stdout.on('data', (chunk) => appendLog(String(chunk)))
    child.stderr.on('data', (chunk) => appendLog(String(chunk)))

    await waitForServerReady(START_TIMEOUT_MS, getLogs)
    await waitForRendererReady(START_TIMEOUT_MS, getLogs)

    await fetchJson('/input/open-pdf', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: PDF_FILE })
    })

    await sleep(3500)
    await assertMetricsPipeline()

    const ordered = [
      'real_pinch_continuity_center',
      'real_pinch_continuity_edge',
      'mixed_noise_wheel_and_pinch',
      'real_incremental_packet_stream',
      'real_ctrl_wheel_trackpad_stream'
    ]

    let failed = false
    for (const scenarioName of ordered) {
      const events = scenarios[scenarioName]
      if (!Array.isArray(events)) {
        throw new Error(`Missing scenario ${scenarioName} in ${TRACE_FILE}`)
      }
      const result = await runScenario(scenarioName, events)
      const details = JSON.stringify(result.metrics)
      if (!result.pass) failed = true
      console.log(`[${scenarioName}] ${result.pass ? 'PASS' : 'FAIL'} ${result.reason} ${details}`)
    }

    if (failed) {
      throw new Error('Gesture regression thresholds failed (replay-secondary)')
    }
  } finally {
    await cleanup()
  }
}

run().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
})
