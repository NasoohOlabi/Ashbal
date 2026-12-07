import { useState, useSyncExternalStore, type MouseEvent } from 'react'
import { courseNameArCompact, courseNameEn } from './brand/names'
import { useLanguage } from './useLanguage'
import { installAvailability, subscribeInstall, takeInstallPrompt } from './installPrompt'
import './install.css'

const copy = {
  en: {
    install: `Install ${courseNameEn}`,
    station: {
      install: 'Install station',
      benefit: 'Open the station from your home screen.',
      pairing:
        'If the installed app asks to pair, ask the person who sent you the station link for help.',
      ios: 'Open this page in Safari. Tap Share, then Add to Home Screen. Turn on Open as Web App if shown.',
      other:
        'Open this page in your browser. In its menu, choose Install app or Add to Home screen.',
    },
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
    station: {
      install: 'تثبيت المحطة',
      benefit: 'افتح المحطة من الشاشة الرئيسية.',
      pairing: 'إذا طلب التطبيق المثبّت الاقتران، اطلب المساعدة ممن أرسل إليك رابط المحطة.',
      ios: 'افتح هذه الصفحة في سفاري. اضغط على مشاركة، ثم إضافة إلى الشاشة الرئيسية. فعّل فتح كتطبيق ويب إذا ظهر الخيار.',
      other:
        'افتح هذه الصفحة في متصفحك. من قائمته، اختر تثبيت التطبيق أو إضافة إلى الشاشة الرئيسية.',
    },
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

export function InstallApp({ station = false }: { station?: boolean }) {
  const { language } = useLanguage()
  const text = copy[language]
  const app = station ? text.station : text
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
        const aborted = error instanceof Error && error.name === 'AbortError'
        setStatus(aborted ? 'aborted' : 'error')
        if (station && !aborted) setOpen(true)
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
      if (station) setOpen(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section
      className={station ? 'install-strip install-station' : 'install-strip'}
      aria-label={app.install}
    >
      <div className="install-strip-inner">
        <button
          type="button"
          className="install-button"
          disabled={busy}
          onClick={(event) => void install(event)}
        >
          {busy ? text.opening : app.install}
        </button>
        {station && !open && <p className="install-benefit">{text.station.benefit}</p>}
        {open && (
          <button type="button" className="install-close" onClick={() => setOpen(false)}>
            {text.close}
          </button>
        )}
      </div>
      {open && <p className="install-guidance">{isAppleMobile() ? app.ios : app.other}</p>}
      {open && station && <p className="install-guidance">{text.station.pairing}</p>}
      {status && (
        <p className="install-guidance" role="status">
          {text[status]}
        </p>
      )}
    </section>
  )
}
