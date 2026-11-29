import { useEffect, useRef, useState } from 'react'
import { RotateCcw } from 'lucide-react'
import { z } from 'zod'
import { AshbalLogo } from './brand/components'
import { LanguageSwitch } from './i18n'
import { useLanguage } from './useLanguage'
import './home.css'

const copy = {
  en: {
    nav: 'Main navigation',
    outline: 'Course outline',
    details: 'Course details',
    signIn: 'Sign in',
    goToApp: 'Go to app',
    raceCourse: 'Men of Dawn',
    raceTitle: 'Top 10 by attendance',
    raceReplay: 'Replay race',
    raceCount: 'present days',
    raceTie:
      'Equal totals are ordered by the earliest recorded Present mark on the latest session.',
    raceLoading: 'Loading attendance…',
    raceEmpty: 'No attendance recorded yet.',
    raceUnavailable: 'Attendance is unavailable right now.',
    eyebrow: 'A journey with the Quran',
    title: 'Recite with care. Grow with every verse.',
    intro:
      'A course in Quran recitation, built around attentive practice and a steady relationship with the words we read.',
    explore: 'Explore the course',
    enrollment: 'Enrollment information',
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
    nav: 'التنقل الرئيسي',
    outline: 'محاور الدورة',
    details: 'تفاصيل الدورة',
    signIn: 'تسجيل الدخول',
    goToApp: 'الذهاب إلى التطبيق',
    raceCourse: 'رجال الفجر',
    raceTitle: 'أفضل ١٠ حسب الحضور',
    raceReplay: 'إعادة السباق',
    raceCount: 'أيام الحضور',
    raceTie: 'عند تساوي المجموع، يُرتّب الحضور حسب أسبق تسجيل للحضور في آخر جلسة.',
    raceLoading: 'جارٍ تحميل الحضور…',
    raceEmpty: 'لم يُسجّل حضور بعد.',
    raceUnavailable: 'بيانات الحضور غير متاحة الآن.',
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
    curriculumIntro: 'سيُؤكّد المنهج النهائي  قبل فتح التسجيل.',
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
    a2: 'سيُؤكّد المتطلبات السابقة مع تفاصيلها.',
    q3: 'كيف أتواصل معكم؟',
    a3: 'ستُنشر بيانات التواصل بعد تأكيدها.',
    contact: 'التواصل',
    contactBody: 'بيانات التواصل بانتظار التأكيد.',
    footer: 'مساحة لرحلة متأنية مع القرآن الكريم.',
  },
}

const attendanceSchema = z
  .object({
    attendance: z
      .array(
        z
          .object({
            rank: z.number().int().positive().max(10),
            presentDays: z.number().int().positive().safe(),
          })
          .strict(),
      )
      .max(10),
  })
  .strict()
  .refine(({ attendance }) =>
    attendance.every(
      (entry, index) =>
        index === 0 ||
        (entry.presentDays <= attendance[index - 1].presentDays &&
          entry.rank >= attendance[index - 1].rank),
    ),
  )

type RaceState =
  | { kind: 'loading' | 'unavailable' }
  | { kind: 'ready'; attendance: z.infer<typeof attendanceSchema>['attendance'] }

