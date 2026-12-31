import { Dialog } from './ui/Dialog'
import { bilingual, localizedDynamic } from './ui/localized'
import { Button } from '@base-ui/react/button'
import { useEffect, useState, type ReactNode } from 'react'
import { z } from 'zod'
import { accountFetch } from './accountRequest'
import { surahChoices } from './pointPages'
import { useLanguage } from './useLanguage'

const memorizationSchema = z.object({
  suggestedPage: z.int().min(1).max(604).nullish(),
  directionPrompt: z.object({ anchor: z.uuid(), juz: z.int().min(2).max(29) }).nullish(),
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
  promptOnly,
  onDismiss,
}: {
  userId: string
  studentId: string
  surahMode: boolean
  onPage: (page: number) => void
  onSurah: (number: number) => void
  fallback: ReactNode
  promptOnly?: string
  onDismiss?: () => void
}) {
  const { language } = useLanguage()
  const [history, setHistory] = useState<History>()

  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const [revision, refresh] = useState(0)
  async function saveDirection(anchor: string, direction: string) {
    setSaving(true)
    setFailed(false)
    try {
      const response = await accountFetch('/api/memorization/direction', userId, {
        id: crypto.randomUUID(),
        studentId,
        anchor,
        direction,
      })
      if (!response.ok && response.status !== 409) throw new Error()
      setHistory(undefined)
      refresh((value) => value + 1)
    } catch {
      setFailed(true)
    } finally {
      setSaving(false)
    }
  }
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
  }, [userId, studentId, revision])

  if (history?.userId !== userId || history.studentId !== studentId) return fallback
  const { pages } = history
  const latest = pages.reduce<(typeof pages)[number] | undefined>((last, item) => {
    if (!last || item.memorizedOn > last.memorizedOn) return item
    return item.memorizedOn === last.memorizedOn && item.page > last.page ? item : last
  }, undefined)

  const arabic = language === 'ar'
  const prompt = history.directionPrompt
  const direction = prompt && (
    <span className="flex flex-wrap items-center gap-2" role="group">
      {arabic ? 'بعد الجزء' : 'After Juz'} {prompt.juz}
      {arabic ? '؟' : '?'}
      <span className="inline-flex gap-2">
        {(['descending', 'ascending'] as const).map((order) => (
          <Button
            type="button"
            className="secondary min-h-11 px-3"
            key={order}
            disabled={saving}
            onClick={() => void saveDirection(prompt.anchor, order)}
          >
            {arabic ? 'الجزء' : 'Juz'} {prompt.juz + (order === 'ascending' ? 1 : -1)}
          </Button>
        ))}
      </span>
      {failed && (
        <span role="alert">
          {arabic ? 'تعذّر الحفظ. حاول مجددًا.' : 'Could not save. Try again.'}
        </span>
      )}
    </span>
  )
  if (promptOnly && direction)
    return (
      <>
        <Dialog
          open
          title={localizedDynamic(promptOnly)}
          closeLabel={bilingual(language, { en: 'Close', ar: '\u0625\u063a\u0644\u0627\u0642' })}
          onOpenChange={(open) => {
            if (!open) onDismiss?.()
          }}
        >
          {direction}
        </Dialog>
        {fallback}
      </>
    )
  if (promptOnly || direction) return direction ?? fallback
  let destination: ReactNode
  let choose: () => void
  if (surahMode) {
    if (!latest) return fallback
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
    const next = history.suggestedPage
    if (next == null) return fallback
    destination = arabic ? `الصفحة التالية ${next}` : `Next page ${next}`
    choose = () => onPage(next)
  }

  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
      {latest && (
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
      )}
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
