import { ChevronDown } from 'lucide-react'
import { useId, type ReactNode } from 'react'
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
  const label = scope === 'all' ? all : scope === 'inactive' ? inactive : mine
  const shortLabel = scope === 'all' ? (ar ? 'الكل' : 'All') : scope === '' && !ar ? 'Mine' : label
  return (
    <div className="student-scope" data-all={scope === 'all'}>
      <span className="student-scope-label" aria-hidden="true">
        <span className="student-scope-full-label">{label}</span>
        {scope === 'all' && (
          <span className="student-scope-compact-label">{ar ? 'جميع الطلاب' : 'All students'}</span>
        )}
        <span className="student-scope-short-label">{shortLabel}</span>
      </span>
      {studentCount !== undefined && (
        <span className="student-scope-count" aria-hidden="true">
          {studentCount}
        </span>
      )}
      <ChevronDown size={16} aria-hidden="true" />
      {studentCount !== undefined && (
        <span className="sr-only" id={countId}>
          {t('Students')} {studentCount}
        </span>
      )}
      <select
        aria-label={ar ? 'نطاق الطلاب' : 'Student scope'}
        aria-describedby={studentCount === undefined ? undefined : countId}
        value={scope}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">{mine}</option>
        <option value="all">{all}</option>
        {includeInactive && <option value="inactive">{inactive}</option>}
      </select>
    </div>
  )
}

export function StudentScopeRow({ scope, children }: { scope: ReactNode; children: ReactNode }) {
  const { language } = useLanguage()
  return (
    <div className="student-scope-row">
      {language === 'en' && scope}
      {children}
      {language === 'ar' && scope}
    </div>
  )
}
