import { AlertDialog } from '@base-ui/react/alert-dialog'
import { useEffect, useRef, useState, type RefObject } from 'react'
import type { z } from 'zod'
import { studentNameSuggestionsPath, studentNameSuggestionsResponse } from '../shared/neon'
import { request } from './neon'
import { queryHref, studentRecordView } from './queryState'
import type { StudentNameInput } from './studentNameErrors'
import { useLanguage } from './useLanguage'

type Suggestion = z.infer<typeof studentNameSuggestionsResponse>['suggestions'][number]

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
        studentNameSuggestionsPath,
        userId,
        name,
        false,
        undefined,
        signal,
      )
      suggestions = studentNameSuggestionsResponse.parse(value).suggestions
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
                <li key={studentId}>
                  <a
                    href={queryHref(studentRecordView(studentId))}
                    target="_blank"
                    rel="noopener"
                    className="flex flex-wrap items-center min-h-11 gap-x-3 focus-visible:outline-2"
                    aria-label={name}
                  >
                    <bdi className="font-semibold underline">{name}</bdi>
                    <bdi className="text-sm">{group || (ar ? 'غير معين' : 'Unassigned')}</bdi>
                  </a>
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
