import { Button } from '@base-ui/react/button'
import { useEffect, useState, type ReactNode } from 'react'
import { z } from 'zod'
import { accountFetch } from './accountRequest'
import { surahChoices } from './pointPages'
import { useLanguage } from './useLanguage'

const memorizationSchema = z.object({
  pages: z.array(z.object({ page: z.number().int().min(1).max(604), memorizedOn: z.iso.date() })),
})

type History = z.infer<typeof memorizationSchema> & { userId: string; studentId: string }

export function PageSuggestion({
  userId,
  studentId,
  surahMode,
  onPage,
  onSurah,
  fallback,
}: {
  userId: string
  studentId: string
  surahMode: boolean
  onPage: (page: number) => void
  onSurah: (number: number) => void
  fallback: ReactNode
}) {
  const { language } = useLanguage()
  const [history, setHistory] = useState<History>()

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    async function readHistory() {
      try {
        const response = await accountFetch(
          `/api/memorization?studentId=${encodeURIComponent(studentId)}`,
          userId,
          undefined,
          undefined,
          undefined,
          signal,
        )
        if (!response.ok) return
        const result = memorizationSchema.safeParse(await response.json())
        if (!signal.aborted && result.success) setHistory({ userId, studentId, ...result.data })
      } catch {
        // The form's usual guidance stays visible when history is unavailable.
      }
    }
    void readHistory()
    return () => controller.abort()
  }, [userId, studentId])

  if (history?.userId !== userId || history.studentId !== studentId) return fallback
  const { pages } = history
  const latest = pages.reduce<(typeof pages)[number] | undefined>((last, item) => {
    if (!last || item.memorizedOn > last.memorizedOn) return item
    return item.memorizedOn === last.memorizedOn && item.page > last.page ? item : last
  }, undefined)
  if (!latest) return fallback

  const arabic = language === 'ar'
  let destination: ReactNode
  let choose: () => void
  if (surahMode) {
    const index = surahChoices.findIndex(
      ({ firstPage }, index) =>
        firstPage === latest.page + 1 && surahChoices[index - 1]?.lastPage === latest.page,
    )
    const surah = surahChoices[index]
    if (
      !surah ||
      surahChoices[index + 1]?.firstPage === surah.firstPage ||
      pages.some(({ page }) => page >= surah.firstPage && page <= surah.lastPage)
    ) {
      return fallback
    }
    destination = (
      <>
        {arabic ? 'السورة التالية' : 'Next surah'} <bdi>{surah.name}</bdi>
      </>
    )
    choose = () => onSurah(index + 1)
  } else {
    const recorded = new Set(pages.map(({ page }) => page))
    let next = latest.page + 1
    while (recorded.has(next)) next++
    if (next > 604) return fallback
    destination = arabic ? `الصفحة التالية ${next}` : `Next page ${next}`
    choose = () => onPage(next)
  }

  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span>
        {arabic ? `آخر صفحة ${latest.page}` : `Last page ${latest.page}`} ·{' '}
        <time
          dateTime={latest.memorizedOn}
          dir="ltr"
          title={arabic ? 'تاريخ الحفظ' : 'Memorization date'}
        >
          {latest.memorizedOn}
        </time>
      </span>
      <Button
        type="button"
        className="secondary min-h-11 min-w-11 px-3 py-1"
        title={arabic ? 'استخدم الاقتراح' : 'Use suggestion'}
        onClick={choose}
      >
        {destination}
      </Button>
    </span>
  )
}
