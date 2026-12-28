import { z } from 'zod'
import { useHomework } from './homework/api'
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

export function StudentOverview({
  userId,
  course,
  offline,
  disabled,
}: {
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
  return (
    <section
      className="panel student-overview"
      aria-label={ar ? 'الحفظ والنقاط' : 'Memorization and points'}
    >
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
      )}
    </section>
  )
}
