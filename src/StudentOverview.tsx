import { BookOpen, BookOpenCheck, ChevronRight, Star, type LucideIcon } from 'lucide-react'
import { z } from 'zod'
import { useHomework, type Mine } from './homework/api'
import { openChildView } from './queryState'
import { useLanguage } from './useLanguage'

const overviewSchema = z.object({
  summary: z.object({
    pages: z.number(),
    assessments: z.number(),
    manual: z.number(),
    homework: z.number().optional(),
    suggestedPage: z.number().int().min(1).max(604).nullable().optional(),
  }),
})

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
  userId,
  course,
  offline,
  disabled,
  due,
  openHomework,
}: {
  due?: Mine['assignments']
  openHomework: (course: string, assignment?: string) => void
  userId: string
  course: string
  offline: boolean
  disabled: boolean
}) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const params = new URLSearchParams({ kind: 'pages', scope: 'self' })
  if (course) params.set('course', course)
  const overview = useHomework(`/api/points/records?${params}`, userId, overviewSchema, !offline)
  const summary = overview.data?.summary
  const homework = due && (
    <div className="student-homework">
      {(due.length ? due : [null]).map((item) => (
        <button
          type="button"
          key={item?.id ?? 'all'}
          onClick={() => openHomework(item?.courseId ?? '', item?.id)}
        >
          <Emblem icon={BookOpenCheck} />
          <span>
            <strong>
              {item
                ? ar
                  ? 'ابدأ واجب اليوم'
                  : 'Start today’s homework'
                : ar
                  ? 'واجباتي'
                  : 'My homework'}
            </strong>
            {item && (
              <span className="block">
                <bdi>{item.courseName}</bdi>
                {due.length > 1 && (
                  <>
                    {' '}
                    · <bdi>{item.label[language]}</bdi>
                  </>
                )}
              </span>
            )}
          </span>
          <ChevronRight className="ms-auto shrink-0 rtl:rotate-180" size={20} aria-hidden="true" />
        </button>
      ))}
    </div>
  )
  return (
    <section
      className="panel student-overview"
      aria-label={ar ? 'الحفظ والنقاط' : 'Memorization and points'}
    >
      {!summary && homework && <div className="student-overview-grid">{homework}</div>}
      {offline ? (
        <p role="status">
          {ar
            ? 'اتصل لعرض اقتراح الحفظ والنقاط.'
            : 'Connect to see your memorization suggestion and points.'}
        </p>
      ) : overview.error ? (
        <p role="status">
          {ar ? 'تعذر تحميل الحفظ والنقاط.' : 'Could not load memorization and points.'}{' '}
          <button type="button" className="secondary" onClick={overview.retry}>
            {ar ? 'إعادة المحاولة' : 'Retry'}
          </button>
        </p>
      ) : !summary ? (
        <p role="status">{ar ? 'جارٍ التحميل…' : 'Loading…'}</p>
      ) : (
        <div className="student-overview-grid">
          <div className="student-suggestion">
            <Emblem icon={BookOpen} />
            <div>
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
            </div>
          </div>
          {homework}
          <div className="student-score">
            <Emblem icon={Star} />
            <div>
              <strong>{ar ? 'نقاطي' : 'My points'}</strong>
              <p>
                {disabled ? (
                  ar ? (
                    'النقاط غير مفعّلة لهذه الدورة'
                  ) : (
                    'Points are off for this course'
                  )
                ) : (
                  <bdi>
                    {new Intl.NumberFormat(language).format(
                      summary.pages * 10 +
                        summary.assessments * 300 +
                        summary.manual +
                        (summary.homework ?? 0),
                    )}
                  </bdi>
                )}
              </p>
              {!disabled && (
                <button
                  type="button"
                  className="secondary min-h-11"
                  onClick={() =>
                    openChildView({ view: 'points', course: course || 'all', pointsView: 'pages' })
                  }
                >
                  {ar ? 'تفاصيل النقاط' : 'Points details'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
