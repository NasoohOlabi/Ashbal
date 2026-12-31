import { useEffect, useState } from 'react'
import { AshbalLogo } from './brand/components'
import { courseNameAr, courseNameEn } from './brand/names'
import { DawnAttendanceJourney } from './DawnAttendanceJourney'
import { DawnMilestonePosters } from './DawnMilestonePosters'
import { LanguageSwitch } from './i18n'
import { checkForPwaUpdate, supportsPwaUpdates, usePwaRegistration } from './pwa'
import { useLanguage } from './useLanguage'
import './home.css'

const copy = {
  en: {
    nav: 'Course information',
    studentAccess: 'For our students',
    studentAccessBody: `View your attendance in the ${courseNameEn} app.`,
    signIn: 'Sign in',
    goToApp: 'Go to app',
    eyebrow: 'A journey with the Quran',
    title: 'Recite with care. Grow with every verse.',
    intro:
      'A course in Quran recitation, built around attentive practice and a steady relationship with the words we read.',
    explore: 'Course outline',
    enrollment: 'Enrollment',
    notice:
      'Course preview: the outline, teachers, dates, fees, enrollment and contact details are placeholders awaiting confirmation.',
    outcomes: 'A practice to return to',
    outcomesIntro:
      'The proposed course makes space to listen, practise and grow in confidence at a thoughtful pace.',
    outcome1: 'Read with attention',
    outcome1Body: 'Develop a more mindful approach to pronunciation and recitation.',
    outcome2: 'Practise consistently',
    outcome2Body: 'Build a regular rhythm of reading and review.',
    outcome3: 'Learn together',
    outcome3Body: 'Make room for guidance, questions and reflection.',
    curriculum: 'A proposed path through the course',
    curriculumIntro: 'The final curriculum will be confirmed before enrollment opens.',
    lesson1: 'Foundations',
    lesson1Body: 'Begin with the building blocks of clear recitation.',
    lesson2: 'Guided recitation',
    lesson2Body: 'Listen and practise passages with attention to detail.',
    lesson3: 'Review and reflection',
    lesson3Body: 'Revisit what you have learned and continue practising.',
    audience: 'Who is it for?',
    audienceBody:
      'For anyone interested in making time for Quran recitation. The prerequisites are to be confirmed.',
    teacher: 'Your teacher',
    teacherBody: 'Teacher information will be shared once confirmed.',
    schedule: 'Time and place',
    scheduleBody: 'Dates, schedule, location or online format, and fees are yet to be confirmed.',
    register: 'Enrollment',
    registerBody: 'Enrollment is not open yet. Registration details will be shared when confirmed.',
    faq: 'Questions',
    q1: 'When does the course start?',
    a1: 'The start date and schedule are awaiting confirmation.',
    q2: 'Do I need previous experience?',
    a2: 'The prerequisites will be confirmed with the course details.',
    q3: 'How can I get in touch?',
    a3: 'Contact details will be shared once confirmed.',
    contact: 'Contact',
    contactBody: 'Contact information is awaiting confirmation.',
    footer: 'A space for a thoughtful journey with the Quran.',
  },
  ar: {
    nav: 'معلومات الدورة',
    studentAccess: 'لطلابنا',
    studentAccessBody: `تابع حضورك في ${courseNameAr}.`,
    signIn: 'تسجيل الدخول',
    goToApp: 'الذهاب إلى التطبيق',
    eyebrow: 'رحلة مع القرآن',
    title: 'تلاوة بعناية، ونمو مع كل آية.',
    intro: 'دورة في تلاوة القرآن الكريم، تقوم على الممارسة المتأنية والصلة المستمرة بكلمات الله.',
    explore: 'استكشف الدورة',
    enrollment: 'معلومات التسجيل',
    notice:
      'معاينة للدورة: المحاور والمعلمون والمواعيد والرسوم والتسجيل وبيانات التواصل معلومات أولية بانتظار التأكيد.',
    outcomes: 'ممارسة نعود إليها',
    outcomesIntro: 'تمنح الدورة المقترحة مساحة للاستماع والتدرب والنمو في الثقة بخطوات متأنية.',
    outcome1: 'اقرأ بانتباه',
    outcome1Body: 'نمِّ عنايتك بالنطق والتلاوة.',
    outcome2: 'تدرّب باستمرار',
    outcome2Body: 'ابنِ عادة منتظمة للقراءة والمراجعة.',
    outcome3: 'تعلّم مع الآخرين',
    outcome3Body: 'أفسح مجالاً للتوجيه والأسئلة والتأمل.',
    curriculum: 'مسار مقترح للدورة',
    curriculumIntro: 'سيُؤكّد المنهج النهائي قبل فتح التسجيل.',
    lesson1: 'الأساسيات',
    lesson1Body: 'ابدأ بأسس التلاوة الواضحة.',
    lesson2: 'التلاوة الموجّهة',
    lesson2Body: 'استمع وتدرّب على مقاطع مع الانتباه للتفاصيل.',
    lesson3: 'المراجعة والتأمل',
    lesson3Body: 'راجع ما تعلمته وواصل الممارسة.',
    audience: 'لمن هذه الدورة؟',
    audienceBody: 'لكل من يرغب في تخصيص وقت لتلاوة القرآن. المتطلبات السابقة بانتظار التأكيد.',
    teacher: 'المعلم',
    teacherBody: 'ستُنشر معلومات المعلم بعد تأكيدها.',
    schedule: 'الزمان والمكان',
    scheduleBody: 'المواعيد والجدول والمكان أو طريقة المشاركة عن بُعد والرسوم بانتظار التأكيد.',
    register: 'التسجيل',
    registerBody: 'التسجيل غير مفتوح بعد. ستُنشر تفاصيل التسجيل عند تأكيدها.',
    faq: 'أسئلة شائعة',
    q1: 'متى تبدأ الدورة؟',
    a1: 'موعد البدء والجدول بانتظار التأكيد.',
    q2: 'هل أحتاج إلى خبرة سابقة؟',
    a2: 'ستُؤكّد المتطلبات السابقة مع تفاصيل الدورة.',
    q3: 'كيف أتواصل معكم؟',
    a3: 'ستُنشر بيانات التواصل بعد تأكيدها.',
    contact: 'التواصل',
    contactBody: 'بيانات التواصل بانتظار التأكيد.',
    footer: 'مساحة لرحلة متأنية مع القرآن الكريم.',
  },
}

