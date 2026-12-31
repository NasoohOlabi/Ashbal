import { useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { LanguageSwitch } from './i18n'
import { useLanguage } from './useLanguage'
import { WorkspaceLoading } from './WorkspaceLoading'
import { usePwaRegistration } from './pwa'
import './auth.css'

type SignInFailure = 'invalid' | 'device-limit' | 'unavailable'
const signedInSchema = z.object({ user: z.object({ id: z.string().min(1) }) })

async function redeemInvitation(
  code: string,
  courseId: string | undefined,
): Promise<SignInFailure | { userId?: string }> {
  try {
    const response = await fetch('/api/auth/sign-in/invitation', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
      cache: 'no-store',
    })
    if (response.ok) {
      if (!courseId) return {}
      const body: unknown = await response.json().catch(() => undefined)
      return { userId: signedInSchema.safeParse(body).data?.user.id }
    }
    if (response.status === 409) return 'device-limit'
    if (response.status === 400 || response.status === 401) return 'invalid'
    return 'unavailable'
  } catch {
    return 'unavailable'
  }
}

export function InvitationSignIn({
  code,
  courseId,
  dismiss,
  onCourseSignIn,
}: {
  code: string | null
  courseId?: string
  dismiss: () => void
  onCourseSignIn: (userId: string, courseId: string) => void
}) {
  const { language, t } = useLanguage()
  const ar = language === 'ar'
  const [failure, setFailure] = useState<SignInFailure | null>(code ? null : 'invalid')
  usePwaRegistration(!!failure)
  const redemption = useRef<ReturnType<typeof redeemInvitation>>(undefined)
  useEffect(() => {
    if (!code) return
    let active = true
    const redeem = async () => {
      if (document.visibilityState !== 'visible') return
      document.removeEventListener('visibilitychange', redeem)
      redemption.current ??= redeemInvitation(code, courseId)
      const outcome = await redemption.current
      if (!active) return
      if (typeof outcome !== 'string') {
        try {
          const [{ clearOfflineAccess }, { announceSessionChange, resetWorkspace }] =
            await Promise.all([import('./offlineAccess'), import('./neon')])
          if (!active) return
          clearOfflineAccess()
          if (courseId && outcome.userId) {
            window.history.replaceState(null, '', window.location.pathname + '?page=app')
            announceSessionChange()
            onCourseSignIn(outcome.userId, courseId)
          } else resetWorkspace()
        } catch {
          if (active) window.location.replace('/?page=app')
        }
      } else setFailure(outcome)
    }
    document.addEventListener('visibilitychange', redeem)
    void redeem()
    return () => {
      active = false
      document.removeEventListener('visibilitychange', redeem)
    }
  }, [code, courseId, onCourseSignIn])
  if (!failure) return <WorkspaceLoading message={ar ? 'جارٍ تسجيل الدخول…' : 'Signing you in…'} />
  return (
    <main id="main-content" tabIndex={-1} className="workspace-auth panel space-y-3">
      <LanguageSwitch />
      <p role="alert">
        {failure === 'device-limit'
          ? t('Five accounts are signed in. Sign out of one to add another.')
          : failure === 'invalid'
            ? ar
              ? 'رابط الدعوة غير صالح أو انتهت صلاحيته.'
              : 'This invitation link is invalid or has expired.'
            : ar
              ? 'تعذّر فتح الدعوة. حاول فتح الرابط مجدداً.'
              : 'Could not open the invitation. Try opening the link again.'}
      </p>
      <button type="button" className="secondary" onClick={dismiss}>
        {ar ? 'متابعة' : 'Continue'}
      </button>
    </main>
  )
}
