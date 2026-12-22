import './SettingsHub.css'
import { Button } from '@base-ui/react/button'
import { Input } from '@base-ui/react/input'
import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  Clock3,
  GraduationCap,
  MessageCircle,
  Pencil,
  Plus,
  QrCode,
  Search,
  Send,
  Trophy,
  UserPlus,
  Users,
  UsersRound,
  X,
  type LucideIcon,
} from 'lucide-react'
import { useRef } from 'react'
import { matchesText } from '../shared/studentSearch'
import { AssistantSettings } from './AssistantSettings'
import { assistantSettingsLabels } from './assistantSettingsLabels'
import {
  openChildView,
  queryHref,
  setQuery,
  settingsDestination,
  useQueryState,
} from './queryState'
import { useLanguage } from './useLanguage'
import { WorkspacePageHeader } from './WorkspacePageHeader'

type SettingsItem = {
  destination: Parameters<typeof settingsDestination>[0]
  Icon: LucideIcon
  label: string
  description?: string
  courseId?: string
}

function SettingsLink({ item }: { item: SettingsItem }) {
  const { destination, Icon, label, description, courseId } = item
  const values = settingsDestination(destination, courseId)
  const descriptionId = description && `settings-hub-${destination}-description`
  return (
    <a
      className="settings-hub-link"
      href={queryHref(values)}
      aria-label={label}
      aria-describedby={descriptionId}
      onClick={(event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
          return
        event.preventDefault()
        openChildView(values)
      }}
    >
      <span className="settings-hub-link-icon">
        <Icon size={18} aria-hidden="true" />
      </span>
      <span className="settings-hub-link-copy">
        <strong>{label}</strong>
        {description && <span id={descriptionId}>{description}</span>}
      </span>
      <ChevronRight
        className="settings-hub-link-arrow icon-directional"
        size={17}
        aria-hidden="true"
      />
    </a>
  )
}

