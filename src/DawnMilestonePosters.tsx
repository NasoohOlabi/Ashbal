import { Download } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { accountFetch } from './accountRequest'
import { drawMilestone, type Milestone } from './milestonePosterCanvas'
import type { Language } from './useLanguage'
import './dawn-milestone-posters.css'

const responseSchema = z.strictObject({
  dates: z.array(z.iso.date()),
  students: z.array(
    z.strictObject({
      name: z.string(),
      days: z.union([z.literal(8), z.literal(9), z.literal(10)]),
    }),
  ),
})
type Data = z.infer<typeof responseSchema>

function Poster({
  days,
  names,
  dates,
  language,
}: {
  days: Milestone
  names: string[]
  dates: string[]
  language: Language
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const [failed, setFailed] = useState(false)
  const [painted, setPainted] = useState(false)
  const ar = language === 'ar'
  const title = ar ? `${days} أيام حضور` : `${days} attendance days`
  useEffect(() => {
    let active = true
    void document.fonts.ready
      .then(() => {
        if (active && ref.current) {
          drawMilestone(ref.current, names, days, dates, language)
          setPainted(true)
        }
      })
      .catch(() => {
        if (active) setFailed(true)
      })
    return () => {
      active = false
    }
  }, [names, days, dates, language])
  const download = () => {
    try {
      const canvas = ref.current
      if (!canvas) throw new Error('Canvas unavailable')
      const link = document.createElement('a')
      link.href = canvas.toDataURL('image/png')
      if (link.href === 'data:,') throw new Error('PNG unavailable')
      link.download = `dawn-milestone-${days}.png`
      link.click()
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }
  return (
    <article className="dawn-poster">
      <div className="dawn-poster-heading">
        <h3>{title}</h3>
        <button
          type="button"
          title={ar ? `تنزيل ${title}` : `Download ${title}`}
          aria-label={ar ? `تنزيل ${title}` : `Download ${title}`}
          disabled={!painted}
          onClick={download}
        >
          <Download aria-hidden="true" />
        </button>
      </div>
      <canvas ref={ref} role="img" aria-label={`${title}: ${names.join('، ')}`} />
      {failed && <p role="alert">{ar ? 'تعذّر تنزيل الصورة' : 'Could not download the image'}</p>}
    </article>
  )
}

export function DawnMilestonePosters({ userId, language }: { userId: string; language: Language }) {
  const [data, setData] = useState<Data>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    void accountFetch(
      '/api/admin/dawn-attendance-journey?milestones=1',
      userId,
      undefined,
      undefined,
      undefined,
      controller.signal,
    )
      .then(async (response) => {
        if (!response.ok) throw new Error('Milestones unavailable')
        const result = responseSchema.parse(await response.json())
        if (!controller.signal.aborted) setData(result)
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true)
      })
    return () => controller.abort()
  }, [userId])
  const ar = language === 'ar'
  return (
    <section
      className="dawn-posters"
      aria-label={ar ? 'لوحات إنجاز رجال الفجر' : 'Dawn milestone posters'}
      data-dawn-milestone-posters
    >
      <h2>{ar ? 'لوحات إنجاز رجال الفجر' : 'Dawn milestone posters'}</h2>
      <p>
        {ar
          ? 'أول عشرة أيام حضور مسجّلة للدورة'
          : 'The course’s first ten recorded attendance dates'}
      </p>
      {failed ? (
        <p role="alert">{ar ? 'تعذّر تحميل اللوحات' : 'Could not load posters'}</p>
      ) : !data ? (
        <p>{ar ? 'جارٍ التحميل…' : 'Loading…'}</p>
      ) : (
        <div className="dawn-poster-grid">
          {([10, 9, 8] as const).map((days) => (
            <Poster
              key={`${days}-${language}`}
              days={days}
              names={data.students
                .filter((student) => student.days === days)
                .map((student) => student.name)}
              dates={data.dates}
              language={language}
            />
          ))}
        </div>
      )}
    </section>
  )
}
