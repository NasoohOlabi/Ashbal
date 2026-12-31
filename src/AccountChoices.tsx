import { Check, ChevronRight, UserRoundPlus } from 'lucide-react'
import { useLanguage } from './useLanguage'
import { useDeviceAccounts } from './useDeviceAccounts'

type AccountProps = {
  currentUserId?: string
  add: () => void
  disabled?: boolean
  beforeChange?: () => boolean
}

export function AccountInitials({ name }: { name: string }) {
  const initials = name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => Array.from(word)[0])
    .join('')
  return (
    <span aria-hidden="true" className="account-avatar">
      {initials.toUpperCase()}
    </span>
  )
}

export function AccountChoices(props: AccountProps) {
  const device = useDeviceAccounts(props.currentUserId)
  return <AccountList {...props} device={device} />
}

export function AccountList({
  currentUserId,
  add,
  disabled,
  beforeChange,
  device,
  inPanel = false,
}: AccountProps & { device: ReturnType<typeof useDeviceAccounts>; inPanel?: boolean }) {
  const { language, t } = useLanguage()
  const { accounts, busy, error, switchAccount } = device
  if (!currentUserId && !accounts.length) return null
  return (
    <div className="account-choices">
      <div className="account-list">
        {accounts.map((account) => (
          <button
            key={account.userId}
            type="button"
            className={currentUserId ? undefined : 'primary saved-account'}
            disabled={disabled || busy || account.userId === currentUserId}
            aria-current={account.userId === currentUserId || undefined}
            onClick={() => {
              if (!beforeChange || beforeChange()) void switchAccount(account.userId)
            }}
          >
            {inPanel && <AccountInitials name={account.name} />}
            <span className="account-identity">
              <bdi>{account.name}</bdi>{' '}
              <small>
                <bdi>
                  {account.identifier ||
                    (language === 'ar' ? 'رقم الهاتف غير متاح' : 'Phone unavailable')}
                </bdi>
              </small>
            </span>
            {account.userId === currentUserId && (
              <>
                {inPanel && <Check size={18} aria-hidden="true" />}
                <small className={inPanel ? 'sr-only' : undefined}>
                  {language === 'ar' ? 'الحساب الحالي' : 'Current account'}
                </small>
              </>
            )}
            {!currentUserId && (
              <span className="saved-account-action">
                {t('Sign in')}
                <ChevronRight className="icon-directional" size={18} aria-hidden="true" />
              </span>
            )}
          </button>
        ))}
      </div>
      {error && (
        <p role="alert">
          {language === 'ar'
            ? 'تعذر تحميل الحسابات أو تبديلها.'
            : 'Could not load or switch accounts.'}
        </p>
      )}
      <button
        type="button"
        disabled={disabled || busy}
        onClick={() => {
          if (!beforeChange || beforeChange()) add()
        }}
      >
        {inPanel && <UserRoundPlus size={18} aria-hidden="true" />}
        {t('Sign in to another account')}
      </button>
    </div>
  )
}
