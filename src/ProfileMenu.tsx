import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  Globe,
  House,
  ListChecks,
  LogOut,
  UserRound,
} from 'lucide-react'
import type { z } from 'zod'
import type {
  invitationPasswordlessProfileInputSchema,
  invitationProfileInputSchema,
} from '../shared/invitations'
import { ThemeChoices } from './i18n'
import { useLanguage } from './useLanguage'
import { navigatePage, openChildView } from './queryState'
import type { InvitationProfile } from './neon'
import { AccountInitials, AccountList } from './AccountChoices'
import { useDeviceAccounts } from './useDeviceAccounts'

export type Profile = {
  name: string
  localName?: boolean
  pendingName?: boolean
  reviewName?: boolean
  refresh?: () => Promise<void>
  accounts?: { currentUserId: string; add: () => void; beforeChange?: () => boolean }
  image: string | null
  update: (name: string, image?: string | null, previousName?: string) => Promise<void>
  invitation?: InvitationProfile
  openChanges?: () => void
  updateInvitation?: (
    details: z.input<
      typeof invitationProfileInputSchema | typeof invitationPasswordlessProfileInputSchema
    >,
  ) => Promise<void>
}

export function ProfileMenu({
  profile,
  studentCourseId,
  offline = false,
  leave,
  disabled = false,
}: {
  profile?: Profile
  studentCourseId?: string | undefined
  offline?: boolean
  leave: () => void
  disabled?: boolean
}) {
  const { language, setLanguage, t } = useLanguage()
  const targetLanguage = language === 'ar' ? 'en' : 'ar'
  const [open, setOpen] = useState(false)
  const [failedImage, setFailedImage] = useState<string | null>(null)
  const panelId = useId()
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false)
        trigger.current?.focus()
      }
    }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('keydown', escape)
    }
  }, [open])
  const photo =
    profile?.image && profile.image !== failedImage ? (
      <img src={profile.image} alt="" onError={() => setFailedImage(profile.image)} />
    ) : null
  return (
    <div
      className="profile-menu"
      ref={root}
      onBlur={(event) => {
        // A tap on an already focused button can blur it before the click in
        // WebKit. Outside taps are handled by the document's pointer listener.
        if (
          event.relatedTarget instanceof Node &&
          !event.currentTarget.contains(event.relatedTarget)
        )
          setOpen(false)
      }}
    >
      <button
        ref={trigger}
        type="button"
        className="profile-trigger"
        aria-label={
          language === 'ar'
            ? '\u0627\u0644\u0645\u0644\u0641 \u0627\u0644\u0634\u062e\u0635\u064a'
            : 'Profile'
        }
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen(!open)}
      >
        {photo ?? <UserRound size={21} aria-hidden="true" />}
      </button>
      {open && (
        <div className="profile-panel" id={panelId}>
          <ProfileAccounts
            key={offline ? 'offline' : profile?.accounts?.currentUserId}
            name={profile?.name}
            photo={photo}
            accounts={offline ? undefined : profile?.accounts}
            disabled={disabled}
          >
            {profile && (
              <button
                type="button"
                disabled={offline && !profile.localName}
                onClick={() => {
                  setOpen(false)
                  openChildView({
                    view: 'profile',
                    ...(studentCourseId ? { course: studentCourseId } : {}),
                  })
                }}
              >
                <UserRound size={18} aria-hidden="true" />{' '}
                {language === 'ar' ? 'إعدادات الملف الشخصي' : 'Profile settings'}
              </button>
            )}
            {profile?.openChanges && (
              <button
                type="button"
                disabled={disabled}
                onClick={() => {
                  setOpen(false)
                  profile.openChanges?.()
                }}
              >
                <ListChecks size={18} aria-hidden="true" />{' '}
                {language === 'ar' ? 'تغييراتي' : 'My changes'}
              </button>
            )}
            <button type="button" disabled={disabled} onClick={() => navigatePage('home')}>
              <House size={18} aria-hidden="true" />{' '}
              {language === 'ar' ? 'الصفحة الرئيسية' : 'Homepage'}
            </button>
            <div className="profile-preferences">
              <ThemeChoices />
              <button
                type="button"
                lang={targetLanguage}
                onClick={() => setLanguage(targetLanguage)}
              >
                <Globe size={15} aria-hidden="true" />
                {targetLanguage === 'ar' ? 'العربية' : 'English'}
              </button>
            </div>
            <button type="button" className="profile-signout" disabled={disabled} onClick={leave}>
              <LogOut className="icon-directional" size={18} aria-hidden="true" /> {t('Sign out')}
            </button>
          </ProfileAccounts>
        </div>
      )}
    </div>
  )
}

function ProfileAccounts({
  name,
  photo,
  accounts,
  disabled,
  children,
}: {
  name?: string
  photo: ReactNode
  accounts?: Profile['accounts']
  disabled: boolean
  children: ReactNode
}) {
  const { language } = useLanguage()
  const [switching, setSwitching] = useState(false)
  const device = useDeviceAccounts(accounts?.currentUserId, !!accounts)
  const current = device.accounts.find((account) => account.userId === accounts?.currentUserId)
  const back = language === 'ar' ? 'رجوع' : 'Back'
  const switcher = switching ? accounts : undefined
  return (
    <>
      {(name || accounts) && (
        <div className="profile-heading">
          {!switcher && (
            <>
              {photo ?? <AccountInitials name={name || current?.name || ''} />}
              <span className="account-identity">
                <strong>
                  <bdi>{name || current?.name}</bdi>
                </strong>
                {current?.identifier && (
                  <small>
                    <bdi dir="ltr">{current.identifier}</bdi>
                  </small>
                )}
              </span>
            </>
          )}
          {accounts && (
            <button
              type="button"
              className={switcher ? 'profile-back' : 'profile-switch'}
              aria-label={switcher ? back : undefined}
              title={switcher ? back : undefined}
              onClick={() => setSwitching(!switching)}
            >
              {switcher ? (
                <ChevronLeft className="icon-directional" size={18} aria-hidden="true" />
              ) : (
                <>
                  {language === 'ar' ? 'تبديل' : 'Switch'}
                  <ChevronRight className="icon-directional" size={14} aria-hidden="true" />
                </>
              )}
            </button>
          )}
          {switcher && <strong>{language === 'ar' ? 'تبديل الحساب' : 'Switch account'}</strong>}
        </div>
      )}
      {switcher ? (
        <AccountList {...switcher} disabled={disabled} device={device} inPanel />
      ) : (
        children
      )}
    </>
  )
}
