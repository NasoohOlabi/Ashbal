import { WorkspaceSectionLinks } from './WorkspaceSections'
import { queryHref, setQuery } from './queryState'
import { useLanguage } from './useLanguage'

export function SettingsNavigation({
  current,
}: {
  current: 'accounts' | 'teachers' | 'students' | 'groups' | 'courses' | 'history' | 'telegram'
}) {
  const { language, t } = useLanguage()
  const ar = language === 'ar'
  const sections = [
    { id: 'accounts', label: ar ? 'الحسابات' : 'Accounts' },
    { id: 'teachers', label: ar ? 'المعلمون' : 'Teachers' },
    { id: 'students', label: t('Students') },
    { id: 'groups', label: ar ? 'المجموعات' : 'Groups' },
    { id: 'courses', label: ar ? 'الدورات' : 'Courses' },
    { id: 'history', label: t('History & corrections') },
    { id: 'telegram', label: ar ? 'تيليغرام' : 'Telegram' },
  ]
  const links = sections.map(({ id, label }) => {
    const values: Record<string, string> =
      id === 'history' && current === 'history'
        ? {}
        : {
            view: id === 'history' || id === 'telegram' || id === 'courses' ? id : 'settings',
            settingsSection: id === 'teachers' || id === 'students' || id === 'groups' ? id : '',
            rosterGroup: '',
            rosterGroupView: '',
            rosterTeacher: '',
            rosterTeacherView: '',
            student: '',
            account: '',
            ...(id === 'courses'
              ? {
                  course: '',
                  courseView: '',
                  q: '',
                  group: '',
                  studentMode: '',
                  missing: '',
                  unmarked: '',
                  before: '',
                }
              : {}),
            ...(id === 'history' ? { tab: '', q: '', group: '' } : {}),
          }
    const href = queryHref(values)
    return {
      id,
      label,
      href,
      navigate: () => {
        if (href !== window.location.pathname + window.location.search) setQuery(values, true)
      },
    }
  })
  return (
    <WorkspaceSectionLinks
      sections={links}
      current={current}
      label={ar ? 'أقسام الإعدادات' : 'Settings sections'}
      ar={ar}
      menu
    />
  )
}
