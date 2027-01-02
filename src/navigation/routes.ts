import {
  sanitizedSearch as cleanSearch,
  type SearchPolicy,
} from '@nasooholabi/sanad-core/navigation'
import { z } from 'zod'
import { appViewQueryKeys } from '../appViewQueryKeys'
import { telegramConversationIdSchema } from '../../shared/telegram-conversations'

const routeHrefSchema = z.string().brand<'RouteHref'>()

/**
 * Branded relative route URL produced exclusively from a validated `AppRoute`.
 * Prevents arbitrary or unvalidated raw strings from being passed where a typed route href is required.
 */
export type RouteHref = z.infer<typeof routeHrefSchema>

function brandRouteHref(href: string): RouteHref {
  return routeHrefSchema.parse(href)
}

export const pageSchema = z.enum(['home', 'app'])
export const workspaceViewSchema = z.enum([
  'invitation-message',
  'settings',
  'administration',
  'add-student',
  'add-attendance-student',
  'edit-student',
  'notebook',
  'qr-scanner',
  'courses',
  'points',
  'homework',
  'student',
  'memorization',
  'record-pages',
  'profile',
  'history',
  'telegram',
  'messages',
  'changes',
])
export const tabSchema = z.enum(['dashboard', 'attendance', 'roster', 'summary'])
export const memoViewSchema = z.enum(['surahs', 'pages', 'map'])
export const settingsSectionValues = [
  'hub',
  'students',
  'teachers',
  'teacher-invites',
  'student-trash',
  'qr-cards',
] as const
export const settingsSectionSchema = z.enum(settingsSectionValues).catch('students')
export const rosterViewSchema = z.enum(['list', 'groups'])
export const rosterGroupViewSchema = z.enum([
  'list',
  'new',
  'group',
  'teacher',
  'transfer',
  'remove',
])
export const rosterTeacherViewSchema = z.enum(['list', 'new', 'edit', 'remove'])
export const studentStatusSchema = z.enum(['active', 'inactive', 'all'])
export const rosterStudentStatusSchema = z.enum([...studentStatusSchema.options, 'duplicates'])
export const studentScopeSchema = z.enum(['all', 'inactive'])
export const studentModeSchema = z.enum(['all', 'groups', 'books'])
export const attendanceRecordsSchema = z.enum(['all', 'with', 'without'])
export const courseViewValues = [
  'create',
  'edit',
  'students',
  'groups',
  'group-assignments',
  'whatsapp',
  'whatsapp-groups',
  'whatsapp-diff',
  'whatsapp-invites',
  'points',
  'history',
  'memorization',
] as const
export const courseViewSchema = z
  .enum([...courseViewValues, 'grades'])
  .transform((view): CourseView => (view === 'grades' ? 'points' : view))
export const pointsViewSchema = z.enum(['pages', 'manual', 'cst', 'homework'])
export const pointsActionSchema = z.literal('add')
export const homeworkRouteViewSchema = z.enum(['day', 'summary', 'standings', 'programs'])
export const homeworkViewSchema = z
  .enum(['day', 'summary', 'reviews', 'standings', 'programs'])
  .catch('day')
export const homeworkTypeSchema = z.enum(['new', 'changed'])
export const homeworkFilterSchema = z.enum(['all', 'unread', 'outstanding', 'reviewed'])
export const homeworkMetricSchema = z.enum(['all', 'pages', 'assessments', 'manual', 'homework'])
export const homeworkRangeSchema = z.enum(['all', 'week', 'month', 'custom'])
export const qrScopeSchema = z.enum(['all', 'group', 'course', 'selection'])
export const qrCourseStudentsSchema = z.enum(['active', 'enrolled'])
export const qrCardFilterSchema = z.enum(['unprinted', 'printed', 'all'])
export const messageViewSchema = z.enum(['new', 'whatsapp', 'contact', 'review'])
export const waPageSchema = z.enum([
  'new',
  'contact',
  'absences',
  'history',
  'tasks',
  'announcement',
  'community',
  'conversations',
])
export const waTaskSchema = z.union([z.iso.date(), z.enum(['general', 'invite', 'announcement'])])
export const dawnPeriodSchema = z.union([z.literal('all'), z.string().regex(/^[1-9]\d{0,5}$/)])
export const loginMethodSchema = z.enum(['username', 'phone'])
export const courseScopeSchema = z.union([z.uuid(), z.literal('none'), z.literal('all')])
export const beforeCursorSchema = z.string().regex(/^[1-9]\d{0,18}$/)
export const historyEndSchema = z.coerce.number().int().positive()
export const memoPageSchema = z.coerce.number().int().min(1).max(604)
export const accountIdSchema = z.string().min(1).max(256)
export const isoDateSchema = z.iso.date()
export const uuidSchema = z.uuid()

export type AppPage = z.infer<typeof pageSchema>
export type WorkspaceView = z.infer<typeof workspaceViewSchema>
export type Tab = z.infer<typeof tabSchema>
export type MemoView = z.infer<typeof memoViewSchema>
export type SettingsSection = (typeof settingsSectionValues)[number]
export type RosterView = z.infer<typeof rosterViewSchema>
export type RosterGroupView = z.infer<typeof rosterGroupViewSchema>
export type RosterTeacherView = z.infer<typeof rosterTeacherViewSchema>
export type StudentStatus = z.infer<typeof studentStatusSchema>
export type StudentScope = z.infer<typeof studentScopeSchema>
export type StudentMode = z.infer<typeof studentModeSchema>
export type AttendanceRecordsFilter = z.infer<typeof attendanceRecordsSchema>
export type CourseView = (typeof courseViewValues)[number]
export type PointsView = z.infer<typeof pointsViewSchema>
export type PointsAction = z.infer<typeof pointsActionSchema>
export type HomeworkRouteView = z.infer<typeof homeworkRouteViewSchema>
export type HomeworkView = z.infer<typeof homeworkViewSchema>
export type HomeworkType = z.infer<typeof homeworkTypeSchema>
export type HomeworkFilter = z.infer<typeof homeworkFilterSchema>
export type HomeworkMetric = z.infer<typeof homeworkMetricSchema>
export type HomeworkRange = z.infer<typeof homeworkRangeSchema>
export type QrScope = z.infer<typeof qrScopeSchema>
export type QrCourseStudents = z.infer<typeof qrCourseStudentsSchema>
export type QrCardFilter = z.infer<typeof qrCardFilterSchema>
export type MessageView = z.infer<typeof messageViewSchema>
export type WaPage = z.infer<typeof waPageSchema>
export type WaTask = z.infer<typeof waTaskSchema>
export type DawnPeriod = z.infer<typeof dawnPeriodSchema>
export type LoginMethod = z.infer<typeof loginMethodSchema>
export type CourseScope = z.infer<typeof courseScopeSchema>

export const routeQueryKeys = [...appViewQueryKeys, 'inviteMessage', 'login', 'dawnPeriod'] as const
export const allowedRouteQueryKeys = new Set<string>(routeQueryKeys)

const waKeys = ['waPage', 'waTask', 'waStudent', 'waCourse', 'waDate'] as const
const messageKeys = new Set(['page', 'view', 'login', 'messagePeer', 'messageView', 'q'])
const qrKeys = [
  'qrScope',
  'qrGroup',
  'qrCourse',
  'qrCourseStudents',
  'qrIncludeInactive',
  'qrMissingCard',
  'qrCardFilter',
  'qrAttended',
] as const

export function isSettingsHub(query: URLSearchParams) {
  return (
    query.get('view') === 'settings' &&
    query.get('settingsSection') === 'hub' &&
    query.get('rosterTeacherView') !== 'new' &&
    !query.get('account') &&
    !query.get('student')
  )
}

