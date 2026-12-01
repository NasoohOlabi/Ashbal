import { useState, useSyncExternalStore, type MouseEvent } from 'react'
import { courseNameArCompact, courseNameEn } from './brand/names'
import { useLanguage } from './useLanguage'
import { installAvailability, subscribeInstall, takeInstallPrompt } from './installPrompt'
import './install.css'

const copy = {
  en: {
    install: `Install ${courseNameEn}`,
    opening: 'Opening install prompt…',
    close: 'Close install help',
    ios: 'In Safari, tap Share, then Add to Home Screen.',
    other: 'Open your browser menu and choose Install app or Add to Home screen, if available.',
    dismissed: 'Installation was dismissed. You can use your browser menu to install later.',
    accepted: 'Follow your browser’s instructions to finish installing.',
    completed: 'The app was installed or opened.',
    aborted: 'Installation was canceled or could not complete.',
    error: 'The install prompt could not open. Use your browser menu to install.',
  },
  ar: {
    install: `تثبيت ${courseNameArCompact}`,
    opening: 'جارٍ فتح طلب التثبيت…',
    close: 'إغلاق إرشادات التثبيت',
    ios: 'في سفاري، اضغط على مشاركة، ثم إضافة إلى الشاشة الرئيسية.',
    other:
      'افتح قائمة المتصفح واختر تثبيت التطبيق أو إضافة إلى الشاشة الرئيسية، إن كان الخيار متاحًا.',
    dismissed: 'تم إغلاق طلب التثبيت. يمكنك استخدام قائمة المتصفح للتثبيت لاحقًا.',
    accepted: 'اتبع تعليمات المتصفح لإكمال التثبيت.',
    completed: 'تم تثبيت التطبيق أو فتحه.',
    aborted: 'تم إلغاء التثبيت أو تعذر إكماله.',
    error: 'تعذر فتح طلب التثبيت. استخدم قائمة المتصفح للتثبيت.',
  },
}

function isAppleMobile() {
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  )
}

export function InstallApp() {
  const { language } = useLanguage()
  const text = copy[language]
  const availability = useSyncExternalStore(subscribeInstall, installAvailability)
  const [open, setOpen] = useState(false)
  const [status, setStatus] = useState<
    'dismissed' | 'accepted' | 'completed' | 'aborted' | 'error' | null
  >(null)
  const [busy, setBusy] = useState(false)

  if (availability === 'installed' || availability === 'checking') return null

  async function install(event: MouseEvent<HTMLButtonElement>) {
    if (!event.nativeEvent.isTrusted) return
    if ('install' in navigator && typeof navigator.install === 'function') {
      setBusy(true)
      setStatus(null)
      setOpen(false)
      try {
        await navigator.install()
        setStatus('completed')
      } catch (error) {
        setStatus(error instanceof Error && error.name === 'AbortError' ? 'aborted' : 'error')
      } finally {
        setBusy(false)
      }
      return
    }
    const current = takeInstallPrompt()
    if (!current) {
      setOpen(true)
      return
    }
    setBusy(true)
    setStatus(null)
    try {
      // Invoke the native prompt within the click before awaiting anything.
      const result = current.prompt()
      await result
      const choice = await current.userChoice
      if (typeof choice === 'object' && choice !== null && 'outcome' in choice) {
        if (choice.outcome === 'accepted') setStatus('accepted')
        else if (choice.outcome === 'dismissed') setStatus('dismissed')
      }
    } catch {
      setStatus('error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="install-strip" aria-label={text.install}>
      <div className="install-strip-inner">
        <button
          type="button"
          className="install-button"
          disabled={busy}
          onClick={(event) => void install(event)}
        >
          {busy ? text.opening : text.install}
        </button>
        {open && (
          <button type="button" className="install-close" onClick={() => setOpen(false)}>
            {text.close}
          </button>
        )}
      </div>
      {open && <p className="install-guidance">{isAppleMobile() ? text.ios : text.other}</p>}
      {status && (
        <p className="install-guidance" role="status">
          {text[status]}
        </p>
      )}
    </section>
  )
}
