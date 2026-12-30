import { ChevronDown } from 'lucide-react'
import { useId } from 'react'
import { useLanguage } from './useLanguage'

export function TeacherStudentScope({
  value,
  onChange,
  includeInactive = false,
  studentCount,
}: {
  value: string
  onChange: (scope: string) => void
  includeInactive?: boolean
  studentCount?: number
}) {
  const { language, t } = useLanguage()
  const countId = useId()
  const ar = language === 'ar'
  const mine = ar ? 'طلابي' : 'My students'
  const all = ar ? 'جميع الطلاب النشطين' : 'All active students'
  const inactive = ar ? 'الطلاب غير النشطين' : 'Inactive students'
  const scope = includeInactive || value !== 'inactive' ? value : ''
  const select = (
    <select
      className="min-h-11 max-w-full"
      aria-label={ar ? 'نطاق الطلاب' : 'Student scope'}
      aria-describedby={studentCount === undefined ? undefined : countId}
      value={scope}
      onChange={(event) => onChange(event.target.value)}
    >
      <option value="">{mine}</option>
      <option value="all">{all}</option>
      {includeInactive && <option value="inactive">{inactive}</option>}
    </select>
  )

  if (studentCount === undefined) return select

  return (
    <div className="student-scope-with-count">
      <span className="student-scope-label" aria-hidden="true">
        {scope === 'all' ? all : scope === 'inactive' ? inactive : mine}
      </span>
      <span className="student-scope-count" aria-hidden="true">
        {studentCount}
      </span>
      <ChevronDown size={16} aria-hidden="true" />
      <span className="sr-only" id={countId}>
        {t('Students')} {studentCount}
      </span>
      {select}
    </div>
  )
}