function sanitizeMessageNavigation(query: URLSearchParams) {
  if (
    query.get('view') !== 'telegram' ||
    !telegramConversationIdSchema.safeParse(query.get('telegramConversation')).success
  )
    query.delete('telegramConversation')
  if (
    query.get('view') === 'messages' &&
    query.get('messageView') === 'whatsapp' &&
    !query.has('messagePeer')
  ) {
    for (const key of [...query.keys()])
      if (!['page', 'view', 'login', 'messageView', ...waKeys].includes(key)) query.delete(key)
    for (const key of ['waStudent', 'waCourse'])
      if (!uuidSchema.safeParse(query.get(key)).success) query.delete(key)
    if (!waPageSchema.safeParse(query.get('waPage')).success) query.delete('waPage')
    if (!isoDateSchema.safeParse(query.get('waDate')).success) query.delete('waDate')
    if (!waTaskSchema.safeParse(query.get('waTask')).success) query.delete('waTask')
    return
  }
  for (const key of waKeys) query.delete(key)
  if (query.get('view') === 'messages') {
    if (query.get('messageView') === 'contact') {
      for (const key of [...query.keys()])
        if (!['page', 'view', 'login', 'messageView', 'student'].includes(key)) query.delete(key)
      if (!uuidSchema.safeParse(query.get('student')).success) query.delete('student')
      return
    }
    for (const key of [...query.keys()]) if (!messageKeys.has(key)) query.delete(key)
    const peer = uuidSchema.safeParse(query.get('messagePeer')).data
    if (peer) {
      query.set('messagePeer', peer.toLowerCase())
      if (query.get('messageView') !== 'review') query.delete('messageView')
      query.delete('q')
      return
    }
    query.delete('messagePeer')
    if (query.get('messageView') === 'new') return
    query.delete('q')
    if (query.get('messageView') === 'review') return
  }
  query.delete('messagePeer')
  query.delete('messageView')
}

export function normalizeRouteParams(query: URLSearchParams) {
  if (query.get('view') === 'homework' && query.get('homeworkView') === 'reviews') {
    query.set('view', 'points')
    query.set('pointsView', 'homework')
    query.delete('homeworkView')
    query.delete('pointsAction')
  }
  if (
    query.get('view') !== 'homework' &&
    !(query.get('view') === 'points' && query.get('pointsView') === 'homework')
  )
    for (const key of [...query.keys()]) if (key.startsWith('homework')) query.delete(key)
  if (!['memorization', 'record-pages'].includes(query.get('view') ?? ''))
    for (const key of ['memoView', 'memoPage', 'memoScope', 'memoSearch']) query.delete(key)
  sanitizeMessageNavigation(query)
  if (
    query.has('dawnPeriod') &&
    (query.get('page') === 'app' || !dawnPeriodSchema.safeParse(query.get('dawnPeriod')).success)
  )
    query.delete('dawnPeriod')
  if (query.get('settingsSection') === 'accounts') query.delete('settingsSection')
  if (query.get('view') === 'settings' && query.get('settingsSection') === 'groups') {
    query.set('view', 'courses')
    for (const key of ['settingsSection', 'course', 'courseView', 'rosterGroup', 'rosterGroupView'])
      query.delete(key)
  }
  if (query.get('view') === 'diagnostics') {
    query.set('view', 'settings')
    query.delete('account')
  }
  if (!isSettingsHub(query)) query.delete('settingsSearch')
  if (!loginMethodSchema.safeParse(query.get('login')).success) query.delete('login')
  if (query.get('tab') === 'notes') {
    query.set('tab', 'attendance')
    for (const key of ['from', 'to', 'student', 'q', 'group']) query.delete(key)
  }
  if (query.get('settingsSection') !== 'qr-cards') {
    for (const key of qrKeys) query.delete(key)
  }
}

export const routeSearchPolicy: SearchPolicy = {
  keys: allowedRouteQueryKeys,
  normalize: normalizeRouteParams,
  tables: {},
  reset: [
    {
      on: ['view', 'tab', 'course', 'courseView', 'student', 'q', 'group'],
      clear: ['before', 'historyEnd'],
    },
    { on: ['view', 'course', 'courseView'], clear: ['rosterGroup', 'rosterGroupView'] },
  ],
}

export function sanitizeRouteSearch(search: string | URLSearchParams): URLSearchParams {
  return cleanSearch(search, routeSearchPolicy)
}

export type HomeRoute = {
  readonly view: 'home'
  readonly dawnPeriod?: DawnPeriod
  readonly login?: LoginMethod
}

export type NotebookRoute = {
  readonly view: 'notebook'
  readonly tab: Tab
  readonly course?: CourseScope
  readonly date?: string
  readonly from?: string
  readonly to?: string
  readonly recordingDay?: string
  readonly q?: string
  readonly group?: string
  readonly student?: string
  readonly studentScope?: StudentScope
  readonly rosterView?: RosterView
  readonly rosterStudentStatus?: z.infer<typeof rosterStudentStatusSchema>
  readonly all?: boolean
  readonly attendanceRecords?: AttendanceRecordsFilter
  readonly login?: LoginMethod
}

export type CoursesRoute = {
  readonly view: 'courses'
  readonly course?: string
  readonly courseView?: CourseView
  readonly settingsSection?: 'hub'
  readonly rosterGroup?: string
  readonly rosterGroupView?: RosterGroupView
  readonly studentMode?: StudentMode
  readonly missing?: boolean
  readonly student?: string
  readonly group?: string
  readonly q?: string
  readonly before?: string
  readonly historyEnd?: number
  readonly login?: LoginMethod
}

export type PointsRoute =
  | {
      readonly view: 'points'
      readonly pointsView: 'pages' | 'manual' | 'cst'
      readonly pointsAction?: PointsAction
      readonly course?: string
      readonly studentScope?: StudentScope
      readonly date?: string
      readonly login?: LoginMethod
    }
  | {
      readonly view: 'points'
      readonly pointsView: 'homework'
      readonly course?: string
      readonly studentScope?: StudentScope
      readonly date?: string
      readonly student?: string
      readonly homeworkAssignment?: string
      readonly homeworkOccurrence?: string
      readonly homeworkDate?: string
      readonly homeworkFrom?: string
      readonly homeworkGroup?: string
      readonly homeworkType?: HomeworkType
      readonly homeworkFilter?: HomeworkFilter
      readonly homeworkRange?: HomeworkRange
      readonly login?: LoginMethod
    }

export type HomeworkRoute = {
  readonly view: 'homework'
  readonly homeworkView: HomeworkRouteView
  readonly course?: string
  readonly student?: string
  readonly homeworkAssignment?: string
  readonly homeworkOccurrence?: string
  readonly homeworkDate?: string
  readonly homeworkFrom?: string
  readonly homeworkGroup?: string
  readonly homeworkType?: HomeworkType
  readonly homeworkFilter?: HomeworkFilter
  readonly homeworkMetric?: HomeworkMetric
  readonly homeworkRange?: HomeworkRange
  readonly login?: LoginMethod
}

export type StudentRoute = {
  readonly view: 'student'
  readonly student?: string
  readonly course?: CourseScope
  readonly courseView?: CourseView
  readonly tab?: Tab
  readonly date?: string
  readonly studentScope?: StudentScope
  readonly q?: string
  readonly group?: string
  readonly login?: LoginMethod
}

type MemorizationRouteParams = {
  readonly student?: string
  readonly course?: string
  readonly courseView?: CourseView
  readonly memoView?: MemoView
  readonly memoPage?: number
  readonly memoScope?: string
  readonly memoSearch?: string
  readonly login?: LoginMethod
}

