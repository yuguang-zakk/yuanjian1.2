/**
 * PageSnapshotCache - cache last rendered full-page canvases per document/page.
 *
 * Used as a fallback to avoid white flashes when pages remount during zoom.
 */

export interface PageSnapshot {
  canvas: HTMLCanvasElement
  width: number
  height: number
  lastUsed: number
}

const MAX_SNAPSHOTS = 24
const cache = new Map<string, PageSnapshot>()

export function getPageSnapshot(key: string): PageSnapshot | null {
  const snapshot = cache.get(key)
  if (!snapshot) return null
  snapshot.lastUsed = Date.now()
  return snapshot
}

export function setPageSnapshot(
  key: string,
  source: HTMLCanvasElement
): PageSnapshot {
  const canvas = document.createElement('canvas')
  canvas.width = source.width
  canvas.height = source.height

  const ctx = canvas.getContext('2d')
  if (ctx) {
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(source, 0, 0)
  }

  const snapshot: PageSnapshot = {
    canvas,
    width: canvas.width,
    height: canvas.height,
    lastUsed: Date.now()
  }

  cache.set(key, snapshot)

  if (cache.size > MAX_SNAPSHOTS) {
    let oldestKey: string | null = null
    let oldestTime = Infinity
    for (const [snapKey, snap] of cache.entries()) {
      if (snap.lastUsed < oldestTime) {
        oldestTime = snap.lastUsed
        oldestKey = snapKey
      }
    }
    if (oldestKey) {
      cache.delete(oldestKey)
    }
  }

  return snapshot
}

