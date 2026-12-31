import { decodeApplicationKey, sameApplicationKey } from '@nasooholabi/sanad-core/messaging'
import { Button } from '@base-ui/react/button'
import { Dialog } from '@base-ui/react/dialog'
import { Bell, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { readPushKey, setPushSubscription } from './directMessagesApi'
import { NotificationCard } from './NotificationCard'
import { canSuggestNotifications, rememberChoice } from './notificationPreference'

type Props = { userId: string; language: 'en' | 'ar' }
type Settings =
  | { kind: 'loading' }
  | { kind: 'unavailable' }
  | { kind: 'error' }
  | {
      kind: 'ready'
      pushManager: PushManager
      subscription: PushSubscription | null
      enabled: boolean
      applicationServerKey: Uint8Array<ArrayBuffer>
    }

export function MessageNotifications({ onManage, ...props }: Props & { onManage: () => void }) {
  const ar = props.language === 'ar'
  const title = ar ? 'إشعارات الرسائل' : 'Message notifications'
  const close = ar ? 'إغلاق' : 'Close'
  const [open, setOpen] = useState(false)
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (next) onManage()
        setOpen(next)
      }}
    >
      <Dialog.Trigger className="icon-button" aria-label={title} title={title}>
        <Bell size={22} aria-hidden="true" />
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/50" />
        <Dialog.Popup
          className="grade-dialog fixed inset-0 z-50 h-fit max-w-sm rounded-xl"
          dir={ar ? 'rtl' : 'ltr'}
        >
          <div className="flex items-center justify-between gap-2">
            <Dialog.Title className="text-lg font-semibold">{title}</Dialog.Title>
            <Dialog.Close className="icon-button" aria-label={close} title={close}>
              <X size={20} aria-hidden="true" />
            </Dialog.Close>
          </div>
          <Dialog.Description className="my-2">
            {ar
              ? 'تصل التنبيهات على هذا الجهاز عند ورود رسالة خاصة، حتى عندما يكون التطبيق مغلقًا.'
              : 'Get alerts on this device for new direct messages, even when Ashbal is closed.'}
          </Dialog.Description>
          {open && <NotificationSettings {...props} />}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

export function NotificationPrompt(props: Props) {
  const [visible, setVisible] = useState(() => canSuggestNotifications(props.userId))
  if (!visible) return null
  return <NotificationSettings {...props} dismiss={() => setVisible(false)} />
}

function NotificationSettings({ userId, language, dismiss }: Props & { dismiss?: () => void }) {
  const ar = language === 'ar'
  const [state, setState] = useState<Settings>({ kind: 'loading' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const lifecycle = useRef<AbortController | null>(null)
  const supported =
    'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
  const inline = !!dismiss

  useEffect(() => {
    if (!supported) return
    const request = new AbortController()
    lifecycle.current = request
    const { signal } = request
    const session = { userId, signal }
    const timer = setTimeout(() => {
      request.abort()
      setState({ kind: 'error' })
    }, 20_000)
    async function load() {
      try {
        const key = await readPushKey(session)
        if (!key) {
          setState({ kind: 'unavailable' })
          return
        }
        const { pushManager } = await navigator.serviceWorker.ready
        signal.throwIfAborted()
        const applicationServerKey = decodeApplicationKey(key)
        const subscription = await pushManager.getSubscription()
        signal.throwIfAborted()
        if (inline && (subscription || Notification.permission !== 'default')) {
          setState({ kind: 'unavailable' })
          return
        }
        const enabled =
          !!subscription &&
          sameApplicationKey(subscription, applicationServerKey) &&
          (await setPushSubscription(session, {
            action: 'status',
            endpoint: subscription.endpoint,
          }))
        signal.throwIfAborted()
        setState({ kind: 'ready', pushManager, subscription, enabled, applicationServerKey })
      } catch {
        if (!signal.aborted) setState({ kind: 'error' })
      } finally {
        clearTimeout(timer)
      }
    }
    void load()
    return () => {
      clearTimeout(timer)
      request.abort()
    }
  }, [retry, supported, userId, inline])

  async function toggle(settings: Extract<Settings, { kind: 'ready' }>) {
    const request = lifecycle.current
    if (!request) return
    const session = { userId, signal: request.signal }
    const { pushManager, applicationServerKey } = settings
    setBusy(true)
    setError('')
    try {
      let subscription = settings.subscription
      if (settings.enabled && subscription) {
        await setPushSubscription(session, { action: 'disable', endpoint: subscription.endpoint })
      } else {
        if (subscription && !sameApplicationKey(subscription, applicationServerKey)) {
          await subscription.unsubscribe()
          session.signal.throwIfAborted()
          subscription = null
        }
        subscription ??= await pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey,
        })
        session.signal.throwIfAborted()
        await setPushSubscription(session, {
          action: 'enable',
          subscription: subscription.toJSON(),
          language,
        })
      }
      if (!session.signal.aborted) {
        if (settings.enabled) rememberChoice(userId, 'never')
        setState({ ...settings, subscription, enabled: !settings.enabled })
      }
    } catch (cause) {
      if (
        dismiss &&
        (Notification.permission === 'denied' ||
          (cause instanceof DOMException && cause.name === 'NotAllowedError'))
      ) {
        dismiss()
        return
      }
      if (!session.signal.aborted)
        setError(
          Notification.permission === 'denied'
            ? ar
              ? 'اسمح بالإشعارات في إعدادات المتصفح.'
              : 'Allow notifications in your browser settings.'
            : ar
              ? 'تعذّر تحديث الإشعارات. حاول مرة أخرى.'
              : 'Could not update notifications. Try again.',
        )
    } finally {
      if (!session.signal.aborted) setBusy(false)
    }
  }

  const enable = ar ? 'تفعيل الإشعارات' : 'Enable notifications'
  if (dismiss) {
    if (!supported || state.kind !== 'ready' || state.enabled) return null
    if (error) return <p role="status">{error}</p>
    return (
      <NotificationCard
        userId={userId}
        ar={ar}
        busy={busy}
        enable={enable}
        onEnable={() => void toggle(state)}
        dismiss={dismiss}
      />
    )
  }
  if (!supported)
    return (
      <p role="status">
        {ar
          ? 'الإشعارات غير متاحة هنا. على آيفون أو آيباد، أضف التطبيق إلى الشاشة الرئيسية وافتحه منها.'
          : 'Notifications are unavailable here. On iPhone or iPad, add Ashbal to your Home Screen and open it there.'}
      </p>
    )
  if (state.kind === 'loading') return <p role="status">{ar ? 'جارٍ التحميل…' : 'Loading…'}</p>
  if (state.kind === 'unavailable')
    return (
      <p role="status">
        {ar ? 'الإشعارات غير متاحة على هذا الموقع.' : 'Notifications are unavailable on this site.'}
      </p>
    )
  if (state.kind === 'error')
    return (
      <Button
        className="secondary"
        onClick={() => {
          setState({ kind: 'loading' })
          setRetry(retry + 1)
        }}
      >
        {ar ? 'حاول مرة أخرى' : 'Try again'}
      </Button>
    )
  return (
    <>
      {error && <p role="alert">{error}</p>}
      <Button className="secondary" disabled={busy} onClick={() => void toggle(state)}>
        {state.enabled ? (ar ? 'إيقاف الإشعارات' : 'Disable notifications') : enable}
      </Button>
    </>
  )
}
