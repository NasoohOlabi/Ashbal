import { AlertDialog } from '@base-ui/react/alert-dialog'
import { useEffect, useRef, useState, type RefObject } from 'react'
import { z } from 'zod'
import { request } from './neon'
import { queryHref, studentRecordView } from './queryState'
import type { StudentNameInput } from './studentNameErrors'
import { useLanguage } from './useLanguage'

const suggestionsResponse = z.object({
  suggestions: z.array(
    z.object({ studentId: z.uuid(), name: z.string(), group: z.string().nullable() }),
  ),
})

type Suggestion = z.infer<typeof suggestionsResponse>['suggestions'][number]

export function useStudentNameSuggestions(
  userId: string,
  editField: RefObject<HTMLInputElement | null>,
  timeoutMs = 3000,
) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const editChoice = useRef<HTMLButtonElement>(null)
  const lookup = useRef<AbortController | null>(null)
  const [checking, setChecking] = useState(false)
  const [prompt, setPrompt] = useState<{ suggestions: Suggestion[]; save: () => void }>()
  useEffect(() => () => lookup.current?.abort(), [])

  async function check(name: StudentNameInput | false, save: () => void) {
    if (lookup.current || prompt) return
    if (!name || !navigator.onLine) {
      save()
      return
    }
    const controller = new AbortController()
    lookup.current = controller
    setChecking(true)
    let suggestions: Suggestion[] = []
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)])
      const value = await request(
        '/api/student/name-suggestions',
        userId,
        name,
        false,
        undefined,
        signal,
      )
      suggestions = suggestionsResponse.parse(value).suggestions
    } catch {
      // The write still performs the authoritative exact-name check.
    } finally {
      lookup.current = null
    }
    if (controller.signal.aborted) return
    setChecking(false)
    if (suggestions.length) setPrompt({ suggestions, save })
    else save()
  }

  return {
    checking,
    check,
    dialog: (
      <AlertDialog.Root
        open={Boolean(prompt)}
        onOpenChange={(open) => !open && setPrompt(undefined)}
      >
        <AlertDialog.Portal>
          <AlertDialog.Backdrop className="fixed inset-0 z-50 bg-black/55" />
          <AlertDialog.Popup
            className="grade-dialog fixed inset-0 z-50 h-fit w-[min(90vw,24rem)]! rounded-xl break-words"
            initialFocus={editChoice}
            finalFocus={editField}
          >
            <AlertDialog.Title className="text-lg font-semibold">
              {ar ? 'هل يوجد خطأ إملائي في الاسم؟' : 'Is this name a typo?'}
            </AlertDialog.Title>
            <AlertDialog.Description className="mt-2">
              {ar ? 'توجد أسماء مشابهة في السجل.' : 'The roster has similar names.'}
            </AlertDialog.Description>
            <ul className="my-2 divide-y">
              {prompt?.suggestions.map(({ studentId, name, group }) => (
                <li key={studentId} className="flex flex-wrap items-baseline gap-x-3">
                  <a
                    href={queryHref(studentRecordView(studentId))}
                    target="_blank"
                    rel="noopener"
                    className="inline-flex min-h-11 items-center font-semibold underline"
                  >
                    <bdi>{name}</bdi>
                  </a>
                  <bdi className="text-sm">{group || (ar ? 'غير معين' : 'Unassigned')}</bdi>
                </li>
              ))}
            </ul>
            <div className="role-actions mt-4">
              <AlertDialog.Close ref={editChoice} className="secondary min-h-11">
                {ar ? 'نعم، يوجد خطأ إملائي' : 'Yes, it’s a typo'}
              </AlertDialog.Close>
              <button
                type="button"
                className="primary min-h-11"
                onClick={() => {
                  setPrompt(undefined)
                  prompt?.save()
                }}
              >
                {ar ? 'لا، هذا طالب آخر' : 'No, it’s a different person'}
              </button>
            </div>
          </AlertDialog.Popup>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    ),
  }
}