export function HomePage({ onOpenApp, error }: { onOpenApp: () => void; error?: string }) {
  const { language } = useLanguage()
  const [signedIn, setSignedIn] = useState<boolean>()
  usePwaRegistration(signedIn !== undefined)
  const [adminUserId, setAdminUserId] = useState<string | null>(null)
  useEffect(() => {
    let active = true
    let request = 0
    let removeSessionListeners: (() => void) | undefined
    let connectedUser: string | undefined
    let releaseConnection: (() => void) | undefined
    const auth = import('./neon')
    const disconnectSocket = () => {
      releaseConnection?.()
      releaseConnection = undefined
      connectedUser = undefined
    }
    const refreshSession = () => {
      const currentRequest = ++request
      setSignedIn(undefined)
      setAdminUserId(null)
      void auth
        .then(async ({ authClient, getAccount }) => {
          const { data } = await authClient.getSession({ query: { disableRefresh: true } })
          const userId = data?.user?.id
          if (!active || request !== currentRequest) return
          if (connectedUser !== userId) disconnectSocket()
          setSignedIn(!!userId)
          if (!userId) return
          const account = await getAccount(userId, () => active && request === currentRequest)
          if (!active || request !== currentRequest) return
          const canRead =
            account.canRead &&
            !account.invitationProfile?.requiresSetup &&
            (account.expiresAt === null || Date.parse(account.expiresAt) > Date.now())
          if (canRead && account.role === 'administrator') setAdminUserId(userId)
          if (!canRead) disconnectSocket()
          if (!canRead || !supportsPwaUpdates() || connectedUser === userId) return
          const { subscribeWorkspaceReconnect } = await import('./syncStream')
          if (!active || request !== currentRequest) return
          // Check the worker when the socket reconnects after a deployment closes the transport.
          releaseConnection = subscribeWorkspaceReconnect(userId, checkForPwaUpdate)
          connectedUser = userId
        })
        .catch(() => {
          if (active && request === currentRequest) {
            setSignedIn((current) => current ?? false)
            disconnectSocket()
          }
        })
    }
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) refreshSession()
    }
    const disconnected = () => {
      request++
      setAdminUserId(null)
    }
    refreshSession()
    window.addEventListener('focus', refreshSession)
    window.addEventListener('pageshow', restored)
    window.addEventListener('online', refreshSession)
    window.addEventListener('offline', disconnected)
    void auth
      .then(({ sessionChangeEvent, sessionChangeSource }) => {
        if (!active) return
        const storageChanged = (event: StorageEvent) => {
          if (event.key === sessionChangeEvent) refreshSession()
        }
        window.addEventListener('storage', storageChanged)
        let channel: BroadcastChannel | undefined
        try {
          channel = new BroadcastChannel(sessionChangeEvent)
          channel.onmessage = (event: MessageEvent<unknown>) => {
            if (event.data !== sessionChangeSource) refreshSession()
          }
        } catch {
          /* BroadcastChannel can be unavailable. */
        }
        removeSessionListeners = () => {
          window.removeEventListener('storage', storageChanged)
          channel?.close()
        }
      })
      .catch(() => {})
    return () => {
      active = false
      disconnectSocket()
      window.removeEventListener('focus', refreshSession)
      window.removeEventListener('pageshow', restored)
      window.removeEventListener('online', refreshSession)
      window.removeEventListener('offline', disconnected)
      removeSessionListeners?.()
    }
  }, [])
  const c = copy[language]
  return (
    <div
      className="ashbal-site ashbal-home"
      dir={language === 'ar' ? 'rtl' : 'ltr'}
      lang={language}
    >
      <header className="home-header">
        <div className="home-wrap">
          <AshbalLogo />
        </div>
      </header>
      <main id="main-content" tabIndex={-1}>
        <section className="home-hero home-wrap">
          <div className="home-intro">
            <p className="home-kicker">{c.eyebrow}</p>
            <h1>{c.title}</h1>
            <p className="home-lede">{c.intro}</p>
            {error && (
              <p role="alert" className="home-error">
                {error}
              </p>
            )}
            <nav className="home-actions" aria-label={c.nav}>
              <a className="home-primary" href="#how-it-works">
                {c.explore}
              </a>
              <a href="#enrollment">{c.enrollment}</a>
            </nav>
            <section className="home-student-access" aria-labelledby="home-student-access-title">
              <div>
                <h2 id="home-student-access-title">{c.studentAccess}</h2>
                <p>{c.studentAccessBody}</p>
              </div>
              <button type="button" className="home-sign-in" onClick={onOpenApp}>
                {signedIn ? c.goToApp : c.signIn}
              </button>
            </section>
          </div>
          <section id="how-it-works" className="home-curriculum">
            <h2>{c.curriculum}</h2>
            <p>{c.curriculumIntro}</p>
            <ol>
              <li>
                <h3>{c.lesson1}</h3>
                <p>{c.lesson1Body}</p>
              </li>
              <li>
                <h3>{c.lesson2}</h3>
                <p>{c.lesson2Body}</p>
              </li>
              <li>
                <h3>{c.lesson3}</h3>
                <p>{c.lesson3Body}</p>
              </li>
            </ol>
          </section>
        </section>
        <div className="home-journey-wrap">
          <DawnAttendanceJourney language={language} adminUserId={adminUserId} />
        </div>
        <DawnMilestonePosters language={language} adminUserId={adminUserId} />
        <section id="features" className="home-features home-wrap">
          <h2>{c.outcomes}</h2>
          <p>{c.outcomesIntro}</p>
          <div className="home-outcomes">
            <article>
              <h3>{c.outcome1}</h3>
              <p>{c.outcome1Body}</p>
            </article>
            <article>
              <h3>{c.outcome2}</h3>
              <p>{c.outcome2Body}</p>
            </article>
            <article>
              <h3>{c.outcome3}</h3>
              <p>{c.outcome3Body}</p>
            </article>
          </div>
        </section>
        <section id="enrollment" className="home-enrollment home-wrap">
          <p className="home-notice">{c.notice}</p>
          <div className="home-details">
            <article>
              <h2>{c.audience}</h2>
              <p>{c.audienceBody}</p>
            </article>
            <article>
              <h2>{c.teacher}</h2>
              <p>{c.teacherBody}</p>
            </article>
            <article>
              <h2>{c.schedule}</h2>
              <p>{c.scheduleBody}</p>
            </article>
            <article>
              <h2>{c.register}</h2>
              <p>{c.registerBody}</p>
            </article>
          </div>
        </section>
        <section className="home-faq home-wrap">
          <h2>{c.faq}</h2>
          <div>
            <details>
              <summary>{c.q1}</summary>
              <p>{c.a1}</p>
            </details>
            <details>
              <summary>{c.q2}</summary>
              <p>{c.a2}</p>
            </details>
            <details>
              <summary>{c.q3}</summary>
              <p>{c.a3}</p>
            </details>
            <h3>{c.contact}</h3>
            <p>{c.contactBody}</p>
          </div>
        </section>
      </main>
      <footer className="home-footer">
        <div className="home-wrap">
          <AshbalLogo />
          <p>{c.footer}</p>
          <LanguageSwitch />
        </div>
      </footer>
    </div>
  )
}
