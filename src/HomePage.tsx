import { useEffect, useRef, useState } from 'react'
import { RotateCcw } from 'lucide-react'
import { z } from 'zod'
import { brandAsset } from './brand/assets'
import { AshbalLogo } from './brand/components'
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
    raceCourse: 'Men of Dawn',
    raceTitle: 'Top 10 by attendance',
    raceReplay: 'Replay race',
    raceCount: 'present days',
    raceDays: 'Days',
    raceTie:
      'Equal totals are ordered by the earliest recorded Present mark on the latest session.',
    raceLoading: 'Loading attendance…',
    raceEmpty: 'No attendance recorded yet.',
    raceUnavailable: 'Attendance is unavailable right now.',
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
    raceCourse: 'رجال الفجر',
    raceTitle: 'أفضل ١٠ حسب الحضور',
    raceReplay: 'إعادة السباق',
    raceCount: 'أيام الحضور',
    raceDays: 'الأيام',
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

const attendanceEntrySchema = z
  .object({
    rank: z.number().int().positive().max(10),
    presentDays: z.number().int().positive().safe(),
  })
  .strict()

const attendanceSchema = (staff: boolean) =>
  z
    .object({
      attendance: z
        .array(
          staff
            ? attendanceEntrySchema.extend({ displayName: z.string().optional() })
            : attendanceEntrySchema,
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

const publicAttendanceSchema = attendanceSchema(false)
const staffAttendanceSchema = attendanceSchema(true)

type RaceState =
  | { kind: 'loading' | 'unavailable' }
  | { kind: 'ready'; attendance: z.infer<typeof staffAttendanceSchema>['attendance'] }

type RaceViewer = { id: string }

function AttendanceRace({
  language,
  viewer,
}: {
  language: 'en' | 'ar'
  viewer: RaceViewer | null
}) {
  const [state, setState] = useState<RaceState>({ kind: 'loading' })
  const [staffState, setStaffState] = useState<{
    viewer: RaceViewer
    attendance: z.infer<typeof staffAttendanceSchema>['attendance']
  } | null>(null)
  const [replay, setReplay] = useState(0)
  const [motionAllowed, setMotionAllowed] = useState(false)
  const playedRef = useRef(false)
  const replayedRef = useRef(0)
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
        const parsed = publicAttendanceSchema.parse(await response.json())
        setState({ kind: 'ready', attendance: parsed.attendance })
      } catch {
        if (!controller.signal.aborted) setState({ kind: 'unavailable' })
      }
    }
    void load()
    return () => controller.abort()
  }, [])
  useEffect(() => {
    if (!viewer) return
    const controller = new AbortController()
    void fetch('/api/dawn-attendance', {
      headers: { 'x-user-id': viewer.id },
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error('Attendance unavailable')
        return staffAttendanceSchema.parse(await response.json())
      })
      .then(({ attendance }) => {
        if (!controller.signal.aborted) setStaffState({ viewer, attendance })
      })
      .catch(() => {})
    return () => controller.abort()
  }, [viewer])
  const visibleState: RaceState =
    staffState?.viewer === viewer ? { kind: 'ready', attendance: staffState.attendance } : state
  const raceDistances =
    visibleState.kind === 'ready'
      ? visibleState.attendance.map(({ presentDays }) => presentDays).join(',')
      : ''
  useEffect(() => {
    if (!raceDistances) return
    const race = raceRef.current
    if (!race) return
    const distances = raceDistances.split(',').map(Number)
    const horses = horsesRef.current.slice()
    const media = window.matchMedia('(prefers-reduced-motion: reduce)')
    setMotionAllowed(!media.matches)
    let timer = 0
    let animations: Animation[] = []
    const position = (run: boolean) => {
      animations.forEach((animation) => animation.cancel())
      const direction = getComputedStyle(race).direction === 'rtl' ? -1 : 1
      animations = distances
        .map((distance, index) => {
          const horse = horses[index]
          if (!horse) return null
          const end = (direction * 100 * distance) / distances[0]
          horse.classList.toggle('home-race-moving', run)
          const animation = horse.animate(
            [{ transform: `translateX(${run ? 0 : end}%)` }, { transform: `translateX(${end}%)` }],
            {
              duration: run ? 3000 : 0,
              delay: run ? index * 50 : 0,
              fill: 'forwards',
              easing: 'ease-out',
            },
          )
          animation.onfinish = () => horse.classList.remove('home-race-moving')
          return animation
        })
        .filter((animation): animation is Animation => animation !== null)
      race.classList.toggle('home-race-running', run)
      window.clearTimeout(timer)
      if (run) timer = window.setTimeout(() => race.classList.remove('home-race-running'), 3500)
    }
    position(false)
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some(({ intersectionRatio }) => intersectionRatio >= 0.25)) return
        observer.disconnect()
        playedRef.current = true
        if (!media.matches) position(true)
      },
      { threshold: 0.25 },
    )
    if (replay !== replayedRef.current && !media.matches) {
      replayedRef.current = replay
      playedRef.current = true
      position(true)
    } else if (!playedRef.current) {
      race.querySelectorAll('.home-race-track').forEach((track) => observer.observe(track))
    }
    const onMotionChange = () => {
      setMotionAllowed(!media.matches)
      if (media.matches) position(false)
    }
    media.addEventListener('change', onMotionChange)
    return () => {
      observer.disconnect()
      media.removeEventListener('change', onMotionChange)
      window.clearTimeout(timer)
      animations.forEach((animation) => animation.cancel())
      horses.forEach((horse) => horse?.classList.remove('home-race-moving'))
      race.classList.remove('home-race-running')
    }
  }, [raceDistances, replay, language])
  return (
    <section ref={raceRef} className="home-race" aria-labelledby="race-title">
      <div className="home-race-heading">
        <div>
          <p>{c.raceCourse}</p>
          <h2 id="race-title">{c.raceTitle}</h2>
        </div>
        {motionAllowed && visibleState.kind === 'ready' && visibleState.attendance.length > 0 && (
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
      {visibleState.kind === 'loading' && (
        <p className="home-race-status" role="status">
          {c.raceLoading}
        </p>
      )}
      {visibleState.kind === 'unavailable' && (
        <p className="home-race-status" role="status">
          {c.raceUnavailable}
        </p>
      )}
      {visibleState.kind === 'ready' &&
        (visibleState.attendance.length === 0 ? (
          <p className="home-race-status" role="status">
            {c.raceEmpty}
          </p>
        ) : (
          <>
            <div className="home-race-columns" aria-hidden="true">
              <span>#</span>
              <span>{c.raceDays}</span>
            </div>
            <ol className="home-race-lanes" role="list">
              {visibleState.attendance.map((entry, index) => (
                <li key={index}>
                  <span className="home-race-rank">{entry.rank}</span>
                  {'displayName' in entry &&
                    typeof entry.displayName === 'string' &&
                    entry.displayName && <bdi className="home-race-name">{entry.displayName}</bdi>}
                  <span className="home-race-track">
                    <progress
                      value={entry.presentDays}
                      max={visibleState.attendance[0].presentDays}
                      aria-label={`${entry.rank}: ${entry.presentDays} ${c.raceCount}`}
                    />
                    <span
                      className="home-race-horse-position"
                      ref={(element) => {
                        horsesRef.current[index] = element
                      }}
                      aria-hidden="true"
                    >
                      <span className="home-race-art">
                        <img
                          className="home-race-horse-sprite"
                          src={brandAsset('dawn-race-horse-gallop.svg')}
                          alt=""
                        />
                      </span>
                      <img
                        className="home-race-horse"
                        src={brandAsset('dawn-race-horse.svg')}
                        alt=""
                      />
                    </span>
                  </span>
                  <span className="home-race-total">{entry.presentDays}</span>
                </li>
              ))}
            </ol>
          </>
        ))}
      {visibleState.kind === 'ready' && visibleState.attendance.length > 0 && (
        <p className="home-race-caption">
          {c.raceCount}. {c.raceTie}
        </p>
      )}
    </section>
  )
}

export function HomePage({ onOpenApp, error }: { onOpenApp: () => void; error?: string }) {
  const { language } = useLanguage()
  const [viewer, setViewer] = useState<RaceViewer | null>(null)
  useEffect(() => {
    let active = true
    let request = 0
    const refreshSession = () => {
      const currentRequest = ++request
      setViewer(null)
      void import('./neon')
        .then(({ authClient }) => authClient.getSession({ query: { disableRefresh: true } }))
        .then(({ data }) => {
          if (active && request === currentRequest) {
            setViewer(data?.user ? { id: data.user.id } : null)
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
                {viewer ? c.goToApp : c.signIn}
              </button>
            </section>
          </div>
          <AttendanceRace language={language} viewer={viewer} />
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
