export interface TransformIdentityCheck {
  scaleReset: boolean
  txReset: boolean
  tyReset: boolean
  identity: boolean
}

export function getTransformIdentityCheck(
  transformEl: HTMLElement | null | undefined
): TransformIdentityCheck {
  if (!transformEl) {
    return {
      scaleReset: true,
      txReset: true,
      tyReset: true,
      identity: true
    }
  }
  const scaleVar = transformEl.style.getPropertyValue('--zoom-scale').trim()
  const txVar = transformEl.style.getPropertyValue('--zoom-tx').trim()
  const tyVar = transformEl.style.getPropertyValue('--zoom-ty').trim()

  const scale = Number.parseFloat(scaleVar)
  const tx = Number.parseFloat(txVar)
  const ty = Number.parseFloat(tyVar)

  const scaleReset = !scaleVar || (Number.isFinite(scale) && Math.abs(scale - 1) <= 0.0001)
  const txReset = !txVar || (Number.isFinite(tx) && Math.abs(tx) <= 0.01)
  const tyReset = !tyVar || (Number.isFinite(ty) && Math.abs(ty) <= 0.01)

  return {
    scaleReset,
    txReset,
    tyReset,
    identity: scaleReset && txReset && tyReset
  }
}
