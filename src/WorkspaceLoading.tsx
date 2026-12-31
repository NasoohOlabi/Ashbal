import { RefreshCw } from 'lucide-react'
import { useEffect } from 'react'
import { usePwaRegistration } from './pwa'
import { AshbalLogo } from './brand/components'
import { LanguageSwitch } from './i18n'
import { useLanguage } from './useLanguage'
import { WorkspacePageHeader } from './WorkspacePageHeader'

function reloadPage() {
  window.location.reload()
}

export function PageLoading() {
  const { language } = useLanguage()
  return (
    <main
      id="main-content"
      tabIndex={-1}
      aria-busy="true"
      className="mx-auto max-w-xl space-y-6 p-6"
    >
      <AshbalLogo />
      <p role="status">{language === 'ar' ? 'جارٍ فتح الصفحة…' : 'Opening page…'}</p>
    </main>
  )
}

export function DownloadRecovery(
  props: { page: 'home'; onOpenApp: () => void } | { page: 'app' | 'station' | 'station-link' },
) {
  const { t, language } = useLanguage()
  const ar = language === 'ar'
  const { page } = props
  usePwaRegistration()
  useEffect(() => {
    // A pairing link has already been removed from the address bar. Never
    // put it back or reload the page as if this were a paired station.
    if (page === 'station-link') return
    window.addEventListener('online', reloadPage)
    return () => window.removeEventListener('online', reloadPage)
  }, [page])
  const title =
    page === 'home'
      ? ar
        ? 'الصفحة الرئيسية'
        : 'Homepage'
      : page === 'app'
        ? ar
          ? 'التطبيق'
          : 'App'
        : ar
          ? 'محطة الحضور'
          : 'Attendance station'
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="ashbal-site mx-auto max-w-xl space-y-8 px-4 py-6 sm:px-6"
    >
      <header className="workspace-auth-header">
        <AshbalLogo />
        <LanguageSwitch />
      </header>
      <WorkspacePageHeader
        title={title}
        actions={
          page !== 'station-link' && (
            <button
              type="button"
              className="icon-button"
              aria-label={t('Try again')}
              title={t('Try again')}
              onClick={reloadPage}
            >
              <RefreshCw size={20} aria-hidden="true" />
            </button>
          )
        }
      >
        <p role="status">
          {page === 'station-link'
            ? ar
              ? 'أعد الاتصال وافتح رابط المحطة الأصلي لإكمال الإعداد.'
              : 'Reconnect and reopen the original station link to finish setup.'
            : page === 'home'
              ? ar
                ? 'لم يكتمل تنزيل الصفحة الرئيسية. يمكنك فتح التطبيق مباشرةً.'
                : 'The homepage download stopped. You can still open the app.'
              : ar
                ? 'أعد الاتصال لإكمال تنزيل التطبيق وفتح صفحتك.'
                : 'Reconnect to finish downloading the app and open this page.'}
        </p>
      </WorkspacePageHeader>
      {props.page === 'home' && (
        <button className="primary min-h-11" type="button" onClick={props.onOpenApp}>
          {ar ? 'الذهاب إلى التطبيق' : 'Go to app'}
        </button>
      )}
    </main>
  )
}

export function WorkspaceLoading({ message }: { message: string }) {
  return (
    <div className="workspace-loading" aria-busy="true">
      <aside aria-hidden="true">
        <div className="loading-brand">
          <AshbalLogo />
        </div>
        <div />
        <div />
        <div />
        <div />
      </aside>
      <main id="main-content" tabIndex={-1}>
        <div className="loading-mobile-brand" aria-hidden="true">
          <AshbalLogo />
        </div>
        <p role="status">{message}</p>
        <div className="loading-line" aria-hidden="true" />
        <div className="loading-cards" aria-hidden="true">
          <div />
          <div />
          <div />
        </div>
        <div className="loading-panel" aria-hidden="true" />
        <div className="loading-mobile-nav" aria-hidden="true" />
      </main>
    </div>
  )
}
