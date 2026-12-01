import { lazy, Suspense, useEffect } from 'react'
import { LanguageProvider } from './i18n'
import { useLanguage } from './useLanguage'
import { navigatePage, useQueryState } from './queryState'
import { HomePage } from './HomePage'
import { InstallApp } from './InstallApp'
import { AppUpdate } from './AppUpdate'
import { WorkspaceLoading } from './WorkspaceLoading'
import { WorkspaceToastProvider } from './WorkspaceToasts'
import { courseNameAr, courseNameEn } from './brand/names'

const Workspace = lazy(() => import('./Workspace'))

export function App() {
  return (
    <LanguageProvider>
      <div className="ashbal-site">
        <a className="skip-link" href="#main-content">
          <SkipText />
        </a>
        <InstallApp />
        <AppContent />
      </div>
    </LanguageProvider>
  )
}

function AppContent() {
  const { language, t } = useLanguage()
  const query = useQueryState()
  useEffect(() => {
    const ar = language === 'ar'
    document.title = ar ? courseNameAr : courseNameEn
    document
      .querySelector('meta[name="description"]')
      ?.setAttribute(
        'content',
        ar
          ? 'تعرّف على دورة الناشئة في جامع البوطي لتلاوة القرآن ومحاورها. يمكن للطلاب والمعلمين تسجيل الدخول إلى التطبيق.'
          : 'Learn about the Al-Bouti Mosque Youth Course and its outline. Students and teachers can sign in to the app.',
      )
  }, [language])
  if (query.page === 'home')
    return (
      <>
        <AppUpdate />
        <HomePage onOpenApp={() => navigatePage('app')} />
      </>
    )
  return (
    <Suspense fallback={<WorkspaceLoading message={t('Loading your session…')} />}>
      <WorkspaceToastProvider>
        <Workspace goHome={() => navigatePage('home')} />
      </WorkspaceToastProvider>
    </Suspense>
  )
}

function SkipText() {
  const { t } = useLanguage()
  return t('Skip to main content')
}
