import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import ErrorBoundary from './components/ErrorBoundary'

// Theme styles - MUST come before App.css
import '@toeverything/theme/style.css'
import '@toeverything/theme/fonts.css'

import './App.css'

if (typeof window !== 'undefined') {
  const platform = navigator.platform?.toLowerCase() ?? ''
  if (platform.includes('mac')) {
    document.documentElement.dataset.platform = 'mac'
  }
  if (!window.EXCALIDRAW_ASSET_PATH) {
    window.EXCALIDRAW_ASSET_PATH = '/'
  }
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>
)
