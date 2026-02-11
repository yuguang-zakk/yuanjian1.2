import React from 'react'
import './PDFViewer.css'

interface Props {
  // Kept for type-level compatibility; not used to avoid re-renders
  cssScale?: number
  isZooming?: boolean
  innerRef?: React.Ref<HTMLDivElement> | React.RefObject<HTMLDivElement>
  children: React.ReactNode
}

export const ZoomContainer: React.FC<Props> = ({ innerRef, children }) => {
  return (
    <div
      ref={innerRef as any}
      className="zoom-layer"
      style={{
        width: '100%',
        height: '100%',
        position: 'relative',
        // Hardware acceleration hint; keeps the layer promoted
        willChange: 'transform',
        transformOrigin: 'var(--zoom-ox, 0px) var(--zoom-oy, 0px)',
        // Bind directly to CSS variables so handleSmoothZoom/useZoomGesture can update instantly
        transform: `translate3d(var(--zoom-tx, 0px), var(--zoom-ty, 0px), 0) scale(var(--zoom-scale, 1))`
      }}
    >
      {children}
    </div>
  )
}
