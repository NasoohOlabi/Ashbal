import { WorkspaceBackButton } from './WorkspaceBackButton'
import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { invitationResponseSchema } from '../shared/invitations'
import { CopyableInvitation } from './InviteAccounts'
import { request } from './neon'
import { useLanguage } from './useLanguage'
import { returnToParent } from './queryState'
import type { Profile } from './ProfileMenu'
import { WorkspaceNavigation } from './WorkspaceNavigation'
import { WorkspacePageHeader } from './WorkspacePageHeader'

type ViewerState =
  | { kind: 'ready' | 'loading' | 'unavailable' }
  | { kind: 'done'; invitations: ReturnType<typeof invitationResponseSchema.parse>['invitations'] }

export function InvitationMessageViewer({
  userId,
  requestId,
  profile,
  signOut,
}: {
  userId: string
  requestId: string
  profile: Profile
  signOut: () => void
}) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const [state, setState] = useState<ViewerState>(
    requestId ? { kind: 'ready' } : { kind: 'unavailable' },
  )
  const generation = useRef(0)
  const sending = useRef(false)

  useEffect(() => {
    const invalidate = () => {
      generation.current++
    }
    const clear = () => {
      invalidate()
      flushSync(() => {
        setState((previous) => (previous.kind === 'ready' ? previous : { kind: 'unavailable' }))
      })
    }
    window.addEventListener('pagehide', clear)
    return () => {
      invalidate()
      window.removeEventListener('pagehide', clear)
    }
  }, [])

  async function reveal() {
    if (sending.current) return
    sending.current = true
    const current = generation.current
    setState({ kind: 'loading' })
    try {
      const result = invitationResponseSchema.parse(
        await request('/api/admin/accounts/invite-message', userId, { requestId }),
      )
      if (generation.current !== current) return
      setState({ kind: 'done', invitations: result.invitations })
    } catch {
      if (generation.current === current) setState({ kind: 'unavailable' })
    } finally {
      sending.current = false
    }
  }

  const back = {
    label: ar ? 'العودة إلى الطلاب' : 'Back to students',
    onClick: () =>
      returnToParent({
        view: 'settings',
        settingsSection: 'students',
        student: '',
        account: '',
        inviteMessage: '',
      }),
  }

  return (
    <div className="workspace">
      <WorkspaceNavigation
        workspaceRole="administrator"
        profile={profile}
        leave={signOut}
        back={back}
      />
      <main id="main-content" tabIndex={-1} className="workspace-main">
        <WorkspacePageHeader title={ar ? 'رسالة الدعوة الخاصة' : 'Private invitation message'} />
        <section className="panel space-y-3">
          {state.kind === 'ready' && (
            <button className="primary" onClick={() => void reveal()}>
              {ar ? 'إظهار الدعوة' : 'Reveal invitation'}
            </button>
          )}
          {state.kind === 'loading' && <p role="status">{ar ? 'جارٍ التحميل…' : 'Loading…'}</p>}
          {state.kind === 'unavailable' && (
            <p role="alert">
              {ar
                ? 'الرسالة غير متاحة أو انتهت صلاحيتها. افتح سجل الطالب أو المعلم لإنشاء رابط دعوة جديد.'
                : 'The message is unavailable or expired. Open the student or teacher record to create a new invitation link.'}
            </p>
          )}
          {state.kind === 'done' && (
            <>
              <p>
                {ar
                  ? 'أرسل كل رسالة إلى صاحب الحساب بشكل خاص. ستختفي الرسائل عند مغادرة الصفحة.'
                  : 'Send each message privately to its recipient. The messages disappear when you leave this page.'}
              </p>
              {state.invitations.map((invitation) => (
                <CopyableInvitation key={invitation.phone} invitation={invitation} ar={ar} />
              ))}
            </>
          )}
          <WorkspaceBackButton label={back.label} onClick={back.onClick} />
        </section>
      </main>
    </div>
  )
}
