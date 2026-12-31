import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { ApplicationEntry } from './Entry'
import { initializeInstallPrompt } from './installPrompt'
import { schedulePwaRegistration } from './pwa'
import './workspace.css'
import './attendance.css'
import './roles.css'
import './index.css'
import './theme.css'

// Retire provisional copies and device keys only. Original writes live in separate queues.
try {
  indexedDB.deleteDatabase('ashbal-peer-identities')
  indexedDB.deleteDatabase('ashbal-peer-journal')
} catch {
  // Storage may be restricted. Retry on the next launch.
}
try {
  for (let i = localStorage.length - 1; i >= 0; i--) {
    const key = localStorage.key(i)
    if (key === 'ashbal-peer-grant' || key?.startsWith('ashbal-peer-grant:'))
      localStorage.removeItem(key)
  }
} catch {
  // The app can start without local storage.
}

const station = location.pathname === '/attendance-station'
if (station) {
  const manifest = document.querySelector<HTMLLinkElement>('link[rel=manifest]')
  if (manifest) manifest.href = '/station.webmanifest'
  document.title = 'محطة الحضور'
  const title = document.querySelector<HTMLMetaElement>('meta[name=apple-mobile-web-app-title]')
  if (title) title.content = document.title
}
initializeInstallPrompt(station ? location.origin + location.pathname : undefined)
schedulePwaRegistration()

const root = document.getElementById('root')
if (!root) throw new Error('Root element missing')
createRoot(root).render(
  <StrictMode>
    <ApplicationEntry />
  </StrictMode>,
)
