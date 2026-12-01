import { useEffect, useState } from 'react'
import { z } from 'zod'
import { AttendanceTrend } from './AttendanceTrend'
import { AshbalLogo } from './brand/components'
import { DawnCallouts } from './DawnCallouts'
import { LanguageSwitch } from './i18n'
import { useLanguage } from './useLanguage'
import './home.css'

const copy = {
  en: {
    nav: 'Course information',
    studentAccess: 'For our students',
    studentAccessBody: 'View your attendance in the Ashbal app.',
    signIn: 'Sign in',
    goToApp: 'Go to app',
    attendanceCourse: 'Men of Dawn',
    attendanceTitle: 'Attendance by date',
    attendanceLoading: 'Loading attendance…',
    attendanceEmpty: 'No attendance recorded yet.',
    attendanceUnavailable: 'Attendance is unavailable right now.',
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
    studentAccessBody: 'تابع حضورك في تطبيق أشبال.',
    signIn: 'تسجيل الدخول',
    goToApp: 'الذهاب إلى التطبيق',
    attendanceCourse: 'رجال الفجر',
    attendanceTitle: 'الحضور حسب التاريخ',
    attendanceLoading: 'جارٍ تحميل الحضور…',
    attendanceEmpty: 'لم يُسجّل حضور بعد.',
    attendanceUnavailable: 'بيانات الحضور غير متاحة الآن.',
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

const publicAttendanceSchema = z
  .strictObject({
    attendance: z.array(z.strictObject({ date: z.iso.date(), present: z.int().positive() })),
  })
  .refine(({ attendance }) =>
    attendance.every(({ date }, index) => index === 0 || attendance[index - 1].date < date),
  )

type AttendanceState =
  | { kind: 'loading' }
  | { kind: 'unavailable' }
  | { kind: 'ready'; days: z.infer<typeof publicAttendanceSchema>['attendance'] }

function HomeAttendance({ language }: { language: keyof typeof copy }) {
  const [state, setState] = useState<AttendanceState>({ kind: 'loading' })
  const c = copy[language]
  useEffect(() => {
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)])
    async function load() {
      try {
        const response = await fetch('/api/public/dawn-attendance-trend', {
          credentials: 'omit',
          signal,
        })
        if (!response.ok) throw new Error('Attendance unavailable')
        const body: unknown = await response.json()
        const { attendance } = publicAttendanceSchema.parse(body)
        signal.throwIfAborted()
        setState({ kind: 'ready', days: attendance })
      } catch {
        if (!controller.signal.aborted) setState({ kind: 'unavailable' })
      }
    }
    void load()
    return () => controller.abort()
  }, [])
  const status =
    state.kind === 'loading'
      ? c.attendanceLoading
      : state.kind === 'unavailable'
        ? c.attendanceUnavailable
        : c.attendanceEmpty
  return (
    <div className="home-attendance">
      <p className="home-attendance-course">{c.attendanceCourse}</p>
      {state.kind === 'ready' && state.days.length > 0 ? (
        <AttendanceTrend days={state.days} headingLevel={2} />
      ) : (
        <>
          <h2>{c.attendanceTitle}</h2>
          <p className="home-attendance-status" role="status">
            {status}
          </p>
        </>
      )}
    </div>
  )
}

export function HomePage({ onOpenApp, error }: { onOpenApp: () => void; error?: string }) {
  const { language } = useLanguage()
  const [signedIn, setSignedIn] = useState(false)
  useEffect(() => {
    let active = true
    let request = 0
    const refreshSession = () => {
      const currentRequest = ++request
      setSignedIn(false)
      void import('./neon')
        .then(({ authClient }) => authClient.getSession({ query: { disableRefresh: true } }))
        .then(({ data }) => {
          if (active && request === currentRequest) {
            setSignedIn(Boolean(data?.user))
          }
        })
        .catch(() => {})
    }
    refreshSession()
    window.addEventListener('focus', refreshSession)
    return () => {
      active = false
      window.removeEventListener('focus', refreshSession)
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
          <HomeAttendance language={language} />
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
        <DawnCallouts language={language} />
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
