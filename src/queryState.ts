import { useEffect, useState, useSyncExternalStore } from 'react'
import { z } from 'zod'
import { appViewQueryKeys } from './appViewQueryKeys'

const tabSchema = z.enum(['dashboard', 'attendance', 'roster', 'summary'])
const settingsSectionSchema = z
  .enum(['hub', 'students', 'teachers', 'student-trash', 'qr-cards'])
  .catch('students')
const rosterGroupViewSchema = z.enum(['list', 'new', 'group', 'teacher', 'transfer', 'remove'])
const rosterTeacherViewSchema = z.enum(['list', 'new', 'edit', 'remove'])
export const studentStatusSchema = z.enum(['active', 'inactive', 'all'])
export type RosterGroupView = z.infer<typeof rosterGroupViewSchema>
export type RosterTeacherView = z.infer<typeof rosterTeacherViewSchema>
export type Tab = z.infer<typeof tabSchema>
export function today() {
  const date = new Date()
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

const damascusDay = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Damascus',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

export function attendanceToday() {
  return damascusDay.format(new Date())
}

function subscribe(callback: () => void) {
  window.addEventListener('popstate', callback)
  return () => window.removeEventListener('popstate', callback)
}
export function useQueryState() {
  const search = useSyncExternalStore(subscribe, () => window.location.search)
  const query = sanitizedSearch(search)
  const explicitTab = tabSchema.safeParse(query.get('tab')).data
  const explicitDate = z.iso.date().safeParse(query.get('date')).data
  const view =
    z
      .enum([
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
        'student',
        'memorization',
        'record-pages',
        'profile',
        'history',
        'telegram',
        'messages',
        'changes',
      ])
      .safeParse(query.get('view')).data ?? 'notebook'
  return {
    page: z.enum(['home', 'app']).safeParse(query.get('page')).data ?? 'home',
    view: view === 'notebook' && query.get('tab') === 'history' ? 'history' : view,
    messagePeer: query.get('messagePeer') ?? '',
    messageView: query.get('messageView') === 'new' ? 'new' : '',
    settingsSection: settingsSectionSchema.parse(query.get('settingsSection')),
    settingsHub: isSettingsHub(query),
    settingsSearch: query.get('settingsSearch') ?? '',
    pointsAction: z.literal('add').safeParse(query.get('pointsAction')).data ?? '',
    pointsView:
      z.enum(['pages', 'manual', 'cst']).safeParse(query.get('pointsView')).data ?? 'pages',
    rosterView: z.enum(['list', 'groups']).safeParse(query.get('rosterView')).data ?? 'list',
    rosterGroup: z.uuid().safeParse(query.get('rosterGroup')).data ?? '',
    rosterGroupView: rosterGroupViewSchema.safeParse(query.get('rosterGroupView')).data ?? 'list',
    rosterTeacher: z.uuid().safeParse(query.get('rosterTeacher')).data ?? '',
    rosterTeacherView:
      rosterTeacherViewSchema.safeParse(query.get('rosterTeacherView')).data ?? 'list',
    rosterStudentStatus:
      studentStatusSchema.safeParse(query.get('rosterStudentStatus')).data ?? 'active',
    tab: view === 'add-attendance-student' ? 'attendance' : (explicitTab ?? 'dashboard'),
    explicitTab,
    date: explicitDate ?? attendanceToday(),
    explicitDate,
    recordingDay: z.iso.date().safeParse(query.get('recordingDay')).data ?? '',
    from: z.iso.date().safeParse(query.get('from')).data ?? today().slice(0, 7) + '-01',
    to: z.iso.date().safeParse(query.get('to')).data ?? today(),
    q: query.get('q') ?? '',
    adminStudentSearch: query.get('adminStudentSearch') ?? '',
    qrScope: z
      .enum(['all', 'group', 'course', 'selection'])
      .catch('all')
      .parse(query.get('qrScope')),
    qrGroup: query.get('qrGroup') ?? '',
    qrCourse: z.uuid().safeParse(query.get('qrCourse')).data ?? '',
    qrCourseStudents: z
      .enum(['active', 'enrolled'])
      .catch('active')
      .parse(query.get('qrCourseStudents')),
    qrIncludeInactive: query.get('qrIncludeInactive') === '1',
    qrMissingCard: query.get('qrMissingCard') === '1',
    group: query.get('group') ?? '',
    student: query.get('student') ?? '',
    studentScope: z.enum(['all', 'inactive']).safeParse(query.get('studentScope')).data ?? '',
    studentStatus: studentStatusSchema.safeParse(query.get('studentStatus')).data ?? 'active',
    inviteMessage: z.uuid().safeParse(query.get('inviteMessage')).data ?? '',
    account: z.string().min(1).max(256).safeParse(query.get('account')).data ?? '',
    courseParam: query.get('course'),
    course: z.uuid().safeParse(query.get('course')).data ?? '',
    courseScope:
      z.union([z.uuid(), z.literal('none'), z.literal('all')]).safeParse(query.get('course'))
        .data ?? '',
    courseView:
      z
        .enum([
          'create',
          'edit',
          'students',
          'groups',
          'group-assignments',
          'points',
          'grades',
          'history',
          'memorization',
        ])
        .transform((view) => (view === 'grades' ? 'points' : view))
        .safeParse(query.get('courseView')).data ?? '',
    studentMode:
      z.enum(['all', 'groups', 'books']).safeParse(query.get('studentMode')).data ?? 'all',
    all: query.get('all') === '1',
    missingScores: query.get('missing') === '1',
    attendanceRecords:
      z.enum(['all', 'with', 'without']).safeParse(query.get('attendanceRecords')).data ??
      (query.get('unmarked') === '1' ? 'without' : 'all'),
    before:
      z
        .string()
        .regex(/^[1-9]\d{0,18}$/)
        .safeParse(query.get('before')).data ?? '',
  }
}
const allowedKeys = new Set([...appViewQueryKeys, 'inviteMessage', 'login', 'dawnPeriod'])
const dawnPeriodSchema = z.union([z.literal('all'), z.string().regex(/^[1-9]\d{0,5}$/)])
const messageKeys = new Set(['page', 'view', 'login', 'messagePeer', 'messageView', 'q'])

export const messagesInbox = { view: 'messages', messagePeer: '', messageView: '', q: '' }

function sanitizeMessageNavigation(query: URLSearchParams) {
  if (query.get('view') === 'messages') {
    for (const key of [...query.keys()]) if (!messageKeys.has(key)) query.delete(key)
    const peer = z.uuid().safeParse(query.get('messagePeer')).data
    if (peer) {
      query.set('messagePeer', peer.toLowerCase())
      query.delete('messageView')
      query.delete('q')
      return
    }
    query.delete('messagePeer')
    if (query.get('messageView') === 'new') return
    query.delete('q')
  }
  query.delete('messagePeer')
  query.delete('messageView')
}

export function useDawnPeriod() {
  const search = useSyncExternalStore(subscribe, () => window.location.search)
  const value = sanitizedSearch(search).get('dawnPeriod')
  const period = value === 'all' ? 0 : Number(value ?? 1)
  function selectPeriod(next: number) {
    setQuery({ dawnPeriod: next === 1 ? '' : next === 0 ? 'all' : String(next) })
  }
  return [period, selectPeriod] as const
}

export function sanitizedSearch(search: string) {
  const query = new URLSearchParams(search)
  for (const key of [...query.keys()]) if (!allowedKeys.has(key)) query.delete(key)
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
  clearSettingsSearchOutsideHub(query)
  if (!['username', 'phone'].includes(query.get('login') ?? '')) query.delete('login')
  if (query.get('tab') === 'notes') {
    query.set('tab', 'attendance')
    for (const key of ['from', 'to', 'student', 'q', 'group']) query.delete(key)
  }
  const tables = query.get('tables')
  if (tables && tables.length <= maxTableStateLength && isLegacyTableState(tables))
    query.set('tables', encodeTableState(tables))
  return query
}

function isSettingsHub(query: URLSearchParams) {
  return (
    query.get('view') === 'settings' &&
    query.get('settingsSection') === 'hub' &&
    query.get('rosterTeacherView') !== 'new' &&
    !query.get('account') &&
    !query.get('student')
  )
}

function clearSettingsSearchOutsideHub(query: URLSearchParams) {
  if (!isSettingsHub(query)) query.delete('settingsSearch')
}

const settingsDestinations = {
  hub: { view: 'settings', settingsSection: 'hub' },
  students: { view: 'settings', settingsSection: 'students' },
  teachers: { view: 'settings', settingsSection: 'teachers' },
  'qr-cards': { view: 'settings', settingsSection: 'qr-cards' },
  courses: { view: 'courses' },
  history: { view: 'history', tab: '' },
  telegram: { view: 'telegram' },
  groups: { view: 'courses', settingsSection: 'hub', courseView: 'groups' },
  'add-student': { view: 'add-student', settingsSection: 'hub' },
  'add-teacher': { view: 'settings', settingsSection: 'hub', rosterTeacherView: 'new' },
  'create-course': { view: 'courses', settingsSection: 'hub', courseView: 'create' },
  'edit-course': { view: 'courses', settingsSection: 'hub', courseView: 'edit' },
  'manage-students': { view: 'courses', settingsSection: 'hub', courseView: 'students' },
  'course-points': { view: 'courses', settingsSection: 'hub', courseView: 'points' },
}

export function settingsDestination(
  destination: keyof typeof settingsDestinations,
  courseId?: string,
): Record<string, string> {
  return {
    settingsSection: '',
    courseView: '',
    rosterTeacher: '',
    rosterTeacherView: '',
    rosterGroup: '',
    rosterGroupView: '',
    student: '',
    account: '',
    q: '',
    group: '',
    studentMode: '',
    missing: '',
    unmarked: '',
    attendanceRecords: '',
    before: '',
    ...settingsDestinations[destination],
    ...(courseId === undefined ? {} : { course: courseId }),
  }
}

function publicHash(hash: string) {
  const value = hash.startsWith('#') ? hash.slice(1) : hash
  if (!value || new URLSearchParams(value).has('access')) return ''
  return `#${value}`
}

export function viewLinkFrom(url: URL) {
  const search = sanitizedSearch(url.search).toString()
  return `${url.origin}${url.pathname}${search ? `?${search}` : ''}${publicHash(url.hash)}`
}

export function currentViewLink() {
  return viewLinkFrom(new URL(window.location.href))
}

export function queryHref(values: Record<string, string>) {
  const query = sanitizedSearch(window.location.search)
  if (
    ['view', 'tab', 'course', 'courseView', 'student', 'q', 'group'].some(
      (key) => key in values && (query.get(key) ?? '') !== values[key],
    )
  )
    query.delete('before')
  if (
    ['view', 'course', 'courseView'].some(
      (key) => key in values && (query.get(key) ?? '') !== values[key],
    )
  ) {
    query.delete('rosterGroup')
    query.delete('rosterGroupView')
  }
  for (const [key, value] of Object.entries(values)) {
    if (!allowedKeys.has(key)) continue
    if (value) query.set(key, value)
    else query.delete(key)
  }
  sanitizeMessageNavigation(query)
  clearSettingsSearchOutsideHub(query)
  if (query.get('settingsSection') !== 'qr-cards') {
    for (const key of [
      'qrScope',
      'qrGroup',
      'qrCourse',
      'qrCourseStudents',
      'qrIncludeInactive',
      'qrMissingCard',
    ])
      query.delete(key)
  }
  const search = query.toString()
  return window.location.pathname + (search ? `?${search}` : '')
}

function writeQuery(values: Record<string, string>, push: boolean, child = false) {
  const href = queryHref(values)
  const current = window.location.pathname + window.location.search + window.location.hash
  if (href === current) return
  const state = push
    ? child
      ? {
          workspaceChild: true,
          settingsHubChild: isSettingsHub(sanitizedSearch(window.location.search)),
        }
      : null
    : window.history.state
  window.history[push ? 'pushState' : 'replaceState'](state, '', href)
  window.dispatchEvent(new PopStateEvent('popstate'))
  if (push) window.scrollTo(0, 0)
}

export function setQuery(values: Record<string, string>, push = false) {
  writeQuery(values, push)
}

export function openChildView(values: Record<string, string>) {
  writeQuery(values, true, true)
}

export function returnToParent(fallback: Record<string, string>) {
  if (window.history.state?.workspaceChild === true) window.history.back()
  else setQuery(fallback)
}

export function backToSettings(ar: boolean) {
  return {
    label: ar ? 'العودة إلى الإعدادات' : 'Back to settings',
    onClick: () => {
      const values = settingsDestination('hub')
      if (window.history.state?.settingsHubChild === true) returnToParent(values)
      else setQuery(values)
    },
  }
}

export function courseListBack(ar: boolean, { clearStudentFilters = false } = {}) {
  if (sanitizedSearch(window.location.search).get('settingsSection') === 'hub')
    return backToSettings(ar)
  return {
    label: ar ? 'كل الدورات' : 'All courses',
    onClick: () =>
      setQuery(
        {
          view: 'courses',
          courseView: '',
          course: '',
          q: '',
          ...(clearStudentFilters ? { group: '', student: '' } : {}),
        },
        true,
      ),
  }
}

export function navigatePage(page: 'home' | 'app') {
  window.history.pushState(null, '', window.location.pathname + (page === 'app' ? '?page=app' : ''))
  window.dispatchEvent(new PopStateEvent('popstate'))
  window.scrollTo(0, 0)
}

const coursePreferenceKey = (accountId: string) => `halaqa-course:${accountId}`

function readCoursePreference(accountId: string) {
  try {
    const stored = localStorage.getItem(coursePreferenceKey(accountId))
    return stored === null ? '' : (z.uuid().safeParse(JSON.parse(stored)).data ?? '')
  } catch {
    return ''
  }
}

function saveCoursePreference(accountId: string, course: string) {
  try {
    localStorage.setItem(coursePreferenceKey(accountId), JSON.stringify(course))
  } catch {
    // The URL remains usable when preference storage is unavailable.
  }
}

export type InvitedCoursePreference = { courseId: string; clear: () => void }

export function useCoursePreference(
  accountId: string | undefined,
  { loaded, defaultsReady }: { loaded: boolean; defaultsReady: boolean },
  courses: { id: string; open: boolean; globalDefault?: boolean; pointsEnabled?: boolean }[],
  {
    view,
    course,
    courseScope,
    courseParam,
  }: Pick<ReturnType<typeof useQueryState>, 'view' | 'course' | 'courseScope' | 'courseParam'>,
  invitation?: InvitedCoursePreference & { confirmed: boolean },
) {
  const [savedCourse, setSavedCourse] = useState(() =>
    accountId ? readCoursePreference(accountId) : '',
  )
  const waitingForInvitationCourse = !!invitation && (!loaded || !defaultsReady)
  const invitedCourse =
    invitation?.confirmed && !waitingForInvitationCourse
      ? (courses.find((entry) => entry.open && entry.id === invitation.courseId)?.id ?? '')
      : ''
  const personalDefault =
    invitedCourse || (courses.some((entry) => entry.id === savedCourse) ? savedCourse : '')
  const globalDefault = courses.find((entry) => entry.open && entry.globalDefault)?.id ?? ''
  // Cached views can render immediately, but the URL must wait for the confirmed global choice.
  const defaultCourse = personalDefault || (defaultsReady ? globalDefault : '')
  const pointsCourse =
    view === 'points' && courseScope !== 'all'
      ? ((
          courses.find((entry) => entry.id === course) ??
          courses.find((entry) => entry.open && entry.pointsEnabled !== false)
        )?.id ?? '')
      : ''
  useEffect(() => {
    if (loaded && view === 'points' && courseScope !== 'all' && pointsCourse !== courseScope)
      setQuery({ course: pointsCourse })
  }, [loaded, view, courseScope, pointsCourse])
  const implicit = !!accountId && view === 'notebook' && courseParam === null
  const applyDefault = loaded && implicit && !!defaultCourse && !waitingForInvitationCourse
  const invalidCourse =
    loaded &&
    defaultsReady &&
    !!accountId &&
    view !== 'points' &&
    !!courseParam &&
    courseScope !== 'all' &&
    courseScope !== 'none' &&
    !courses.some((entry) => entry.id === course)
  const clearInvitation = invitation?.clear
  useEffect(() => {
    if (clearInvitation && !waitingForInvitationCourse) {
      if (invitedCourse && accountId) {
        saveCoursePreference(accountId, invitedCourse)
        // oxlint-disable-next-line react/set-state-in-effect
        setSavedCourse(invitedCourse)
      }
      clearInvitation()
    }
    if (applyDefault) setQuery({ course: defaultCourse })
    else if (invalidCourse) setQuery({ course: 'none' })
  }, [
    accountId,
    applyDefault,
    clearInvitation,
    defaultCourse,
    invalidCourse,
    invitedCourse,
    waitingForInvitationCourse,
  ])
  function chooseDefault(course: string) {
    if (accountId) saveCoursePreference(accountId, course)
    setSavedCourse(course)
    const scope = course || (defaultsReady ? globalDefault || 'none' : '')
    if (view === 'notebook' && courseParam !== scope) setQuery({ course: scope, student: '' }, true)
  }
  return {
    ready:
      !waitingForInvitationCourse &&
      !applyDefault &&
      !invalidCourse &&
      (!implicit || !!personalDefault || defaultsReady),
    entryCourse: implicit ? personalDefault || globalDefault : '',
    defaultCourse,
    personalDefault,
    chooseDefault,
    pointsCourse,
  }
}

export function notebookDestination(
  tab: Tab,
  defaultCourse: string | undefined,
  values: Record<string, string> = {},
) {
  return {
    ...values,
    view: 'notebook',
    tab,
    settingsSection: '',
    course: defaultCourse === undefined ? '' : defaultCourse || 'none',
  }
}

export function navigateNotebook(
  tab: Tab,
  defaultCourse: string | undefined,
  values?: Record<string, string>,
) {
  setQuery(notebookDestination(tab, defaultCourse, values), true)
}

const tableStateSchema = z.object({
  sorting: z.array(z.object({ id: z.string().max(100), desc: z.boolean() })).max(30),
  filters: z.array(z.object({ id: z.string().max(100), value: z.string().max(200) })).max(30),
})
type TableState = z.infer<typeof tableStateSchema>
const emptyTableState: TableState = { sorting: [], filters: [] }
const maxTableStateLength = 10000

function isLegacyTableState(value: string) {
  return value.trimStart().startsWith('{')
}

function encodeTableState(json: string) {
  // Some share targets decode URL escapes before detecting links in pasted text.
  const bytes = Array.from(new TextEncoder().encode(json), (byte) => String.fromCharCode(byte))
  return btoa(bytes.join('')).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

function readTableStates(search: string) {
  const raw = new URLSearchParams(search).get('tables')
  // UTF-8 can use three bytes per UTF-16 code unit, then Base64 uses four characters per three bytes.
  if (!raw || raw.length > maxTableStateLength * 4) return {}
  try {
    const json = isLegacyTableState(raw)
      ? raw
      : new TextDecoder('utf-8', { fatal: true }).decode(
          Uint8Array.from(atob(raw.replaceAll('-', '+').replaceAll('_', '/')), (byte) =>
            byte.charCodeAt(0),
          ),
        )
    if (json.length > maxTableStateLength) return {}
    return z.record(z.string().max(100), tableStateSchema).safeParse(JSON.parse(json)).data ?? {}
  } catch {
    return {}
  }
}
export function useTableQuery(id: string) {
  const search = useSyncExternalStore(subscribe, () => window.location.search)
  return readTableStates(search)[id] ?? emptyTableState
}
export function setTableQuery(id: string, state: TableState) {
  const states = readTableStates(window.location.search)
  if (!state.sorting.length && !state.filters.length) delete states[id]
  else states[id] = state
  setQuery({ tables: Object.keys(states).length ? encodeTableState(JSON.stringify(states)) : '' })
}
