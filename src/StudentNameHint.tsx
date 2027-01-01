import { useEffect, useState } from 'react'
import { studentNameSuggestionsPath, studentNameSuggestionsResponse } from '../shared/neon'
import { normalizeNameKey } from '../shared/studentNameKey'
import { request } from './neon'
import type { StudentNameInput } from './studentNameErrors'
import { useLanguage } from './useLanguage'

export function StudentNameHint({
  userId,
  firstName,
  lastName,
  studentId,
  fatherName,
}: StudentNameInput & { userId: string }) {
  const { language } = useLanguage()
  const [match, setMatch] = useState<{ key: string; name: string }>()
  const first = firstName.trim()
  const last = lastName.trim()
  const key = JSON.stringify([userId, first, last, studentId, fatherName])
  useEffect(() => {
    if (!first || !last || normalizeNameKey(first + last).length < 6 || !navigator.onLine) return
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const result = await request(
          studentNameSuggestionsPath,
          userId,
          { firstName: first, lastName: last, studentId, fatherName },
          false,
          undefined,
          controller.signal,
        )
        const { suggestions } = studentNameSuggestionsResponse.parse(result)
        if (!controller.signal.aborted)
          setMatch(suggestions.length === 1 ? { key, name: suggestions[0].name } : undefined)
      } catch {
        // Suggestions are optional. Saving still runs the authoritative checks.
      }
    }, 400)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [userId, first, last, studentId, fatherName, key])
  if (match?.key !== key) return null
  return (
    <small
      role="status"
      className="student-name-hint block mt-1 text-xs font-normal text-[var(--site-muted)] wrap-anywhere"
    >
      {language === 'ar' ? 'هل تقصد ' : 'Did you mean '}
      <bdi>{match.name}</bdi>
      {language === 'ar' ? '؟' : '?'}
    </small>
  )
}