export type MemorizationRoute = MemorizationRouteParams & {
  readonly view: 'memorization'
}

export type RecordPagesRoute = MemorizationRouteParams & {
  readonly view: 'record-pages'
}

export type QrScannerRoute = {
  readonly view: 'qr-scanner'
  readonly course?: CourseScope
  readonly date?: string
  readonly tab?: Tab
  readonly login?: LoginMethod
}

type SettingsQrFields = {
  readonly qrScope?: QrScope
  readonly qrGroup?: string
  readonly qrCourse?: string
  readonly qrCourseStudents?: QrCourseStudents
  readonly qrIncludeInactive?: boolean
  readonly qrCardFilter?: QrCardFilter
  readonly qrAttended?: boolean
}

type SettingsSectionShared<View extends 'settings' | 'administration'> =
  | {
      readonly view: View
      readonly settingsSection: 'hub'
      readonly settingsSearch?: undefined
      readonly rosterTeacherView: 'new'
      readonly course?: CourseScope
      readonly login?: LoginMethod
    }
  | {
      readonly view: View
      readonly settingsSection: 'students'
      readonly adminStudentSearch?: string
      readonly studentStatus?: StudentStatus
      readonly student?: string
      readonly account?: string
      readonly course?: CourseScope
      readonly login?: LoginMethod
    }
  | {
      readonly view: View
      readonly settingsSection: 'teachers'
      readonly rosterTeacher?: string
      readonly rosterTeacherView?: RosterTeacherView
      readonly course?: CourseScope
      readonly login?: LoginMethod
    }
  | {
      readonly view: View
      readonly settingsSection: 'teacher-invites'
      readonly course?: CourseScope
      readonly login?: LoginMethod
    }
  | {
      readonly view: View
      readonly settingsSection: 'student-trash'
      readonly course?: CourseScope
      readonly login?: LoginMethod
    }
  | ({
      readonly view: View
      readonly settingsSection: 'qr-cards'
      readonly course?: CourseScope
      readonly login?: LoginMethod
    } & SettingsQrFields)

export type SettingsRoute =
  | {
      readonly view: 'settings'
      readonly settingsSection: 'hub'
      readonly settingsSearch?: string
      readonly rosterTeacherView?: undefined
      readonly course?: CourseScope
      readonly login?: LoginMethod
    }
  | SettingsSectionShared<'settings'>

export type AdministrationRoute =
  | {
      readonly view: 'administration'
      readonly settingsSection: 'hub'
      readonly rosterTeacherView?: undefined
      readonly course?: CourseScope
      readonly login?: LoginMethod
    }
  | SettingsSectionShared<'administration'>

export type AddStudentRoute = {
  readonly view: 'add-student'
  readonly course?: string
  readonly courseView?: CourseView
  readonly settingsSection?: 'hub' | 'students'
  readonly tab?: Tab
  readonly login?: LoginMethod
}

export type AddAttendanceStudentRoute = {
  readonly view: 'add-attendance-student'
  readonly course?: string
  readonly date?: string
  readonly login?: LoginMethod
}

export type EditStudentRoute = {
  readonly view: 'edit-student'
  readonly student?: string
  readonly course?: CourseScope
  readonly courseView?: CourseView
  readonly tab?: Tab
  readonly login?: LoginMethod
}

export type ProfileRoute = {
  readonly view: 'profile'
  readonly tab?: Tab
  readonly course?: CourseScope
  readonly login?: LoginMethod
}

export type HistoryRoute = {
  readonly view: 'history'
  readonly course?: CourseScope
  readonly student?: string
  readonly group?: string
  readonly q?: string
  readonly before?: string
  readonly historyEnd?: number
  readonly login?: LoginMethod
}

export type TelegramRoute = {
  readonly view: 'telegram'
  readonly telegramConversation?: string
  readonly login?: LoginMethod
}

export type MessagesRoute =
  | {
      readonly view: 'messages'
      readonly messageView: 'contact'
      readonly messagePeer?: undefined
      readonly student?: string
      readonly login?: LoginMethod
    }
  | {
      readonly view: 'messages'
      readonly messageView: 'review'
      readonly messagePeer?: string
      readonly login?: LoginMethod
    }
  | {
      readonly view: 'messages'
      readonly messageView?: undefined
      readonly messagePeer?: undefined
      readonly login?: LoginMethod
    }
  | {
      readonly view: 'messages'
      readonly messagePeer: string
      readonly messageView?: undefined
      readonly login?: LoginMethod
    }
  | {
      readonly view: 'messages'
      readonly messageView: 'new'
      readonly messagePeer?: undefined
      readonly q?: string
      readonly login?: LoginMethod
    }
  | {
      readonly view: 'messages'
      readonly messageView: 'whatsapp'
      readonly messagePeer?: undefined
      readonly waPage?: WaPage
      readonly waStudent?: string
      readonly waCourse?: string
      readonly waDate?: string
      readonly waTask?: WaTask
      readonly login?: LoginMethod
    }

export type ChangesRoute = {
  readonly view: 'changes'
  readonly tab?: Tab
  readonly course?: CourseScope
  readonly login?: LoginMethod
}

export type InvitationMessageRoute = {
  readonly view: 'invitation-message'
  readonly inviteMessage?: string
  readonly login?: LoginMethod
}

export type AppRoute =
  | HomeRoute
  | NotebookRoute
  | CoursesRoute
  | PointsRoute
  | HomeworkRoute
  | StudentRoute
  | MemorizationRoute
  | RecordPagesRoute
  | QrScannerRoute
  | SettingsRoute
  | AdministrationRoute
  | AddStudentRoute
  | AddAttendanceStudentRoute
  | EditStudentRoute
  | ProfileRoute
  | HistoryRoute
  | TelegramRoute
  | MessagesRoute
  | ChangesRoute
  | InvitationMessageRoute

export type AppRouteView = AppRoute['view']

