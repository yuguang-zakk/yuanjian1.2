import React, { useState, useEffect } from 'react'
import { LandingPage } from './components/LandingPage'
import { ThemeProvider } from './contexts/ThemeContext'
import './styles/variables.css'
import './App.css'

const App: React.FC = () => {
  const [appReady, setAppReady] = useState(false)

  useEffect(() => {
    // Ensure API is available before proceeding
    const checkReady = async () => {
      if (window.api) {
        try {
          // Test API with a simple call
          await window.api.notebookEnsureRoot()
          setAppReady(true)
        } catch (error) {
          console.error('API initialization failed:', error)
          // Still set ready to show error UI
          setAppReady(true)
        }
      } else {
        // Retry in 100ms
        setTimeout(checkReady, 100)
      }
    }
    checkReady()
  }, [])

  if (!appReady) {
    return (
      <div className="app-loading">
        <div>Initializing application...</div>
      </div>
    )
  }

  return (
    <ThemeProvider>
      <div className="app">
        <LandingPage />
      </div>
    </ThemeProvider>
  )
}

export default App
