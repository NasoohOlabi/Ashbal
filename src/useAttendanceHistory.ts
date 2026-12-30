import type { z } from 'zod'
import type { neonStudentAttendanceSchema } from '../shared/neon'
import { useLanguage } from './useLanguage'
import { useDataTable, useVisibleRows } from './useDataTable'
export function useAttendanceHistory(
  attendance: z.infer<typeof neonStudentAttendanceSchema>['attendance'],
) {
  const { language, t } = useLanguage()
  const ar = language === 'ar'
  const attendanceTable = useDataTable('portal-attendance', attendance, [
    {
      id: 'course',
      label: ar ? 'الدورة' : 'Course',
      value: (item) => item.course ?? (ar ? 'سجل سابق' : 'Previous record'),
    },
    { id: 'date', filterMode: 'literal', label: t('Date'), value: (item) => item.date },
    {
      id: 'status',
      choices: [t('present'), t('absent'), t('excused')],
      label: ar ? 'الحالة' : 'Status',
      value: (item) => t(item.status),
    },
  ])
  const visibleRows = useVisibleRows(attendanceTable.rows)

  return { attendance, attendanceTable, visibleRows }
}
