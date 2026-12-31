import { lazy, Suspense } from 'react'
import { z } from 'zod'
import { invitationCodeSchema } from '../shared/invitations'
import { App } from './App'
import { prepareWorkspace } from './workspaceModule'
import { localGrant } from './offlineAccess'
import { DownloadRecovery, PageLoading } from './WorkspaceLoading'
import { LanguageProvider } from './i18n'
import './qr-scanner.css'
import {
  stationLinkCodeSchema,
  stationSetupCodeSchema,
  type StationConnection,
} from './qrStationCredentials'
import { initializeWorkspaceHistory, sanitizedSearch } from './queryState'
import { captureTelegramLaunch } from './telegramMiniApp'

const DraftGallery =
  import.meta.env.MODE === 'production'
    ? null
    : lazy(() =>
        import('./design-drafts/Gallery').then(({ DraftGallery }) => ({ default: DraftGallery })),
      )
function StationDownload({ connection }: { connection?: StationConnection }) {
  return <DownloadRecovery page={connection ? 'station-link' : 'station'} />
}
const QrStation = lazy(() =>
  import('./QrScanner').then(
    ({ QrStation }) => ({ default: QrStation }),
    () => ({ default: StationDownload }),
  ),
)

const entryQuery = new URLSearchParams(window.location.search)
const design = z.enum(['a', 'b']).safeParse(entryQuery.get('design')).data
const search = sanitizedSearch(window.location.search)
if (design) search.set('design', design)
const telegramLaunch = captureTelegramLaunch(window.location.hash)
const fragment = new URLSearchParams(window.location.hash.slice(1))
const courseIds = fragment.getAll('course')
const invitation = fragment.has('invite')
  ? {
      code: invitationCodeSchema.safeParse(fragment.get('invite')).data ?? null,
      courseId:
        courseIds.length === 1 ? z.uuid().safeParse(courseIds[0]).data?.toLowerCase() : undefined,
    }
  : undefined
const stationPage = window.location.pathname === '/attendance-station'
const stationLink = stationPage && (fragment.has('station') || fragment.has('code'))
const magicCode = stationPage
  ? stationLinkCodeSchema.safeParse(fragment.get('station')).data
  : undefined
const setupCode = stationPage
  ? stationSetupCodeSchema.safeParse(fragment.get('code')).data
  : undefined
const connection: StationConnection | undefined = magicCode
  ? { kind: 'link', code: magicCode }
  : setupCode
    ? { kind: 'code', code: setupCode }
    : undefined
const hash =
  telegramLaunch || stationLink || invitation || fragment.has('access') ? '' : window.location.hash
window.history.replaceState(
  window.history.state,
  '',
  window.location.pathname + (search.size ? `?${search}` : '') + hash,
)
if (!stationPage && !design) {
  initializeWorkspaceHistory()
  // Start loading code alongside React for a prepared device. NeonAuth
  // still decides which account and records can be shown.
  if (!invitation && search.get('page') === 'app' && localGrant()) prepareWorkspace()
}
try {
  sessionStorage.removeItem('halaqa-access-v1')
} catch {
  /* Storage is optional. */
}
window.addEventListener('hashchange', () => {
  const fragment = new URLSearchParams(window.location.hash.slice(1))
  if (fragment.has('invite') || (stationPage && (fragment.has('station') || fragment.has('code'))))
    window.location.reload()
  else if (fragment.has('access'))
    window.history.replaceState(
      window.history.state,
      '',
      window.location.pathname + window.location.search,
    )
})

export function ApplicationEntry() {
  if (stationPage)
    return (
      <LanguageProvider>
        <Suspense fallback={<PageLoading />}>
          <QrStation connection={connection} />
        </Suspense>
      </LanguageProvider>
    )
  if (invitation || import.meta.env.MODE === 'production' || !design || !DraftGallery)
    return <App invitation={invitation} />
  return (
    <Suspense
      fallback={
        <p role="status" lang="ar" dir="rtl">
          جارٍ تحميل مسودات التصميم…
        </p>
      }
    >
      <DraftGallery initialDesign={design} />
    </Suspense>
  )
}
