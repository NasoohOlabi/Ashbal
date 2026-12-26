import { useMemo } from 'react'
import { createStudentSearch } from './rankedStudentSearch'
import { attendanceStudentName } from './studentSearch'
import { useStudentSearchLearning } from './useStudentSearchLearning'
import { createAttendanceSearch } from './workspaceStudentSearch'
import type { Attendance } from '../shared/ledger'

export function useAttendanceSearch<
  T extends Parameters<typeof attendanceStudentName>[0] & { studentId: string },
>(
  students: T[],
  unenrolled: T[] | undefined,
  regulars: T[],
  records: { value: Attendance }[],
  date: string,
  language: string,
  searchScope: string,
  query: string,
  searchReady: boolean,
) {
  const searching = Boolean(query.trim())
  const rank = useMemo(
    () => createAttendanceSearch(students, language, records, date),
    [students, language, records, date],
  )
  const rankUnenrolled = useMemo(() => {
    if (!unenrolled) return undefined
    const collator = new Intl.Collator(language)
    const ordered = unenrolled.toSorted((a, b) =>
      collator.compare(attendanceStudentName(a), attendanceStudentName(b)),
    )
    return createStudentSearch(ordered, { displayName: attendanceStudentName })
  }, [unenrolled, language])
  const learning = useStudentSearchLearning(searchScope, searchReady ? query : '')
  const { preference } = learning
  const matches = useMemo(
    () => (searching ? rank(query, preference) : regulars),
    [searching, rank, query, preference, regulars],
  )
  const unenrolledMatches =
    searchReady && searching ? (rankUnenrolled?.(query, { preference }) ?? []) : []
  return { matches, unenrolledMatches, learning }
}