export function SettingsHub({
  userId,
  offline,
  courses,
  selectedCourseId,
  onSelectCourse,
  canWrite,
  coursesLoaded,
}: {
  userId: string
  offline: boolean
  courses: readonly { id: string; name: string; open: boolean; pointsEnabled?: boolean }[]
  selectedCourseId: string
  onSelectCourse: (id: string) => void
  canWrite: boolean
  coursesLoaded: boolean
}) {
  const { language, t } = useLanguage()
  const ar = language === 'ar'
  const { settingsSearch } = useQueryState()
  const search = useRef<HTMLInputElement>(null)
  const course = courses.find(({ id }) => id === selectedCourseId)

  const courseItems: SettingsItem[] = [
    { destination: 'groups', Icon: UsersRound, label: ar ? 'إدارة المجموعات' : 'Manage groups' },
    { destination: 'manage-students', Icon: Users, label: ar ? 'إدارة الطلاب' : 'Manage students' },
  ]
  if (canWrite)
    courseItems.push({
      destination: 'edit-course',
      Icon: Pencil,
      label: ar ? 'تعديل الدورة' : 'Edit course',
    })
  if (course?.pointsEnabled !== false)
    courseItems.push({
      destination: 'course-points',
      Icon: Trophy,
      label: ar ? 'النقاط' : 'Points',
    })

  const quickItems: SettingsItem[] = canWrite
    ? [
        { destination: 'add-student', Icon: UserPlus, label: t('Add student') },
        { destination: 'add-teacher', Icon: UserPlus, label: ar ? 'إضافة معلم' : 'Add teacher' },
        { destination: 'create-course', Icon: Plus, label: ar ? 'إنشاء دورة' : 'Create course' },
      ]
    : []

  const directory: { label: string; items: SettingsItem[] }[] = [
    {
      label: ar ? 'الأشخاص' : 'People',
      items: [
        {
          destination: 'students',
          Icon: Users,
          label: t('Students'),
          description: ar ? 'سجل الطلاب وحساباتهم' : 'Student register and account access',
        },
        {
          destination: 'teachers',
          Icon: GraduationCap,
          label: ar ? 'المعلمون' : 'Teachers',
          description: ar ? 'ملفات المعلمين وحساباتهم' : 'Teacher profiles and account access',
        },
      ],
    },
    {
      label: ar ? 'الدورات والحضور' : 'Courses & attendance',
      items: [
        {
          destination: 'courses',
          Icon: BookOpen,
          label: ar ? 'الدورات' : 'Courses',
          description: ar ? 'كل الدورات وإعداداتها' : 'All courses and their settings',
        },
        {
          destination: 'history',
          Icon: Clock3,
          label: t('History & corrections'),
          description: ar ? 'مراجعة الحضور والملاحظات وتصحيحها' : 'Review and correct past records',
        },
      ],
    },
    {
      label: ar ? 'الأدوات' : 'Tools',
      items: [
        {
          destination: 'qr-cards',
          Icon: QrCode,
          label: ar ? 'إدارة رموز QR' : 'Manage QR Codes',
          description: ar ? 'إصدار بطاقات الطلاب وتصديرها' : 'Issue and export student cards',
        },
        {
          destination: 'telegram',
          Icon: Send,
          label: ar ? 'تيليغرام' : 'Telegram',
          description: ar ? 'المحادثات وحالة تسليم الرسائل' : 'Conversations and message delivery',
        },
      ],
    },
  ]

  const searching = settingsSearch.trim().length > 0
  const showWhatsApp =
    canWrite &&
    !offline &&
    (!searching || matchesText('WhatsApp واتساب ربط الهاتف Link phone', settingsSearch))
  const assistantLabels = assistantSettingsLabels[language]
  const showAssistant =
    !searching ||
    [assistantLabels.title, assistantLabels.description, 'OpenAI'].some((label) =>
      matchesText(label, settingsSearch),
    )
  const assistant = (
    <AssistantSettings key={userId} userId={userId} language={language} offline={offline} />
  )
  const visibleCourseItems = searching
    ? courseItems.filter(({ label }) => matchesText(label, settingsSearch))
    : courseItems
  const results = searching
    ? [...directory.flatMap(({ items }) => items), ...quickItems].filter(
        ({ label, description }) =>
          matchesText(label, settingsSearch) ||
          (description && matchesText(description, settingsSearch)),
      )
    : []
  const searchLabel = ar ? 'البحث في الإعدادات' : 'Search settings'
  const clearLabel = ar ? 'مسح البحث' : 'Clear search'
  const selectCourseLabel = ar ? 'اختيار الدورة' : 'Select course'
  const coursePanel = (
    <section className="panel settings-hub-course" aria-labelledby="settings-hub-course-title">
      <div className="settings-hub-course-heading">
        <BookOpen size={22} aria-hidden="true" />
        <h2 id="settings-hub-course-title">{ar ? 'إدارة الدورة' : 'Course management'}</h2>
      </div>
      {courses.length > 0 ? (
        <label className="settings-hub-course-select">
          <span className="sr-only">{selectCourseLabel}</span>
          <select value={course?.id ?? ''} onChange={(event) => onSelectCourse(event.target.value)}>
            <option value="" disabled>
              {selectCourseLabel}
            </option>
            {courses.map(({ id, name, open }) => (
              <option key={id} value={id}>
                {name}
                {open ? '' : ar ? ' (مغلقة)' : ' (closed)'}
              </option>
            ))}
          </select>
          <ChevronDown size={18} aria-hidden="true" />
        </label>
      ) : (
        <p className="settings-hub-course-status" role="status">
          {coursesLoaded
            ? ar
              ? 'لا توجد دورات محفوظة'
              : 'No saved courses'
            : ar
              ? 'جارٍ تحميل الدورات…'
              : 'Loading courses…'}
        </p>
      )}
      {course && visibleCourseItems.length > 0 && (
        <div className="settings-hub-course-actions">
          {visibleCourseItems.map((item) => (
            <SettingsLink key={item.destination} item={{ ...item, courseId: course.id }} />
          ))}
        </div>
      )}
    </section>
  )

  return (
    <div className="settings-hub">
      <WorkspacePageHeader
        title={ar ? 'الإعدادات' : 'Settings'}
        actions={
          <div className="settings-hub-search">
            <Search size={19} aria-hidden="true" />
            <Input
              ref={search}
              type="search"
              aria-label={searchLabel}
              placeholder={searchLabel}
              value={settingsSearch}
              onChange={(event) => setQuery({ settingsSearch: event.target.value })}
            />
            {settingsSearch && (
              <Button
                className="icon-button"
                aria-label={clearLabel}
                title={clearLabel}
                onClick={() => {
                  setQuery({ settingsSearch: '' })
                  search.current?.focus()
                }}
              >
                <X size={17} aria-hidden="true" />
              </Button>
            )}
          </div>
        }
      />
      {showWhatsApp && (
        <div className="settings-wa">
          <SettingsLink
            item={{
              destination: 'whatsapp',
              Icon: MessageCircle,
              courseId: course?.id,
              label: ar ? 'واتساب' : 'WhatsApp',
              description: ar
                ? 'ربط الهاتف ومراجعة أعضاء المجموعات'
                : 'Link your phone and review group membership',
            }}
          />
        </div>
      )}
      {searching ? (
        <section className="settings-hub-results" aria-labelledby="settings-hub-results-title">
          <h2 id="settings-hub-results-title">{ar ? 'نتائج البحث' : 'Search results'}</h2>
          {visibleCourseItems.length > 0 && coursePanel}
          {results.length > 0 && (
            <div className="panel settings-hub-results-grid">
              {results.map((item) => (
                <SettingsLink key={item.destination} item={item} />
              ))}
            </div>
          )}
          {showAssistant && assistant}
          {visibleCourseItems.length === 0 &&
            results.length === 0 &&
            !showAssistant &&
            !showWhatsApp && (
              <p className="panel muted" role="status">
                {ar ? 'لا توجد نتائج مطابقة' : 'No matching settings'}
              </p>
            )}
        </section>
      ) : (
        <>
          <div className="settings-hub-primary">
            {coursePanel}
            {quickItems.length > 0 && (
              <nav className="panel settings-hub-quick" aria-labelledby="settings-hub-quick-title">
                <h2 id="settings-hub-quick-title">{ar ? 'وصول سريع' : 'Quick access'}</h2>
                {quickItems.map((item) => (
                  <SettingsLink key={item.destination} item={item} />
                ))}
              </nav>
            )}
          </div>
          <nav className="settings-hub-directory" aria-labelledby="settings-hub-directory-title">
            <h2 id="settings-hub-directory-title">
              {ar ? 'دليل الإعدادات' : 'Settings directory'}
            </h2>
            <div className="settings-hub-directory-grid">
              {directory.map(({ label, items }) => (
                <div className="panel settings-hub-category" key={label}>
                  <h3>{label}</h3>
                  {items.map((item) => (
                    <SettingsLink key={item.destination} item={item} />
                  ))}
                </div>
              ))}
            </div>
          </nav>
          {assistant}
        </>
      )}
    </div>
  )
}
