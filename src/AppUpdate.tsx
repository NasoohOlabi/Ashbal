import { useEffect, useState, useSyncExternalStore } from 'react'
import { useLanguage } from './useLanguage'
import { hasActivatedPwaUpdate, subscribeToPwaUpdate } from './pwa'
import './update.css'

export function AppUpdate() {
  const { language } = useLanguage()
  const updateAvailable = useSyncExternalStore(subscribeToPwaUpdate, hasActivatedPwaUpdate)
  const [visible, setVisible] = useState(() => document.visibilityState === 'visible')

  useEffect(() => {
    const updateVisibility = () => setVisible(document.visibilityState === 'visible')
    document.addEventListener('visibilitychange', updateVisibility)
    return () => document.removeEventListener('visibilitychange', updateVisibility)
  }, [])

  useEffect(() => {
    if (!updateAvailable || !visible) return
    const timer = window.setTimeout(() => {
      if (
        new URLSearchParams(window.location.search).get('page') !== 'app' &&
        document.visibilityState === 'visible'
      )
        window.location.reload()
    }, 3000)
    return () => window.clearTimeout(timer)
  }, [updateAvailable, visible])

  if (!updateAvailable || !visible) return null
  return (
    <div className="update-notice" role="status">
      {language === 'ar'
        ? 'جارٍ تحديث الصفحة إلى أحدث إصدار.'
        : 'Updating this page to the latest version.'}
    </div>
  )
}
