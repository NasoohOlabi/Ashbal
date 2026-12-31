import { Award, BookOpen, ChevronDown } from 'lucide-react'
import { useState } from 'react'
import { achievements } from './studentAchievementsSchema'
import { useHomework } from './homework/api'
import { divisions } from './memorizationModel'
import { adjacentPageGroups } from './pageRanges'
import { useLanguage } from './useLanguage'
import './studentAchievements.css'

export function StudentAchievements({ userId, offline }: { userId: string; offline: boolean }) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const { data, error, retry } = useHomework(
    '/api/student/achievements',
    userId,
    achievements,
    !offline,
  )
  const [open, setOpen] = useState<'pages' | 'assessments'>()
  const title = ar ? 'إنجازاتي' : 'My achievements'
  const numbers = new Intl.NumberFormat(ar ? 'ar-u-nu-arab' : 'en')
  const dates = new Intl.DateTimeFormat(language, { dateStyle: 'long', timeZone: 'UTC' })
  const categories = [
    { key: 'pages', Icon: BookOpen, label: ar ? 'صفحات حفظتها' : 'Pages memorized' },
    { key: 'assessments', Icon: Award, label: ar ? 'سبر أوقاف' : 'Awqaf assessments' },
  ] as const
  return (
    <section className="achievements" aria-label={title}>
      <div className="achievements-cover">
        <h2>{title}</h2>
        {offline ? (
          <p role="status">
            {ar ? 'اتصل بالإنترنت لعرض إنجازاتك' : 'Connect to see your achievements'}
          </p>
        ) : error ? (
          <button type="button" onClick={retry}>
            {ar ? 'تعذّر تحميل الإنجازات. حاول مجدداً' : 'Couldn’t load achievements. Retry'}
          </button>
        ) : !data ? (
          <p role="status">{ar ? 'جارٍ تحميل الإنجازات…' : 'Loading achievements…'}</p>
        ) : (
          <div className="achievement-totals">
            {categories.map(({ key, Icon, label }) => {
              const count = data[key].length
              const content = (
                <>
                  <Icon size={30} aria-hidden="true" />
                  <strong>{numbers.format(count)}</strong>
                  <span>
                    {label}
                    {count > 0 && <ChevronDown aria-hidden="true" size={16} />}
                  </span>
                </>
              )
              return count ? (
                <button
                  key={key}
                  type="button"
                  aria-expanded={open === key}
                  onClick={() => setOpen(open === key ? undefined : key)}
                >
                  {content}
                </button>
              ) : (
                <div key={key}>{content}</div>
              )
            })}
          </div>
        )}
      </div>
      {data && open && data[open].length > 0 && (
        <ul
          className="panel achievement-history"
          aria-label={categories.find((c) => c.key === open)?.label}
        >
          {open === 'pages'
            ? divisions.map(({ number, first, last }) => {
                const pages = data.pages.filter((page) => page >= first && page <= last)
                return (
                  pages.length > 0 && (
                    <li key={number}>
                      <strong>
                        {ar ? 'الجزء' : 'Juz'} {numbers.format(number)}
                      </strong>
                      <span>
                        {adjacentPageGroups(
                          pages,
                          (p) => p,
                          () => true,
                        )
                          .map((group) => {
                            const start = numbers.format(group[0])
                            if (group.length === 1) return start
                            const end = numbers.format(group[group.length - 1])
                            return ar ? `من ${start} إلى ${end}` : `${start}–${end}`
                          })
                          .join(ar ? '، ' : ', ')}
                      </span>
                    </li>
                  )
                )
              })
            : data.assessments.map(({ sabr, mark, date }, i) => (
                <li key={i}>
                  <strong>
                    <bdi>{sabr}</bdi>
                  </strong>
                  <span>
                    <time dateTime={date}>{dates.format(new Date(date))}</time>
                    {mark && (
                      <>
                        {' '}
                        · {ar ? 'العلامة' : 'Mark'} <bdi>{mark}</bdi>
                      </>
                    )}
                  </span>
                </li>
              ))}
        </ul>
      )}
    </section>
  )
}
