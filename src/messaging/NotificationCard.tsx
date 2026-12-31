import { Button } from '@base-ui/react/button'
import { useEffect } from 'react'
import { canSuggestNotifications, rememberChoice } from './notificationPreference'

export function NotificationCard({
  userId,
  ar,
  busy,
  enable,
  onEnable,
  dismiss,
}: {
  userId: string
  ar: boolean
  busy: boolean
  enable: string
  onEnable: () => void
  dismiss: () => void
}) {
  // Navigating away without answering also counts as “Not now”.
  useEffect(() => {
    if (canSuggestNotifications(userId)) rememberChoice(userId, 'later')
  }, [userId])

  return (
    <section className="notification-card" aria-labelledby="notification-invite">
      <svg
        aria-hidden="true"
        width="64"
        height="60"
        viewBox="0 0 96 88"
        stroke="#573d26"
        strokeWidth="2.5"
        strokeLinejoin="round"
        strokeLinecap="round"
      >
        <path fill="#fffdf3" d="M10 40Q10 10 46 10T82 40Q82 68 44 68L23 80L25 64Q10 57 10 40Z" />
        <g fill="#573d26" stroke="none">
          <ellipse cx="36" cy="38" rx="3" ry="4" />
          <ellipse cx="56" cy="38" rx="3" ry="4" />
          <ellipse cx="28" cy="45" rx="5" ry="3" fill="#ffab98" />
          <ellipse cx="64" cy="45" rx="5" ry="3" fill="#ffab98" />
        </g>
        <path d="M41 44q5 7 10 0" fill="none" />
        <circle cx="75" cy="16" r="13" fill="#ff987e" />
        <path
          d="M75 9Q75 16 82 16Q75 16 75 23Q75 16 68 16Q75 16 75 9Z"
          stroke="#fffdf3"
          fill="#fffdf3"
        />
      </svg>
      <div>
        <h2 id="notification-invite" className="font-semibold">
          {ar ? 'تحب ننبّهك؟' : 'Want a little nudge?'}
        </h2>
        <p className="text-sm">
          {ar
            ? 'فعّل الإشعارات لتعرف متى تصلك رسالة خاصة جديدة.'
            : 'Get a notification when a new direct message arrives.'}
        </p>
      </div>
      <div className="notification-actions">
        <Button className="primary" disabled={busy} onClick={onEnable}>
          {enable}
        </Button>
        <Button disabled={busy} onClick={dismiss}>
          {ar ? 'ليس الآن' : 'Not now'}
        </Button>
        <Button
          className="underline underline-offset-2"
          disabled={busy}
          onClick={() => {
            rememberChoice(userId, 'never')
            dismiss()
          }}
        >
          {ar ? 'لا تسألني مرة أخرى' : 'Never ask again'}
        </Button>
      </div>
    </section>
  )
}