function AttendanceRace({ language }: { language: 'en' | 'ar' }) {
  const [state, setState] = useState<RaceState>({ kind: 'loading' })
  const [replay, setReplay] = useState(0)
  const [motionAllowed, setMotionAllowed] = useState(false)
  const playedRef = useRef(false)
  const raceRef = useRef<HTMLElement>(null)
  const horsesRef = useRef<(HTMLSpanElement | null)[]>([])
  const c = copy[language]
  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      try {
        const response = await fetch('/api/public/dawn-attendance', {
          credentials: 'omit',
          signal: controller.signal,
        })
        if (!response.ok) throw new Error('Attendance unavailable')
        const parsed = attendanceSchema.parse(await response.json())
        setState({ kind: 'ready', attendance: parsed.attendance })
      } catch {
        if (!controller.signal.aborted) setState({ kind: 'unavailable' })
      }
    }
    void load()
    return () => controller.abort()
  }, [])
  useEffect(() => {
    if (state.kind !== 'ready' || state.attendance.length === 0) return
    const race = raceRef.current
    if (!race) return
    const media = window.matchMedia('(prefers-reduced-motion: reduce)')
    setMotionAllowed(!media.matches)
    let timer = 0
    let animations: Animation[] = []
    const position = (run: boolean) => {
      animations.forEach((animation) => animation.cancel())
      const direction = getComputedStyle(race).direction === 'rtl' ? -1 : 1
      animations = state.attendance
        .map((entry, index) => {
          const horse = horsesRef.current[index]
          if (!horse || !horse.parentElement) return null
          const width = Math.max(0, horse.parentElement.clientWidth - horse.offsetWidth)
          const end = (direction * width * entry.presentDays) / state.attendance[0].presentDays
          return horse.animate(
            [
              { transform: `translateX(${run ? 0 : end}px)` },
              { transform: `translateX(${end}px)` },
            ],
            {
              duration: run ? 2000 : 0,
              delay: run ? index * 50 : 0,
              fill: 'forwards',
              easing: 'ease-out',
            },
          )
        })
        .filter((animation): animation is Animation => animation !== null)
      race.classList.toggle('home-race-running', run)
      window.clearTimeout(timer)
      if (run) timer = window.setTimeout(() => race.classList.remove('home-race-running'), 2500)
    }
    position(false)
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.intersectionRatio < 0.35) return
        observer.disconnect()
        playedRef.current = true
        if (!media.matches) position(true)
      },
      { threshold: 0.35 },
    )
    if (!playedRef.current) observer.observe(race)
    const onResize = () => position(false)
    const onMotionChange = () => {
      setMotionAllowed(!media.matches)
      if (media.matches) position(false)
    }
    window.addEventListener('resize', onResize)
    media.addEventListener('change', onMotionChange)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', onResize)
      media.removeEventListener('change', onMotionChange)
      window.clearTimeout(timer)
      animations.forEach((animation) => animation.cancel())
      race.classList.remove('home-race-running')
    }
  }, [state, replay, language])
  return (
    <section ref={raceRef} className="home-race" aria-labelledby="race-title">
      <div className="home-race-heading">
        <p>{c.raceCourse}</p>
        <h2 id="race-title">{c.raceTitle}</h2>
        {motionAllowed && state.kind === 'ready' && state.attendance.length > 0 && (
          <button
            className="home-race-replay"
            type="button"
            title={c.raceReplay}
            aria-label={c.raceReplay}
            onClick={() => {
              playedRef.current = false
              setReplay((value) => value + 1)
            }}
          >
            <RotateCcw aria-hidden="true" size={20} />
          </button>
        )}
      </div>
      {state.kind === 'loading' && (
        <p className="home-race-status" role="status">
          {c.raceLoading}
        </p>
      )}
      {state.kind === 'unavailable' && (
        <p className="home-race-status" role="status">
          {c.raceUnavailable}
        </p>
      )}
      {state.kind === 'ready' &&
        (state.attendance.length === 0 ? (
          <p className="home-race-status" role="status">
            {c.raceEmpty}
          </p>
        ) : (
          <ol className="home-race-lanes">
            {state.attendance.map((entry, index) => (
              <li key={index}>
                <span className="home-race-rank">{entry.rank}</span>
                <span className="home-race-track">
                  <span
                    className="home-race-horse-position"
                    ref={(element) => {
                      horsesRef.current[index] = element
                    }}
                    aria-hidden="true"
                  >
                    <span className="home-race-horse">
                      <span className="home-race-horse-head" />
                      <span className="home-race-horse-leg" />
                    </span>
                  </span>
                  <progress
                    value={entry.presentDays}
                    max={state.attendance[0].presentDays}
                    aria-label={`${entry.rank}: ${entry.presentDays} ${c.raceCount}`}
                  />
                </span>
                <span className="home-race-total">{entry.presentDays}</span>
              </li>
            ))}
          </ol>
        ))}
      {state.kind === 'ready' && state.attendance.length > 0 && (
        <p className="home-race-caption">
          {c.raceCount}. {c.raceTie}
        </p>
      )}
    </section>
  )
}

export function HomePage({ onOpenApp, error }: { onOpenApp: () => void; error?: string }) {
  const { language } = useLanguage()
  const [signedIn, setSignedIn] = useState(false)
  useEffect(() => {
    let active = true
    void import('./neon')
      .then(({ authClient }) => authClient.getSession({ query: { disableRefresh: true } }))
      .then(({ data }) => {
        if (active) setSignedIn(Boolean(data?.user))
      })
      .catch(() => {})
    return () => {
      active = false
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
        <div className="home-header-inner">
          <AshbalLogo />
          <nav aria-label={c.nav}>
            <a href="#how-it-works">{c.outline}</a>
            <a href="#enrollment">{c.details}</a>
          </nav>
          <div className="home-header-actions">
            <button className="home-sign-in" onClick={onOpenApp}>
              {signedIn ? c.goToApp : c.signIn}
            </button>
          </div>
        </div>
      </header>
      <main id="main-content" tabIndex={-1}>
        <section className="home-hero home-wrap">
          <div>
            <p className="home-kicker">{c.eyebrow}</p>
            <h1>{c.title}</h1>
            <p className="home-lede">{c.intro}</p>
            {error && (
              <p role="alert" className="home-error">
                {error}
              </p>
            )}
            <div className="home-actions">
              <a className="home-primary" href="#how-it-works">
                {c.explore}
              </a>
              <a href="#enrollment">{c.enrollment}</a>
            </div>
          </div>
          <AttendanceRace language={language} />
        </section>
        <div className="home-wrap">
          <p className="home-notice">{c.notice}</p>
        </div>
        <section id="features" className="home-section home-wrap">
          <div className="home-section-heading">
            <h2>{c.outcomes}</h2>
            <p>{c.outcomesIntro}</p>
          </div>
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
        <section id="how-it-works" className="home-curriculum">
          <div className="home-wrap home-split">
            <div>
              <h2>{c.curriculum}</h2>
              <p>{c.curriculumIntro}</p>
            </div>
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
          </div>
        </section>
        <section id="enrollment" className="home-section home-wrap">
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
