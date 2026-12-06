import { lazy, Suspense, useEffect, useState } from 'react'
import { LanguageProvider } from './i18n'
import { useLanguage } from './useLanguage'
import { navigatePage, useQueryState } from './queryState'
import { InstallApp } from './InstallApp'
import { NeonAuth } from './NeonAuth'
import { WorkspaceLoading } from './WorkspaceLoading'
import { WorkspaceToastProvider } from './WorkspaceToasts'
import { courseNameAr, courseNameEn } from './brand/names'
import { InvitationSignIn } from './InvitationSignIn'

const HomePage = lazy(() => import('./HomePage').then(({ HomePage }) => ({ default: HomePage })))
let workspaceModule: Promise<typeof import('./Workspace')> | undefined
// The prepared module and the first render must wait for the same stylesheets.
const loadWorkspace = () =>
  (workspaceModule ??= import('./Workspace').catch((error: unknown) => {
    workspaceModule = undefined
    throw error
  }))
const Workspace = lazy(loadWorkspace)

function prepareWorkspace() {
  void loadWorkspace().catch(() => {})
}

export function App({ invitation }: { invitation?: { code: string | null } }) {
  const [pendingInvitation, setPendingInvitation] = useState(invitation)
  return (
    <LanguageProvider>
      <div className="ashbal-site">
        <a className="skip-link" href="#main-content">
          <SkipText />
        </a>
        <InstallApp />
        {pendingInvitation ? (
          <InvitationSignIn
            code={pendingInvitation.code}
            dismiss={() => setPendingInvitation(undefined)}
          />
        ) : (
          <AppContent />
        )}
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
      <Suspense fallback={null}>
        <HomePage onOpenApp={() => navigatePage('app')} />
      </Suspense>
    )
  return (
    <WorkspaceToastProvider>
      <NeonAuth onSignOut={() => navigatePage('home')} prepareWorkspace={prepareWorkspace}>
        {(userId, account, signOut, profile, cached) => (
          <Suspense fallback={<WorkspaceLoading message={t('Checking your access…')} />}>
            <Workspace
              userId={userId}
              account={account}
              signOut={signOut}
              profile={profile}
              cached={cached}
            />
          </Suspense>
        )}
      </NeonAuth>
    </WorkspaceToastProvider>
  )
}

function SkipText() {
  const { t } = useLanguage()
  return t('Skip to main content')
}