function extractSearchInput(search: string | URLSearchParams): string | URLSearchParams {
  if (search instanceof URLSearchParams) return search
  const withoutHash = search.split('#', 1)[0] ?? ''
  const queryStart = withoutHash.indexOf('?')
  if (queryStart >= 0) return withoutHash.slice(queryStart)
  if (withoutHash.startsWith('/') || /^https?:\/\//i.test(withoutHash)) return ''
  return withoutHash
}

function nonEmpty(value: string | null | undefined): string | undefined {
  return value ? value : undefined
}

function parseOptional<T>(schema: z.ZodType<T>, value: string | null | undefined): T | undefined {
  const parsed = schema.safeParse(value)
  return parsed.success ? parsed.data : undefined
}

function parseNonDefault<T>(
  schema: z.ZodType<T>,
  value: string | null | undefined,
  defaultValue: T,
): T | undefined {
  const parsed = parseOptional(schema, value)
  return parsed !== undefined && parsed !== defaultValue ? parsed : undefined
}

function parseNonHubSettingsSection<View extends 'settings' | 'administration'>(
  view: View,
  section: Exclude<SettingsSection, 'hub'>,
  query: URLSearchParams,
  course: CourseScope | undefined,
  login: LoginMethod | undefined,
  student: string | undefined,
  account: string | undefined,
): SettingsSectionShared<View> {
  switch (section) {
    case 'students': {
      const adminStudentSearch = nonEmpty(query.get('adminStudentSearch'))
      const studentStatus = parseNonDefault(
        studentStatusSchema,
        query.get('studentStatus'),
        'active',
      )
      return {
        view,
        settingsSection: 'students',
        ...(adminStudentSearch !== undefined ? { adminStudentSearch } : {}),
        ...(studentStatus !== undefined ? { studentStatus } : {}),
        ...(student !== undefined ? { student } : {}),
        ...(account !== undefined ? { account } : {}),
        ...(course !== undefined ? { course } : {}),
        ...(login !== undefined ? { login } : {}),
      }
    }
    case 'teachers': {
      const rosterTeacher = parseOptional(uuidSchema, query.get('rosterTeacher'))
      const rosterTeacherView = parseNonDefault(
        rosterTeacherViewSchema,
        query.get('rosterTeacherView'),
        'list',
      )
      return {
        view,
        settingsSection: 'teachers',
        ...(rosterTeacher !== undefined ? { rosterTeacher } : {}),
        ...(rosterTeacherView !== undefined ? { rosterTeacherView } : {}),
        ...(course !== undefined ? { course } : {}),
        ...(login !== undefined ? { login } : {}),
      }
    }
    case 'teacher-invites':
      return {
        view,
        settingsSection: 'teacher-invites',
        ...(course !== undefined ? { course } : {}),
        ...(login !== undefined ? { login } : {}),
      }
    case 'student-trash':
      return {
        view,
        settingsSection: 'student-trash',
        ...(course !== undefined ? { course } : {}),
        ...(login !== undefined ? { login } : {}),
      }
    case 'qr-cards': {
      const qrScope = parseNonDefault(qrScopeSchema, query.get('qrScope'), 'selection')
      const qrGroup = nonEmpty(query.get('qrGroup'))
      const qrCourse = parseOptional(uuidSchema, query.get('qrCourse'))
      const qrCourseStudents = parseNonDefault(
        qrCourseStudentsSchema,
        query.get('qrCourseStudents'),
        'active',
      )
      const qrCardFilter = parseNonDefault(
        qrCardFilterSchema,
        query.get('qrCardFilter'),
        'unprinted',
      )
      return {
        view,
        settingsSection: 'qr-cards',
        ...(qrScope !== undefined ? { qrScope } : {}),
        ...(qrGroup !== undefined ? { qrGroup } : {}),
        ...(qrCourse !== undefined ? { qrCourse } : {}),
        ...(qrCourseStudents !== undefined ? { qrCourseStudents } : {}),
        ...(query.get('qrIncludeInactive') === '1' ? { qrIncludeInactive: true } : {}),
        ...(qrCardFilter !== undefined ? { qrCardFilter } : {}),
        ...(query.get('qrAttended') === '0' ? { qrAttended: false } : {}),
        ...(course !== undefined ? { course } : {}),
        ...(login !== undefined ? { login } : {}),
      }
    }
    default: {
      const _exhaustive: never = section
      return _exhaustive
    }
  }
}

function parseSettingsRoute(query: URLSearchParams, login: LoginMethod | undefined): SettingsRoute {
  const course = parseOptional(courseScopeSchema, query.get('course'))
  const account = parseOptional(accountIdSchema, query.get('account'))
  const student = nonEmpty(query.get('student'))
  const rawSection = settingsSectionSchema.parse(query.get('settingsSection'))
  const section: SettingsSection =
    rawSection === 'hub' && (account !== undefined || student !== undefined)
      ? 'students'
      : rawSection

  if (section === 'hub') {
    if (query.get('rosterTeacherView') === 'new') {
      return {
        view: 'settings',
        settingsSection: 'hub',
        rosterTeacherView: 'new',
        ...(course !== undefined ? { course } : {}),
        ...(login !== undefined ? { login } : {}),
      }
    }
    const settingsSearch = nonEmpty(query.get('settingsSearch'))
    return {
      view: 'settings',
      settingsSection: 'hub',
      ...(settingsSearch !== undefined ? { settingsSearch } : {}),
      ...(course !== undefined ? { course } : {}),
      ...(login !== undefined ? { login } : {}),
    }
  }

  return parseNonHubSettingsSection('settings', section, query, course, login, student, account)
}

function parseAdministrationRoute(
  query: URLSearchParams,
  login: LoginMethod | undefined,
): AdministrationRoute {
  const course = parseOptional(courseScopeSchema, query.get('course'))
  const account = parseOptional(accountIdSchema, query.get('account'))
  const student = nonEmpty(query.get('student'))
  const rawSection = settingsSectionSchema.parse(query.get('settingsSection'))
  const section: SettingsSection =
    rawSection === 'hub' && (account !== undefined || student !== undefined)
      ? 'students'
      : rawSection

  if (section === 'hub') {
    if (query.get('rosterTeacherView') === 'new') {
      return {
        view: 'administration',
        settingsSection: 'hub',
        rosterTeacherView: 'new',
        ...(course !== undefined ? { course } : {}),
        ...(login !== undefined ? { login } : {}),
      }
    }
    return {
      view: 'administration',
      settingsSection: 'hub',
      ...(course !== undefined ? { course } : {}),
      ...(login !== undefined ? { login } : {}),
    }
  }

  return parseNonHubSettingsSection(
    'administration',
    section,
    query,
    course,
    login,
    student,
    account,
  )
}

function parseMemorizationParams(
  query: URLSearchParams,
  login: LoginMethod | undefined,
): MemorizationRouteParams {
  const student = nonEmpty(query.get('student'))
  const course = parseOptional(uuidSchema, query.get('course'))
  const courseView = parseOptional(courseViewSchema, query.get('courseView'))
  const memoView = parseOptional(memoViewSchema, query.get('memoView'))
  const memoPage = parseOptional(memoPageSchema, query.get('memoPage'))
  const memoScope = parseOptional(uuidSchema, query.get('memoScope'))
  const memoSearch = nonEmpty(query.get('memoSearch'))
  return {
    ...(student !== undefined ? { student } : {}),
    ...(course !== undefined ? { course } : {}),
    ...(courseView !== undefined ? { courseView } : {}),
    ...(memoView !== undefined ? { memoView } : {}),
    ...(memoPage !== undefined ? { memoPage } : {}),
    ...(memoScope !== undefined ? { memoScope } : {}),
    ...(memoSearch !== undefined ? { memoSearch } : {}),
    ...(login !== undefined ? { login } : {}),
  }
}

export function parseAppRoute(search: string | URLSearchParams): AppRoute {
  const query = sanitizeRouteSearch(extractSearchInput(search))
  const login = parseOptional(loginMethodSchema, query.get('login'))
  const page = pageSchema.safeParse(query.get('page')).data ?? 'home'

  if (page === 'home') {
    const dawnPeriod = parseOptional(dawnPeriodSchema, query.get('dawnPeriod'))
    return {
      view: 'home',
      ...(dawnPeriod !== undefined ? { dawnPeriod } : {}),
      ...(login !== undefined ? { login } : {}),
    }
  }

  const rawView = workspaceViewSchema.safeParse(query.get('view')).data ?? 'notebook'
  const view: WorkspaceView =
    rawView === 'notebook' && query.get('tab') === 'history' ? 'history' : rawView

  switch (view) {
    case 'notebook': {
      const tab = tabSchema.safeParse(query.get('tab')).data ?? 'dashboard'
      const course = parseOptional(courseScopeSchema, query.get('course'))
      const date = parseOptional(isoDateSchema, query.get('date'))
      const from = parseOptional(isoDateSchema, query.get('from'))
      const to = parseOptional(isoDateSchema, query.get('to'))
      const recordingDay = parseOptional(isoDateSchema, query.get('recordingDay'))
      const q = nonEmpty(query.get('q'))
      const group = nonEmpty(query.get('group'))
      const student = nonEmpty(query.get('student'))
      const studentScope = parseOptional(studentScopeSchema, query.get('studentScope'))
      const rosterView = parseNonDefault(rosterViewSchema, query.get('rosterView'), 'list')
      const rosterStudentStatus = parseNonDefault(
        rosterStudentStatusSchema,
        query.get('rosterStudentStatus'),
        'active',
      )
      const rawAttendanceRecords =
        attendanceRecordsSchema.safeParse(query.get('attendanceRecords')).data ??
        (query.get('unmarked') === '1' ? 'without' : 'all')
      const attendanceRecords = rawAttendanceRecords === 'all' ? undefined : rawAttendanceRecords
      return {
        view: 'notebook',
        tab,
        ...(course !== undefined ? { course } : {}),
        ...(date !== undefined ? { date } : {}),
        ...(from !== undefined ? { from } : {}),
        ...(to !== undefined ? { to } : {}),
        ...(recordingDay !== undefined ? { recordingDay } : {}),
        ...(q !== undefined ? { q } : {}),
        ...(group !== undefined ? { group } : {}),
        ...(student !== undefined ? { student } : {}),
        ...(studentScope !== undefined ? { studentScope } : {}),
        ...(rosterView !== undefined ? { rosterView } : {}),
        ...(rosterStudentStatus !== undefined ? { rosterStudentStatus } : {}),
        ...(query.get('all') === '1' ? { all: true } : {}),
        ...(attendanceRecords !== undefined ? { attendanceRecords } : {}),
        ...(login !== undefined ? { login } : {}),
      }
    }
    case 'courses': {
      const course = parseOptional(uuidSchema, query.get('course'))
      const courseView = parseOptional(courseViewSchema, query.get('courseView'))
      const settingsSection = query.get('settingsSection') === 'hub' ? ('hub' as const) : undefined
      const rosterGroup = parseOptional(uuidSchema, query.get('rosterGroup'))
      const rosterGroupView = parseNonDefault(
        rosterGroupViewSchema,
        query.get('rosterGroupView'),
        'list',
      )
      const studentMode = parseNonDefault(studentModeSchema, query.get('studentMode'), 'all')
      const student = nonEmpty(query.get('student'))
      const group = nonEmpty(query.get('group'))
      const q = nonEmpty(query.get('q'))
      const before = parseOptional(beforeCursorSchema, query.get('before'))
      const historyEnd = parseOptional(historyEndSchema, query.get('historyEnd'))
      return {
        view: 'courses',
        ...(course !== undefined ? { course } : {}),
        ...(courseView !== undefined ? { courseView } : {}),
        ...(settingsSection !== undefined ? { settingsSection } : {}),
        ...(rosterGroup !== undefined ? { rosterGroup } : {}),
        ...(rosterGroupView !== undefined ? { rosterGroupView } : {}),
        ...(studentMode !== undefined ? { studentMode } : {}),
        ...(query.get('missing') === '1' ? { missing: true } : {}),
        ...(student !== undefined ? { student } : {}),
        ...(group !== undefined ? { group } : {}),
        ...(q !== undefined ? { q } : {}),
        ...(before !== undefined ? { before } : {}),
        ...(historyEnd !== undefined ? { historyEnd } : {}),
        ...(login !== undefined ? { login } : {}),
      }
    }
    case 'points': {
      const pointsView = pointsViewSchema.safeParse(query.get('pointsView')).data ?? 'pages'
      const course = parseOptional(uuidSchema, query.get('course'))
      const studentScope = parseOptional(studentScopeSchema, query.get('studentScope'))
      const date = parseOptional(isoDateSchema, query.get('date'))
      if (pointsView === 'homework') {
        const student = nonEmpty(query.get('student'))
        const homeworkAssignment = parseOptional(uuidSchema, query.get('homeworkAssignment'))
        const homeworkOccurrence = parseOptional(uuidSchema, query.get('homeworkOccurrence'))
        const homeworkDate = parseOptional(isoDateSchema, query.get('homeworkDate'))
        const homeworkFrom = parseOptional(isoDateSchema, query.get('homeworkFrom'))
        const homeworkGroup = parseOptional(uuidSchema, query.get('homeworkGroup'))
        const homeworkType = parseOptional(homeworkTypeSchema, query.get('homeworkType'))
        const homeworkFilter = parseNonDefault(
          homeworkFilterSchema,
          query.get('homeworkFilter'),
          'all',
        )
        const homeworkRange = parseNonDefault(
          homeworkRangeSchema,
          query.get('homeworkRange'),
          'all',
        )
        return {
          view: 'points',
          pointsView: 'homework',
          ...(course !== undefined ? { course } : {}),
          ...(studentScope !== undefined ? { studentScope } : {}),
          ...(date !== undefined ? { date } : {}),
          ...(student !== undefined ? { student } : {}),
          ...(homeworkAssignment !== undefined ? { homeworkAssignment } : {}),
          ...(homeworkOccurrence !== undefined ? { homeworkOccurrence } : {}),
          ...(homeworkDate !== undefined ? { homeworkDate } : {}),
          ...(homeworkFrom !== undefined ? { homeworkFrom } : {}),
          ...(homeworkGroup !== undefined ? { homeworkGroup } : {}),
          ...(homeworkType !== undefined ? { homeworkType } : {}),
          ...(homeworkFilter !== undefined ? { homeworkFilter } : {}),
          ...(homeworkRange !== undefined ? { homeworkRange } : {}),
          ...(login !== undefined ? { login } : {}),
        }
      }
      const pointsAction = parseOptional(pointsActionSchema, query.get('pointsAction'))
      return {
        view: 'points',
        pointsView,
        ...(pointsAction !== undefined ? { pointsAction } : {}),
        ...(course !== undefined ? { course } : {}),
        ...(studentScope !== undefined ? { studentScope } : {}),
        ...(date !== undefined ? { date } : {}),
        ...(login !== undefined ? { login } : {}),
      }
    }
    case 'homework': {
      const homeworkView =
        homeworkRouteViewSchema.safeParse(query.get('homeworkView')).data ?? 'day'
      const course = parseOptional(uuidSchema, query.get('course'))
      const student = nonEmpty(query.get('student'))
      const homeworkAssignment = parseOptional(uuidSchema, query.get('homeworkAssignment'))
      const homeworkOccurrence = parseOptional(uuidSchema, query.get('homeworkOccurrence'))
      const homeworkDate = parseOptional(isoDateSchema, query.get('homeworkDate'))
      const homeworkFrom = parseOptional(isoDateSchema, query.get('homeworkFrom'))
      const homeworkGroup = parseOptional(uuidSchema, query.get('homeworkGroup'))
      const homeworkType = parseOptional(homeworkTypeSchema, query.get('homeworkType'))
      const homeworkFilter = parseNonDefault(
        homeworkFilterSchema,
        query.get('homeworkFilter'),
        'all',
      )
      const homeworkMetric = parseNonDefault(
        homeworkMetricSchema,
        query.get('homeworkMetric'),
        'all',
      )
      const homeworkRange = parseNonDefault(homeworkRangeSchema, query.get('homeworkRange'), 'all')
      return {
        view: 'homework',
        homeworkView,
        ...(course !== undefined ? { course } : {}),
        ...(student !== undefined ? { student } : {}),
        ...(homeworkAssignment !== undefined ? { homeworkAssignment } : {}),
        ...(homeworkOccurrence !== undefined ? { homeworkOccurrence } : {}),
        ...(homeworkDate !== undefined ? { homeworkDate } : {}),
        ...(homeworkFrom !== undefined ? { homeworkFrom } : {}),
        ...(homeworkGroup !== undefined ? { homeworkGroup } : {}),
        ...(homeworkType !== undefined ? { homeworkType } : {}),
        ...(homeworkFilter !== undefined ? { homeworkFilter } : {}),
        ...(homeworkMetric !== undefined ? { homeworkMetric } : {}),
        ...(homeworkRange !== undefined ? { homeworkRange } : {}),
        ...(login !== undefined ? { login } : {}),
      }
    }
    case 'student': {
      const student = nonEmpty(query.get('student'))
      const course = parseOptional(courseScopeSchema, query.get('course'))
      const courseView = parseOptional(courseViewSchema, query.get('courseView'))
      const tab = parseOptional(tabSchema, query.get('tab'))
      const date = parseOptional(isoDateSchema, query.get('date'))
      const studentScope = parseOptional(studentScopeSchema, query.get('studentScope'))
      const q = nonEmpty(query.get('q'))
      const group = nonEmpty(query.get('group'))
      return {
        view: 'student',
        ...(student !== undefined ? { student } : {}),
        ...(course !== undefined ? { course } : {}),
        ...(courseView !== undefined ? { courseView } : {}),
        ...(tab !== undefined ? { tab } : {}),
        ...(date !== undefined ? { date } : {}),
        ...(studentScope !== undefined ? { studentScope } : {}),
        ...(q !== undefined ? { q } : {}),
        ...(group !== undefined ? { group } : {}),
        ...(login !== undefined ? { login } : {}),
      }
    }
    case 'memorization':
      return {
        view: 'memorization',
        ...parseMemorizationParams(query, login),
      }
    case 'record-pages':
      return {
        view: 'record-pages',
        ...parseMemorizationParams(query, login),
      }
    case 'qr-scanner': {
      const course = parseOptional(courseScopeSchema, query.get('course'))
      const date = parseOptional(isoDateSchema, query.get('date'))
      const tab = parseOptional(tabSchema, query.get('tab'))
      return {
        view: 'qr-scanner',
        ...(course !== undefined ? { course } : {}),
        ...(date !== undefined ? { date } : {}),
        ...(tab !== undefined ? { tab } : {}),
        ...(login !== undefined ? { login } : {}),
      }
    }
    case 'settings':
      return parseSettingsRoute(query, login)
    case 'administration':
      return parseAdministrationRoute(query, login)
    case 'add-student': {
      const course = parseOptional(uuidSchema, query.get('course'))
      const rawSection = query.get('settingsSection')
      const settingsSection =
        rawSection === 'hub' || rawSection === 'students' ? rawSection : undefined
      const tab = parseOptional(tabSchema, query.get('tab'))
      const explicitCourseView = parseOptional(courseViewSchema, query.get('courseView'))
      const courseView =
        explicitCourseView ??
        (course !== undefined && !query.has('settingsSection') && !query.has('tab')
          ? 'students'
          : undefined)
      return {
        view: 'add-student',
        ...(course !== undefined ? { course } : {}),
        ...(courseView !== undefined ? { courseView } : {}),
        ...(settingsSection !== undefined ? { settingsSection } : {}),
        ...(tab !== undefined ? { tab } : {}),
        ...(login !== undefined ? { login } : {}),
      }
    }
    case 'add-attendance-student': {
      const course = parseOptional(uuidSchema, query.get('course'))
      const date = parseOptional(isoDateSchema, query.get('date'))
      return {
        view: 'add-attendance-student',
        ...(course !== undefined ? { course } : {}),
        ...(date !== undefined ? { date } : {}),
        ...(login !== undefined ? { login } : {}),
      }
    }
    case 'edit-student': {
      const student = nonEmpty(query.get('student'))
      const course = parseOptional(courseScopeSchema, query.get('course'))
      const courseView = parseOptional(courseViewSchema, query.get('courseView'))
      const tab = parseOptional(tabSchema, query.get('tab'))
      return {
        view: 'edit-student',
        ...(student !== undefined ? { student } : {}),
        ...(course !== undefined ? { course } : {}),
        ...(courseView !== undefined ? { courseView } : {}),
        ...(tab !== undefined ? { tab } : {}),
        ...(login !== undefined ? { login } : {}),
      }
    }
    case 'profile': {
      const tab = parseOptional(tabSchema, query.get('tab'))
      const course = parseOptional(courseScopeSchema, query.get('course'))
      return {
        view: 'profile',
        ...(tab !== undefined ? { tab } : {}),
        ...(course !== undefined ? { course } : {}),
        ...(login !== undefined ? { login } : {}),
      }
    }
    case 'history': {
      const course = parseOptional(courseScopeSchema, query.get('course'))
      const student = nonEmpty(query.get('student'))
      const group = nonEmpty(query.get('group'))
      const q = nonEmpty(query.get('q'))
      const before = parseOptional(beforeCursorSchema, query.get('before'))
      const historyEnd = parseOptional(historyEndSchema, query.get('historyEnd'))
      return {
        view: 'history',
        ...(course !== undefined ? { course } : {}),
        ...(student !== undefined ? { student } : {}),
        ...(group !== undefined ? { group } : {}),
        ...(q !== undefined ? { q } : {}),
        ...(before !== undefined ? { before } : {}),
        ...(historyEnd !== undefined ? { historyEnd } : {}),
        ...(login !== undefined ? { login } : {}),
      }
    }
    case 'telegram': {
      const telegramConversation = parseOptional(
        telegramConversationIdSchema,
        query.get('telegramConversation'),
      )
      return {
        view: 'telegram',
        ...(telegramConversation !== undefined ? { telegramConversation } : {}),
        ...(login !== undefined ? { login } : {}),
      }
    }
    case 'messages': {
      const messagePeer = parseOptional(uuidSchema, query.get('messagePeer'))
      const messageView = parseOptional(messageViewSchema, query.get('messageView'))
      if (messageView === 'contact') {
        const student = parseOptional(uuidSchema, query.get('student'))
        return {
          view: 'messages',
          messageView,
          ...(student !== undefined ? { student } : {}),
          ...(login !== undefined ? { login } : {}),
        }
      }
      if (messagePeer) {
        return {
          view: 'messages',
          messagePeer: messagePeer.toLowerCase(),
          ...(messageView === 'review' ? { messageView } : {}),
          ...(login !== undefined ? { login } : {}),
        }
      }
      if (messageView === 'review')
        return { view: 'messages', messageView, ...(login !== undefined ? { login } : {}) }
      if (messageView === 'new') {
        const q = nonEmpty(query.get('q'))
        return {
          view: 'messages',
          messageView: 'new',
          ...(q !== undefined ? { q } : {}),
          ...(login !== undefined ? { login } : {}),
        }
      }
      if (messageView === 'whatsapp') {
        const waPage = parseOptional(waPageSchema, query.get('waPage'))
        const waStudent = parseOptional(uuidSchema, query.get('waStudent'))
        const waCourse = parseOptional(uuidSchema, query.get('waCourse'))
        const waDate = parseOptional(isoDateSchema, query.get('waDate'))
        const waTask = parseOptional(waTaskSchema, query.get('waTask'))
        return {
          view: 'messages',
          messageView: 'whatsapp',
          ...(waPage !== undefined ? { waPage } : {}),
          ...(waStudent !== undefined ? { waStudent } : {}),
          ...(waCourse !== undefined ? { waCourse } : {}),
          ...(waDate !== undefined ? { waDate } : {}),
          ...(waTask !== undefined ? { waTask } : {}),
          ...(login !== undefined ? { login } : {}),
        }
      }
      return {
        view: 'messages',
        ...(login !== undefined ? { login } : {}),
      }
    }
    case 'changes': {
      const tab = parseOptional(tabSchema, query.get('tab'))
      const course = parseOptional(courseScopeSchema, query.get('course'))
      return {
        view: 'changes',
        ...(tab !== undefined ? { tab } : {}),
        ...(course !== undefined ? { course } : {}),
        ...(login !== undefined ? { login } : {}),
      }
    }
    case 'invitation-message': {
      const inviteMessage = parseOptional(uuidSchema, query.get('inviteMessage'))
      return {
        view: 'invitation-message',
        ...(inviteMessage !== undefined ? { inviteMessage } : {}),
        ...(login !== undefined ? { login } : {}),
      }
    }
    default: {
      const _exhaustive: never = view
      return _exhaustive
    }
  }
}

function setValidated<T extends string>(
  params: URLSearchParams,
  key: string,
  schema: z.ZodType<T>,
  value: string | undefined,
  defaultValue?: T,
) {
  const parsed = parseOptional(schema, value)
  if (parsed !== undefined && parsed !== defaultValue) params.set(key, parsed)
}

function setNonEmpty(params: URLSearchParams, key: string, value: string | undefined) {
  if (value) params.set(key, value)
}

function setPositiveInt(
  params: URLSearchParams,
  key: string,
  schema: z.ZodType<number>,
  value: number | undefined,
) {
  if (value === undefined) return
  const parsed = schema.safeParse(value)
  if (parsed.success) params.set(key, String(parsed.data))
}

function writeSettingsParams(params: URLSearchParams, route: SettingsRoute | AdministrationRoute) {
  params.set('settingsSection', route.settingsSection)
  setValidated(params, 'course', courseScopeSchema, route.course)
  switch (route.settingsSection) {
    case 'hub':
      if (route.rosterTeacherView === 'new') {
        params.set('rosterTeacherView', 'new')
      } else if (route.view === 'settings') {
        setNonEmpty(params, 'settingsSearch', route.settingsSearch)
      }
      return
    case 'students':
      setNonEmpty(params, 'adminStudentSearch', route.adminStudentSearch)
      setValidated(params, 'studentStatus', studentStatusSchema, route.studentStatus, 'active')
      setNonEmpty(params, 'student', route.student)
      setValidated(params, 'account', accountIdSchema, route.account)
      return
    case 'teachers':
      setValidated(params, 'rosterTeacher', uuidSchema, route.rosterTeacher)
      setValidated(
        params,
        'rosterTeacherView',
        rosterTeacherViewSchema,
        route.rosterTeacherView,
        'list',
      )
      return
    case 'teacher-invites':
    case 'student-trash':
      return
    case 'qr-cards':
      setValidated(params, 'qrScope', qrScopeSchema, route.qrScope, 'selection')
      setNonEmpty(params, 'qrGroup', route.qrGroup)
      setValidated(params, 'qrCourse', uuidSchema, route.qrCourse)
      setValidated(
        params,
        'qrCourseStudents',
        qrCourseStudentsSchema,
        route.qrCourseStudents,
        'active',
      )
      if (route.qrIncludeInactive === true) params.set('qrIncludeInactive', '1')
      setValidated(params, 'qrCardFilter', qrCardFilterSchema, route.qrCardFilter, 'unprinted')
      if (route.qrAttended === false) params.set('qrAttended', '0')
      return
    default: {
      const _exhaustive: never = route
      return _exhaustive
    }
  }
}

function writeMemorizationParams(params: URLSearchParams, route: MemorizationRouteParams) {
  setNonEmpty(params, 'student', route.student)
  setValidated(params, 'course', uuidSchema, route.course)
  setValidated(params, 'courseView', courseViewSchema, route.courseView)
  setValidated(params, 'memoView', memoViewSchema, route.memoView)
  setPositiveInt(params, 'memoPage', memoPageSchema, route.memoPage)
  setValidated(params, 'memoScope', uuidSchema, route.memoScope)
  setNonEmpty(params, 'memoSearch', route.memoSearch)
}

function orderRouteParams(params: URLSearchParams): URLSearchParams {
  const ordered = new URLSearchParams()
  for (const key of routeQueryKeys) {
    const value = params.get(key)
    if (value !== null) ordered.set(key, value)
  }
  return ordered
}

export function routeToParams(route: AppRoute): URLSearchParams {
  const params = new URLSearchParams()
  setValidated(params, 'login', loginMethodSchema, route.login)

  if (route.view === 'home') {
    params.set('page', 'home')
    setValidated(params, 'dawnPeriod', dawnPeriodSchema, route.dawnPeriod)
    return orderRouteParams(sanitizeRouteSearch(params))
  }

  params.set('page', 'app')
  params.set('view', route.view)

  switch (route.view) {
    case 'notebook':
      setValidated(params, 'tab', tabSchema, route.tab)
      setValidated(params, 'course', courseScopeSchema, route.course)
      setValidated(params, 'date', isoDateSchema, route.date)
      setValidated(params, 'from', isoDateSchema, route.from)
      setValidated(params, 'to', isoDateSchema, route.to)
      setValidated(params, 'recordingDay', isoDateSchema, route.recordingDay)
      setNonEmpty(params, 'q', route.q)
      setNonEmpty(params, 'group', route.group)
      setNonEmpty(params, 'student', route.student)
      setValidated(params, 'studentScope', studentScopeSchema, route.studentScope)
      setValidated(params, 'rosterView', rosterViewSchema, route.rosterView, 'list')
      setValidated(
        params,
        'rosterStudentStatus',
        rosterStudentStatusSchema,
        route.rosterStudentStatus,
        'active',
      )
      if (route.all === true) params.set('all', '1')
      setValidated(
        params,
        'attendanceRecords',
        attendanceRecordsSchema,
        route.attendanceRecords,
        'all',
      )
      break
    case 'courses':
      setValidated(params, 'course', uuidSchema, route.course)
      setValidated(params, 'courseView', courseViewSchema, route.courseView)
      if (route.settingsSection === 'hub') params.set('settingsSection', 'hub')
      setValidated(params, 'rosterGroup', uuidSchema, route.rosterGroup)
      setValidated(params, 'rosterGroupView', rosterGroupViewSchema, route.rosterGroupView, 'list')
      setValidated(params, 'studentMode', studentModeSchema, route.studentMode, 'all')
      if (route.missing === true) params.set('missing', '1')
      setNonEmpty(params, 'student', route.student)
      setNonEmpty(params, 'group', route.group)
      setNonEmpty(params, 'q', route.q)
      setValidated(params, 'before', beforeCursorSchema, route.before)
      setPositiveInt(params, 'historyEnd', historyEndSchema, route.historyEnd)
      break
    case 'points':
      params.set('pointsView', route.pointsView)
      setValidated(params, 'course', uuidSchema, route.course)
      setValidated(params, 'studentScope', studentScopeSchema, route.studentScope)
      setValidated(params, 'date', isoDateSchema, route.date)
      if (route.pointsView === 'homework') {
        setNonEmpty(params, 'student', route.student)
        setValidated(params, 'homeworkAssignment', uuidSchema, route.homeworkAssignment)
        setValidated(params, 'homeworkOccurrence', uuidSchema, route.homeworkOccurrence)
        setValidated(params, 'homeworkDate', isoDateSchema, route.homeworkDate)
        setValidated(params, 'homeworkFrom', isoDateSchema, route.homeworkFrom)
        setValidated(params, 'homeworkGroup', uuidSchema, route.homeworkGroup)
        setValidated(params, 'homeworkType', homeworkTypeSchema, route.homeworkType)
        setValidated(params, 'homeworkFilter', homeworkFilterSchema, route.homeworkFilter, 'all')
        setValidated(params, 'homeworkRange', homeworkRangeSchema, route.homeworkRange, 'all')
      } else {
        setValidated(params, 'pointsAction', pointsActionSchema, route.pointsAction)
      }
      break
    case 'homework':
      setValidated(params, 'homeworkView', homeworkRouteViewSchema, route.homeworkView)
      setValidated(params, 'course', uuidSchema, route.course)
      setNonEmpty(params, 'student', route.student)
      setValidated(params, 'homeworkAssignment', uuidSchema, route.homeworkAssignment)
      setValidated(params, 'homeworkOccurrence', uuidSchema, route.homeworkOccurrence)
      setValidated(params, 'homeworkDate', isoDateSchema, route.homeworkDate)
      setValidated(params, 'homeworkFrom', isoDateSchema, route.homeworkFrom)
      setValidated(params, 'homeworkGroup', uuidSchema, route.homeworkGroup)
      setValidated(params, 'homeworkType', homeworkTypeSchema, route.homeworkType)
      setValidated(params, 'homeworkFilter', homeworkFilterSchema, route.homeworkFilter, 'all')
      setValidated(params, 'homeworkMetric', homeworkMetricSchema, route.homeworkMetric, 'all')
      setValidated(params, 'homeworkRange', homeworkRangeSchema, route.homeworkRange, 'all')
      break
    case 'student':
      setNonEmpty(params, 'student', route.student)
      setValidated(params, 'course', courseScopeSchema, route.course)
      setValidated(params, 'courseView', courseViewSchema, route.courseView)
      setValidated(params, 'tab', tabSchema, route.tab)
      setValidated(params, 'date', isoDateSchema, route.date)
      setValidated(params, 'studentScope', studentScopeSchema, route.studentScope)
      setNonEmpty(params, 'q', route.q)
      setNonEmpty(params, 'group', route.group)
      break
    case 'memorization':
    case 'record-pages':
      writeMemorizationParams(params, route)
      break
    case 'qr-scanner':
      setValidated(params, 'course', courseScopeSchema, route.course)
      setValidated(params, 'date', isoDateSchema, route.date)
      setValidated(params, 'tab', tabSchema, route.tab)
      break
    case 'settings':
    case 'administration':
      writeSettingsParams(params, route)
      break
    case 'add-student': {
      const course = parseOptional(uuidSchema, route.course)
      if (course) params.set('course', course)
      const explicitCourseView = parseOptional(courseViewSchema, route.courseView)
      const courseView =
        explicitCourseView ??
        (course && !route.settingsSection && !route.tab ? 'students' : undefined)
      if (courseView) params.set('courseView', courseView)
      if (route.settingsSection === 'hub' || route.settingsSection === 'students')
        params.set('settingsSection', route.settingsSection)
      setValidated(params, 'tab', tabSchema, route.tab)
      break
    }
    case 'add-attendance-student':
      setValidated(params, 'course', uuidSchema, route.course)
      setValidated(params, 'date', isoDateSchema, route.date)
      break
    case 'edit-student':
      setNonEmpty(params, 'student', route.student)
      setValidated(params, 'course', courseScopeSchema, route.course)
      setValidated(params, 'courseView', courseViewSchema, route.courseView)
      setValidated(params, 'tab', tabSchema, route.tab)
      break
    case 'profile':
      setValidated(params, 'tab', tabSchema, route.tab)
      setValidated(params, 'course', courseScopeSchema, route.course)
      break
    case 'history':
      setValidated(params, 'course', courseScopeSchema, route.course)
      setNonEmpty(params, 'student', route.student)
      setNonEmpty(params, 'group', route.group)
      setNonEmpty(params, 'q', route.q)
      setValidated(params, 'before', beforeCursorSchema, route.before)
      setPositiveInt(params, 'historyEnd', historyEndSchema, route.historyEnd)
      break
    case 'telegram':
      setValidated(
        params,
        'telegramConversation',
        telegramConversationIdSchema,
        route.telegramConversation,
      )
      break
    case 'messages':
      if (route.messageView === 'contact') {
        params.set('messageView', 'contact')
        setValidated(params, 'student', uuidSchema, route.student)
      } else if (route.messagePeer !== undefined) {
        const peer = parseOptional(uuidSchema, route.messagePeer)
        if (peer) params.set('messagePeer', peer.toLowerCase())
        if (route.messageView === 'review') params.set('messageView', 'review')
      } else if (route.messageView === 'review') {
        params.set('messageView', 'review')
      } else if (route.messageView === 'new') {
        params.set('messageView', 'new')
        setNonEmpty(params, 'q', route.q)
      } else if (route.messageView === 'whatsapp') {
        params.set('messageView', 'whatsapp')
        setValidated(params, 'waPage', waPageSchema, route.waPage)
        setValidated(params, 'waStudent', uuidSchema, route.waStudent)
        setValidated(params, 'waCourse', uuidSchema, route.waCourse)
        setValidated(params, 'waDate', isoDateSchema, route.waDate)
        setValidated(params, 'waTask', waTaskSchema, route.waTask)
      }
      break
    case 'changes':
      setValidated(params, 'tab', tabSchema, route.tab)
      setValidated(params, 'course', courseScopeSchema, route.course)
      break
    case 'invitation-message':
      setValidated(params, 'inviteMessage', uuidSchema, route.inviteMessage)
      break
    default: {
      const _exhaustive: never = route
      return _exhaustive
    }
  }

  return orderRouteParams(sanitizeRouteSearch(params))
}

export function routeHref(route: AppRoute, baseSearch?: string): RouteHref {
  const params = routeToParams(route)
  if (baseSearch) {
    const ambient = sanitizeRouteSearch(extractSearchInput(baseSearch))
    if (!params.has('login')) {
      const login = parseOptional(loginMethodSchema, ambient.get('login'))
      if (login) params.set('login', login)
    }
    if (route.view !== 'home' && route.view !== 'messages' && ambient.has('tables')) {
      const tables = ambient.get('tables')
      if (tables) params.set('tables', tables)
    }
  }
  const canonical = orderRouteParams(sanitizeRouteSearch(params))
  const serialized = canonical.toString()
  return brandRouteHref(serialized ? `?${serialized}` : '?page=home')
}

export const parseRoute = parseAppRoute
export const formatRoute = routeHref

function destinationSignature(route: AppRoute): string {
  const params = routeToParams(route)
  params.delete('login')
  return params.toString()
}

export function isSameDestination(a: AppRoute, b: AppRoute): boolean {
  return destinationSignature(a) === destinationSignature(b)
}

function nextHistoryState(route: AppRoute, replace: boolean): unknown {
  if (replace) return window.history.state
  if (route.view === 'home') return null
  const currentDepth =
    window.history.state &&
    typeof window.history.state === 'object' &&
    'workspaceDepth' in window.history.state &&
    typeof window.history.state.workspaceDepth === 'number'
      ? window.history.state.workspaceDepth
      : undefined
  return { workspaceDepth: currentDepth === undefined ? 0 : currentDepth + 1 }
}

export function navigateRoute(
  route: AppRoute,
  options?: { replace?: boolean; baseSearch?: string },
): RouteHref {
  const replace = options?.replace ?? false
  const href = routeHref(route, options?.baseSearch)
  const target = window.location.pathname + href
  const current = window.location.pathname + window.location.search + window.location.hash
  if (target === current) return href
  const state = nextHistoryState(route, replace)
  window.history[replace ? 'replaceState' : 'pushState'](state, '', target)
  const event =
    typeof PopStateEvent === 'function'
      ? new PopStateEvent('popstate', { state: window.history.state })
      : new Event('popstate')
  window.dispatchEvent(event)
  if (!replace) window.scrollTo?.(0, 0)
  return href
}
