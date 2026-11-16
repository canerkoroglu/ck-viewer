// oxlint-disable-next-line import/no-unassigned-import -- must run first: sets the UI locale before any module formats text
import './locale'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { WindowBoundary } from './components/ErrorBoundary'
// oxlint-disable-next-line import/no-unassigned-import -- global stylesheet, imported for its side effect
import './styles.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <WindowBoundary>
      <App />
    </WindowBoundary>
  </StrictMode>
)
