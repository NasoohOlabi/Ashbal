import { useState } from 'react'
import { z } from 'zod'
import { setQuery, useQueryState } from '../queryState'
import { useLanguage } from '../useLanguage'
import { homeworkPath, standingsSchema, useHomework } from './api'

const metrics = [
  { value: 'all', en: 'All course points', ar: 'كل نقاط الدورة', unit: 'points' },
  { value: 'pages', en: 'Pages', ar: 'الصفحات', unit: 'pages' },
  { value: 'assessments', en: 'Awqaf', ar: 'الأوقاف', unit: 'assessments' },
  { value: 'manual', en: 'Manual points', ar: 'النقاط اليدوية', unit: 'points' },
  { value: 'homework', en: 'Homework points', ar: 'نقاط الواجبات', unit: 'points' },
] as const
const groupsSchema = z.object({ groups: z.array(z.object({ id: z.uuid(), name: z.string() })) })

export function Standings({
  userId,
  course,
  student = false,
}: {
  userId: string
  course: string
  student?: boolean
}) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const query = useQueryState()
  const [all, setAll] = useState(false)
  const groups = useHomework(
    `/api/groups?courseId=${encodeURIComponent(course)}`,
    userId,
    groupsSchema,
    !student && !!course,
  )
  const group = query.homeworkGroup || groups.data?.groups[0]?.id || ''
  const metric = metrics.find((item) => item.value === query.homeworkMetric) ?? metrics[0]
  const range = query.homeworkRange
  const custom = range === 'custom'
  const valid =
    !custom ||
    (!!query.homeworkFrom && !!query.homeworkDate && query.homeworkFrom <= query.homeworkDate)
  const standings = useHomework(
    homeworkPath('standings', {
      course,
      group: student ? '' : group,
      metric: metric.value,
      range,
      from: custom ? query.homeworkFrom : '',
      through: custom ? query.homeworkDate : '',
    }),
    userId,
    standingsSchema,
    !!course && (student || !!group) && valid,
  )
  const rows = standings.data?.rows ?? []
  const leaders = rows.filter((row) => row.rank !== null).slice(0, 3)
  const remainder = rows.slice(leaders.length)
  const max = rows[0]?.score || 1
  const number = new Intl.NumberFormat(language)
  const unit =
    metric.unit === 'pages'
      ? ar
        ? 'صفحة'
        : 'pages'
      : metric.unit === 'assessments'
        ? ar
          ? 'سبر'
          : 'assessments'
        : ar
          ? 'نقطة'
          : 'points'
  return (
    <section className="homework-standings">
      <h2>{ar ? 'ترتيب المجموعة' : 'Group standings'}</h2>
      <div className="homework-controls">
        {!student && (
          <label className="homework-field">
            {ar ? 'المجموعة' : 'Group'}
            <select
              value={group}
              onChange={(event) => setQuery({ homeworkGroup: event.currentTarget.value })}
            >
              <option value="">{ar ? 'اختر مجموعة' : 'Choose group'}</option>
              {groups.data?.groups.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="homework-field">
          {ar ? 'المقياس' : 'Metric'}
          <select
            value={metric.value}
            onChange={(event) => setQuery({ homeworkMetric: event.currentTarget.value })}
          >
            {metrics.map((item) => (
              <option key={item.value} value={item.value}>
                {item[language]}
              </option>
            ))}
          </select>
        </label>
        <label className="homework-field">
          {ar ? 'الفترة' : 'Date range'}
          <select
            value={range}
            onChange={(event) => setQuery({ homeworkRange: event.currentTarget.value })}
          >
            <option value="all">{ar ? 'من بداية الدورة' : 'Course to date'}</option>
            <option value="week">{ar ? 'آخر ٧ أيام' : 'Last 7 days'}</option>
            <option value="month">{ar ? 'آخر ٣٠ يومًا' : 'Last 30 days'}</option>
            <option value="custom">{ar ? 'فترة مخصصة' : 'Custom dates'}</option>
          </select>
        </label>
        {custom && (
          <>
            <label className="homework-field">
              {ar ? 'من' : 'From'}
              <input
                type="date"
                value={query.homeworkFrom}
                onChange={(event) => setQuery({ homeworkFrom: event.currentTarget.value })}
              />
            </label>
            <label className="homework-field">
              {ar ? 'إلى' : 'Through'}
              <input
                type="date"
                value={query.homeworkDate}
                onChange={(event) => setQuery({ homeworkDate: event.currentTarget.value })}
              />
            </label>
          </>
        )}
      </div>
      {!!standings.error && (
        <p role="status">
          {ar ? 'الترتيب غير متاح لهذه المجموعة.' : 'Standings are unavailable for this group.'}{' '}
          <button className="secondary" onClick={standings.retry}>
            {ar ? 'إعادة المحاولة' : 'Retry'}
          </button>
        </p>
      )}
      {standings.data && !rows.some((row) => row.score > 0) && (
        <p>{ar ? 'لا نتائج لهذا المقياس بعد.' : 'No scores for this metric yet.'}</p>
      )}
      {leaders.length > 0 && (
        <ol className="homework-podium" aria-label={ar ? 'المراكز الأولى' : 'Top standings'}>
          {leaders.map((row, index) => (
            <li key={`${row.name}:${index}`} data-self={row.isSelf}>
              <span>
                <bdi>{number.format(row.score)}</bdi> <small>{unit}</small>
              </span>
              <div className="homework-podium-track" aria-hidden="true">
                <div
                  className="homework-podium-bar"
                  style={{ height: `${(100 * row.score) / max}%` }}
                />
              </div>
              <strong>
                <bdi>{row.rank === null ? '—' : number.format(row.rank)}</bdi> <bdi>{row.name}</bdi>
              </strong>
              {row.isSelf && <small>{ar ? 'أنت' : 'You'}</small>}
            </li>
          ))}
        </ol>
      )}
      {remainder.length > 0 && (
        <table className="homework-rank-table">
          <thead>
            <tr>
              <th scope="col">{ar ? 'الترتيب' : 'Rank'}</th>
              <th scope="col">{ar ? 'الاسم' : 'Name'}</th>
              <th scope="col">{metric[language]}</th>
            </tr>
          </thead>
          <tbody>
            {(all ? remainder : remainder.slice(0, 8)).map((row, index) => (
              <tr key={`${row.name}:${index}`} data-self={row.isSelf}>
                <td>
                  <bdi>{row.rank === null ? '—' : number.format(row.rank)}</bdi>
                </td>
                <td>
                  <bdi>{row.name}</bdi>
                  {row.isSelf && <small>{ar ? 'أنت' : 'You'}</small>}
                </td>
                <td>
                  <bdi>{number.format(row.score)}</bdi>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {remainder.length > 8 && (
        <button className="secondary" onClick={() => setAll(!all)}>
          {all ? (ar ? 'عرض أقل' : 'Show fewer') : ar ? 'عرض الجميع' : 'See all'}
        </button>
      )}
    </section>
  )
}
