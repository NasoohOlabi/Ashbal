import { lazy, Suspense, useCallback, useEffect, useState, type ComponentProps } from 'react'
import { LanguageProvider } from './i18n'
import { useLanguage } from './useLanguage'
import { navigatePage, useQueryState } from './queryState'
import { InstallApp } from './InstallApp'
import { NeonAuth } from './NeonAuth'
import { DownloadRecovery, PageLoading, WorkspaceLoading } from './WorkspaceLoading'
import { WorkspaceToastProvider } from './WorkspaceToasts'
import { courseNameAr, courseNameEn } from './brand/names'
import { InvitationSignIn } from './InvitationSignIn'
import { WorkspacePeers } from './peers/PeerAccess'

function HomeDownload({ onOpenApp }: { onOpenApp: () => void }) {
  return <DownloadRecovery page="home" onOpenApp={onOpenApp} />
}
const HomePage = lazy(() =>
  import('./HomePage').then(
    ({ HomePage }) => ({ default: HomePage }),
    () => ({ default: HomeDownload }),
  ),
)
type WorkspaceModule = typeof import('./Workspace')
let workspaceModule: Promise<WorkspaceModule> | undefined
let prepared: WorkspaceModule | undefined
// The prepared module and the first render must wait for the same stylesheets.
const loadWorkspace = () =>
  (workspaceModule ??= import('./Workspace')
    .then((module) => {
      prepared = module
      return module
    })
    .catch((error: unknown) => {
      workspaceModule = undefined
      throw error
    }))

function prepareWorkspace() {
  void loadWorkspace().catch(() => {})
}

// Start the local read as soon as the code is ready. A Suspense retry can
// otherwise wait for a timer while the device's session check is stalled.
function Workspace(props: ComponentProps<WorkspaceModule['default']>) {
  const { t } = useLanguage()
  const [module, setModule] = useState<WorkspaceModule | 'missing' | undefined>(prepared)
  useEffect(() => {
    if (module) return
    let active = true
    void loadWorkspace().then(
      (loaded) => {
        if (active) setModule(loaded)
      },
      () => {
        if (active) setModule('missing')
      },
    )
    return () => {
      active = false
    }
  }, [module])
  if (module === 'missing') return <DownloadRecovery page="app" />
  if (!module) return <WorkspaceLoading message={t('Loading your session…')} />
  return <module.default {...props} />
}

type InvitedCourse = { userId: string; courseId: string }

export function App({ invitation }: { invitation?: { code: string | null; courseId?: string } }) {
  const [pendingInvitation, setPendingInvitation] = useState(invitation)
  const [invitedCourse, setInvitedCourse] = useState<InvitedCourse>()
  const onCourseSignIn = useCallback((userId: string, courseId: string) => {
    setInvitedCourse({ userId, courseId })
    setPendingInvitation(undefined)
  }, [])
  const clearInvitedCourse = useCallback(() => setInvitedCourse(undefined), [])
  return (
    <LanguageProvider>
      <div className="ashbal-site">
        <a
          className="skip-link"
          href="#main-content"
          onClick={(event) => {
            if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
            const main = document.getElementById('main-content')
            if (!main) return
            event.preventDefault()
            main.focus()
            main.scrollIntoView()
          }}
        >
          <SkipText />
        </a>
        <InstallApp />
        {pendingInvitation ? (
          <InvitationSignIn
            code={pendingInvitation.code}
            courseId={pendingInvitation.courseId}
            dismiss={() => setPendingInvitation(undefined)}
            onCourseSignIn={onCourseSignIn}
          />
        ) : (
          <AppContent invitedCourse={invitedCourse} clearInvitedCourse={clearInvitedCourse} />
        )}
      </div>
    </LanguageProvider>
  )
}

function AppContent({
  invitedCourse,
  clearInvitedCourse,
}: {
  invitedCourse?: InvitedCourse
  clearInvitedCourse: () => void
}) {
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
      <Suspense fallback={<PageLoading />}>
        <HomePage onOpenApp={() => navigatePage('app')} />
      </Suspense>
    )
  return (
    <WorkspaceToastProvider>
      <NeonAuth
        onSignOut={() => {
          clearInvitedCourse()
          navigatePage('home')
        }}
        prepareWorkspace={prepareWorkspace}
      >
        {(userId, account, signOut, profile, cached) => (
          <Suspense fallback={<WorkspaceLoading message={t('Loading your session…')} />}>
            <WorkspacePeers
              key={JSON.stringify([userId, account.id, account.role, account.canWrite])}
              userId={userId}
              role={account.role}
              canWrite={account.canWrite}
            >
              <Workspace
                userId={userId}
                account={account}
                signOut={signOut}
                profile={profile}
                cached={cached}
                invitedCourse={
                  account.role === 'teacher' && invitedCourse?.userId === userId
                    ? { courseId: invitedCourse.courseId, clear: clearInvitedCourse }
                    : undefined
                }
              />
            </WorkspacePeers>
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
