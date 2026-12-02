import { useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { useLanguage } from './useLanguage'

import { telegramLaunch, type TelegramLaunch } from './telegramMiniApp'

const attemptSchema = z.object({ attempt: z.string().min(1) })

type TelegramAction =
  { action: 'begin'; initData: string } | { action: 'finish' | 'cancel'; attempt: string }

function postTelegram(body: TelegramAction, signal: AbortSignal) {
  return fetch('/api/auth/sign-in/telegram', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    keepalive: body.action === 'cancel',
    signal,
  })
}

const copy = {
  title: ['Sign in with Telegram', 'تسجيل الدخول باستخدام تيليجرام'],
  cancel: ['Cancel Telegram sign-in', 'إلغاء تسجيل الدخول عبر تيليجرام'],
  consent: [
    'Telegram will ask you to share your Telegram number. It must match the verified sign-in phone on your activated Ashbal account.',
    'سيطلب منك تيليجرام مشاركة رقم هاتفك الموثّق لديه. يجب أن يطابق رقم الهاتف الموثّق لتسجيل الدخول إلى حسابك المفعّل في أشبال.',
  ],
  unavailable: [
    'Reopen Ashbal in an up-to-date Telegram app, or sign in with your phone number and password.',
    'أعد فتح أشبال في تطبيق تيليجرام محدّث، أو سجّل الدخول برقم هاتفك وكلمة المرور.',
  ],
  busy: [
    'A Telegram sign-in is already in progress. Try again shortly or use your password.',
    'هناك محاولة تسجيل دخول جارية عبر تيليجرام. حاول مجددًا بعد قليل أو استخدم كلمة المرور.',
  ],
  declined: [
    'Phone sharing was cancelled. Try again or sign in with your phone number and password.',
    'أُلغيت مشاركة رقم الهاتف. حاول مجددًا أو سجّل الدخول برقم هاتفك وكلمة المرور.',
  ],
  rejected: [
    'Telegram sign-in could not be verified. Use the sign-in phone and password for your activated Ashbal account.',
    'تعذّر التحقّق من تسجيل الدخول عبر تيليجرام. استخدم رقم هاتف تسجيل الدخول وكلمة المرور لحسابك المفعّل في أشبال.',
  ],
} satisfies Record<string, [string, string]>

type Failure = 'unavailable' | 'busy' | 'declined' | 'rejected' | 'device-limit'

async function signInWithTelegram({
  launch,
  signal,
}: {
  launch: TelegramLaunch
  signal: AbortSignal
}): Promise<Failure | null> {
  let attempt: string | undefined
  try {
    const begin = await postTelegram(
      { action: 'begin', initData: launch.initData },
      AbortSignal.any([signal, AbortSignal.timeout(10000)]),
    )
    if (begin.status === 409) return 'busy'
    if (begin.status === 401) return 'rejected'
    if (begin.status !== 200) return 'unavailable'
    attempt = attemptSchema.parse(await begin.json()).attempt

    const shared = await launch.bridge.requestContact(
      AbortSignal.any([signal, AbortSignal.timeout(60000)]),
    )
    if (!shared) return 'declined'

    const finishSignal = AbortSignal.any([signal, AbortSignal.timeout(15000)])
    for (let poll = 0; poll < 20; poll += 1) {
      const finish = await postTelegram({ action: 'finish', attempt }, finishSignal)
      if (finish.status === 200) {
        attempt = undefined
        return null
      }
      if (finish.status === 409) return 'device-limit'
      if (finish.status === 401) return 'rejected'
      if (finish.status !== 202) return 'unavailable'
      await new Promise((resolve) => window.setTimeout(resolve, 750))
    }
    return 'unavailable'
  } catch {
    return signal.aborted ? 'declined' : 'unavailable'
  } finally {
    if (attempt)
      void postTelegram({ action: 'cancel', attempt }, AbortSignal.timeout(5000)).catch(() => {})
  }
}

export function TelegramSignIn({
  busy,
  disabled,
  setBusy,
  onSignIn,
  deviceLimitMessage,
}: {
  busy: boolean
  disabled: boolean
  setBusy: (busy: boolean) => void
  onSignIn: () => Promise<void>
  deviceLimitMessage: string
}) {
  const { language, t, errorMessage } = useLanguage()
  const [failure, setFailure] = useState<Failure>()
  const active = useRef<AbortController | null>(null)
  useEffect(
    () => () => {
      const controller = active.current
      active.current = null
      if (controller) {
        controller.abort()
        setBusy(false)
      }
    },
    [setBusy],
  )

  const launch = telegramLaunch()
  if (!launch) return null
  const languageIndex = language === 'ar' ? 1 : 0
  const start = async () => {
    if (!launch || launch === 'unavailable' || disabled || active.current) return
    const controller = new AbortController()
    active.current = controller
    setBusy(true)
    setFailure(undefined)
    try {
      const result = await signInWithTelegram({ launch, signal: controller.signal })
      if (active.current !== controller) return
      if (result) setFailure(result)
      else await onSignIn()
    } catch {
      if (active.current === controller) setFailure('unavailable')
    } finally {
      if (active.current === controller) {
        active.current = null
        setBusy(false)
      }
    }
  }

  if (launch === 'unavailable') return <p className="muted">{copy.unavailable[languageIndex]}</p>
  return (
    <div className="space-y-2">
      <button
        type="button"
        className="primary auth-sign-in"
        aria-describedby="telegram-sign-in-consent"
        disabled={disabled || busy}
        onClick={() => void start()}
      >
        {busy ? t('Please wait…') : copy.title[languageIndex]}
      </button>
      <p className="muted" id="telegram-sign-in-consent">
        {copy.consent[languageIndex]}
      </p>
      {busy && (
        <button type="button" className="secondary" onClick={() => active.current?.abort()}>
          {copy.cancel[languageIndex]}
        </button>
      )}
      {failure && (
        <p role="alert">
          {failure === 'device-limit'
            ? errorMessage(deviceLimitMessage)
            : copy[failure][languageIndex]}
        </p>
      )}
    </div>
  )
}
