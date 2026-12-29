import { BookOpen, BookOpenCheck, ChevronRight, Star, type LucideIcon } from 'lucide-react'
import type { Mine } from './homework/api'
import type { useStudentOverview } from './useStudentOverview'
import { openChildView } from './queryState'
import { useLanguage } from './useLanguage'

function Emblem({ icon: Icon }: { icon: LucideIcon }) {
  return (
    <span className="student-emblem" aria-hidden="true">
      <Icon size={30} strokeWidth={1.8} />
      <svg viewBox="0 0 64 64" fill="currentColor">
        <path d="M51 0q1 8 8 9-7 1-8 9-1-8-8-9 7-1 8-9M9 42q1 6 6 7-5 1-6 7-1-6-6-7 5-1 6-7" />
        <circle cx="10" cy="14" r="2" />
        <circle cx="54" cy="48" r="2" />
      </svg>
    </span>
  )
}

export function StudentOverview({
  overview,
  course,
  offline,
  disabled,
  due,
  noHomework,
  openHomework,
}: {
  noHomework: boolean
  due: Mine['assignments']
  openHomework: (course: string, assignment?: string) => void
  overview: ReturnType<typeof useStudentOverview>
  course: string
  offline: boolean
  disabled: boolean
}) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const summary = disabled ? undefined : overview.data?.summary
  const homework = noHomework ? (
    <div className="student-homework-empty">
      <Emblem icon={BookOpenCheck} />
      <div>
        <strong>{ar ? 'واجباتي' : 'My homework'}</strong>
        <p>{ar ? 'لا توجد واجبات حالياً' : 'No homework assigned'}</p>
      </div>
    </div>
  ) : (
    due.length > 0 && (
      <div className="student-homework">
        {due.map((item) => (
          <button type="button" key={item.id} onClick={() => openHomework(item.courseId, item.id)}>
            <Emblem icon={BookOpenCheck} />
            <span>
              <strong>{ar ? 'ابدأ واجب اليوم' : 'Start today’s homework'}</strong>
              <span className="block">
                <bdi>{item.courseName}</bdi>
                {due.length > 1 && (
                  <>
                    {' '}
                    · <bdi>{item.label[language]}</bdi>
                  </>
                )}
              </span>
            </span>
            <ChevronRight
              className="ms-auto shrink-0 rtl:rotate-180"
              size={20}
              aria-hidden="true"
            />
          </button>
        ))}
      </div>
    )
  )
  const showSummary = disabled || !!summary
  return (
    <section
      className="panel student-overview"
      aria-label={ar ? 'الحفظ والنقاط' : 'Memorization and points'}
    >
      {!showSummary && homework && <div className="student-overview-grid">{homework}</div>}
      {!disabled && offline ? (
        <p role="status">
          {ar
            ? 'اتصل لعرض اقتراح الحفظ والنقاط.'
            : 'Connect to see your memorization suggestion and points.'}
        </p>
      ) : !disabled && overview.error ? (
        <p role="status">
          {ar ? 'تعذر تحميل الحفظ والنقاط.' : 'Could not load memorization and points.'}{' '}
          <button type="button" className="secondary" onClick={overview.retry}>
            {ar ? 'إعادة المحاولة' : 'Retry'}
          </button>
        </p>
      ) : !showSummary ? (
        <p role="status">{ar ? 'جارٍ التحميل…' : 'Loading…'}</p>
      ) : (
        <div className="student-overview-grid">
          <div className="student-suggestion">
            <Emblem icon={BookOpen} />
            <div>
              {!summary ? (
                <>
                  <strong>{ar ? 'الحفظ' : 'Memorization'}</strong>
                  <p>{ar ? 'الحفظ غير مفعّل لهذه الدورة' : 'Memorization is off for this course'}</p>
                </>
              ) : (
                <>
                  <strong>{ar ? 'صفحة مقترحة للحفظ' : 'Suggested page to memorize'}</strong>
                  <p>
                    {summary.suggestedPage == null ? (
                      ar ? (
                        'لا يوجد اقتراح متاح بعد.'
                      ) : (
                        'No suggestion available yet.'
                      )
                    ) : (
                      <bdi>{new Intl.NumberFormat(language).format(summary.suggestedPage)}</bdi>
                    )}
                  </p>
                  <small>
                    {ar
                      ? 'اقتراح بناءً على آخر حفظ مسجّل، وليس واجباً من المعلّم.'
                      : 'Based on your latest recorded memorization; your teacher may assign something different.'}
                  </small>
                </>
              )}
            </div>
          </div>
          {homework}
          {!summary ? (
            <div className="student-score">
              <Emblem icon={Star} />
              <div>
                <strong>{ar ? 'نقاطي' : 'My points'}</strong>
                <p>{ar ? 'النقاط غير مفعّلة لهذه الدورة' : 'Points are off for this course'}</p>
              </div>
            </div>
          ) : (
            <button
              type="button"
              className="student-score"
              onClick={() =>
                openChildView({ view: 'points', course: course || 'all', pointsView: 'pages' })
              }
            >
              <Emblem icon={Star} />
              <span>
                <strong className="block">{ar ? 'نقاطي' : 'My points'}</strong>
                <bdi>
                  {new Intl.NumberFormat(language).format(
                    summary.pages * 10 +
                      summary.assessments * 300 +
                      summary.manual +
                      (summary.homework ?? 0),
                  )}
                </bdi>
              </span>
            </button>
          )}
        </div>
      )}
    </section>
  )
}
