export function isSnapshotLayerActive(content: HTMLElement | null | undefined): boolean {
  if (!content) return false
  return (
    content.getAttribute('data-gesture-snapshot') === 'true' ||
    content.getAttribute('data-gesture-snapshot-releasing') === 'true'
  )
}

export function isVisualTransformActive(transformEl: HTMLElement | null | undefined): boolean {
  if (!transformEl) return false
  const scaleVar = transformEl.style.getPropertyValue('--zoom-scale').trim()
  if (!scaleVar) return false
  const numericScale = Number.parseFloat(scaleVar)
  return Number.isFinite(numericScale) && Math.abs(numericScale - 1) > 0.0001
}

export function resetZoomTransformVars(transformEl: HTMLElement | null | undefined): void {
  if (!transformEl) return
  transformEl.style.transition = 'none'
  transformEl.style.setProperty('--zoom-ox', '0px')
  transformEl.style.setProperty('--zoom-oy', '0px')
  transformEl.style.setProperty('--zoom-scale', '1')
  transformEl.style.setProperty('--zoom-tx', '0px')
  transformEl.style.setProperty('--zoom-ty', '0px')
}
