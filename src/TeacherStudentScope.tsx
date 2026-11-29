import { useLanguage } from './useLanguage'

export function TeacherStudentScope({
  value,
  onChange,
  includeInactive = false,
}: {
  value: string
  onChange: (scope: string) => void
  includeInactive?: boolean
}) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  return (
    <select
      className="min-h-11 max-w-full"
      aria-label={ar ? 'نطاق الطلاب' : 'Student scope'}
      value={includeInactive || value !== 'inactive' ? value : ''}
      onChange={(event) => onChange(event.target.value)}
    >
      <option value="">{ar ? 'طلابي' : 'My students'}</option>
      <option value="all">{ar ? 'جميع الطلاب النشطين' : 'All active students'}</option>
      {includeInactive && (
        <option value="inactive">{ar ? 'الطلاب غير النشطين' : 'Inactive students'}</option>
      )}
    </select>
  )
}
