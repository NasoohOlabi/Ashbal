import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { ApplicationEntry } from './Entry'
import { initializeInstallPrompt } from './installPrompt'
import { registerPwa } from './pwa'
import './workspace.css'
import './attendance.css'
import './roles.css'
import './index.css'
import './theme.css'

const station = location.pathname === '/attendance-station'
if (station) {
  const manifest = document.querySelector<HTMLLinkElement>('link[rel=manifest]')
  if (manifest) manifest.href = '/station.webmanifest'
  document.title = 'محطة الحضور'
  const title = document.querySelector<HTMLMetaElement>('meta[name=apple-mobile-web-app-title]')
  if (title) title.content = document.title
}
initializeInstallPrompt(station ? location.origin + location.pathname : undefined)
registerPwa()

const root = document.getElementById('root')
if (!root) throw new Error('Root element missing')
createRoot(root).render(
  <StrictMode>
    <ApplicationEntry />
  </StrictMode>,
)
