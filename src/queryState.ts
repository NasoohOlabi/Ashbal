import { useEffect, useState, useSyncExternalStore } from 'react'
import { z } from 'zod'
import { appViewQueryKeys } from './appViewQueryKeys'
import { telegramConversationIdSchema } from '../shared/telegram-conversations'

export const memoViewSchema = z.enum(['surahs', 'pages', 'map'])
const tabSchema = z.enum(['dashboard', 'attendance', 'roster', 'summary'])
const settingsSectionSchema = z
  .enum(['hub', 'students', 'teachers', 'teacher-invites', 'student-trash', 'qr-cards'])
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
  const search = useSyncExternalStore(subscribe, workspaceSearch)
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
      .safeParse(query.get('view')).data ?? 'notebook'
  return {
    page: z.enum(['home', 'app']).safeParse(query.get('page')).data ?? 'home',
    view: view === 'notebook' && query.get('tab') === 'history' ? 'history' : view,
    messagePeer: query.get('messagePeer') ?? '',
    messageView:
      z.enum(['new', 'whatsapp']).safeParse(query.get('messageView') ?? undefined).data ?? '',
    waPage: waPages.safeParse(query.get('waPage')).data ?? '',
    waStudent: z.uuid().safeParse(query.get('waStudent')).data ?? '',
    waCourse: z.uuid().safeParse(query.get('waCourse')).data ?? '',
    waDate: z.iso.date().safeParse(query.get('waDate')).data ?? '',
    waTask: query.get('waTask') ?? '',
    telegramConversation: query.get('telegramConversation') ?? '',
    settingsSection: settingsSectionSchema.parse(query.get('settingsSection')),
    settingsHub: isSettingsHub(query),
    settingsSearch: query.get('settingsSearch') ?? '',
    pointsAction: z.literal('add').safeParse(query.get('pointsAction')).data ?? '',
    pointsView:
      z.enum(['pages', 'manual', 'cst', 'homework']).safeParse(query.get('pointsView')).data ??
      'pages',
    homeworkView: z
      .enum(['day', 'summary', 'reviews', 'standings', 'programs'])
      .catch('day')
      .parse(query.get('homeworkView')),
    homeworkAssignment: z.uuid().safeParse(query.get('homeworkAssignment')).data ?? '',
    homeworkOccurrence: z.uuid().safeParse(query.get('homeworkOccurrence')).data ?? '',
    homeworkDate: z.iso.date().safeParse(query.get('homeworkDate')).data ?? '',
    homeworkFrom: z.iso.date().safeParse(query.get('homeworkFrom')).data ?? '',
    homeworkGroup: z.uuid().safeParse(query.get('homeworkGroup')).data ?? '',
    homeworkFilter: z
      .enum(['all', 'unread', 'outstanding'])
      .catch('outstanding')
      .parse(query.get('homeworkFilter')),
    homeworkMetric: z
      .enum(['all', 'pages', 'assessments', 'manual', 'homework'])
      .catch('all')
      .parse(query.get('homeworkMetric')),
    homeworkRange: z
      .enum(['all', 'week', 'month', 'custom'])
      .catch('all')
      .parse(query.get('homeworkRange')),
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
      .catch('selection')
      .parse(query.get('qrScope')),
    qrGroup: query.get('qrGroup') ?? '',
    qrCourse: z.uuid().safeParse(query.get('qrCourse')).data ?? '',
    qrCourseStudents: z
      .enum(['active', 'enrolled'])
      .catch('active')
      .parse(query.get('qrCourseStudents')),
    qrIncludeInactive: query.get('qrIncludeInactive') === '1',
    qrCardFilter: z
      .enum(['unprinted', 'printed', 'all'])
      .catch('unprinted')
      .parse(query.get('qrCardFilter')),
    qrAttended: query.get('qrAttended') !== '0',
    group: query.get('group') ?? '',
    student: query.get('student') ?? '',
    studentScope: z.enum(['all', 'inactive']).safeParse(query.get('studentScope')).data ?? '',
    memoView: memoViewSchema.safeParse(query.get('memoView')).data,
    memoPage: z.coerce.number().int().min(1).max(604).safeParse(query.get('memoPage')).data,
    memoScope: z.uuid().safeParse(query.get('memoScope')).data ?? '',
    memoSearch: query.get('memoSearch') ?? '',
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
          'whatsapp',
          'whatsapp-groups',
          'whatsapp-diff',
          'whatsapp-invites',

          'points',
          'grades',
          'history',
          'memorization',
        ])
        .transform((view) => (view === 'grades' ? 'points' : view))
        .safeParse(query.get('courseView')).data ??
      (query.get('view') === 'add-student' &&
      query.has('course') &&
      !query.has('settingsSection') &&
      !query.has('tab')
        ? 'students'
        : ''),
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
    historyEnd: z.coerce.number().int().positive().safeParse(query.get('historyEnd')).data,
  }
}
const allowedKeys = new Set([...appViewQueryKeys, 'inviteMessage', 'login', 'dawnPeriod'])
const dawnPeriodSchema = z.union([z.literal('all'), z.string().regex(/^[1-9]\d{0,5}$/)])
const waKeys = ['waPage', 'waTask', 'waStudent', 'waCourse', 'waDate']
const waPages = z.enum([
  'new',
  'contact',
  'absences',
  'history',
  'tasks',
  'announcement',
  'community',
  'conversations',
])
const messageKeys = new Set(['page', 'view', 'login', 'messagePeer', 'messageView', 'q'])

export const messagesInbox = { view: 'messages', messagePeer: '', messageView: '', q: '' }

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
      if (!z.uuid().safeParse(query.get(key)).success) query.delete(key)
    if (!waPages.safeParse(query.get('waPage')).success) query.delete('waPage')
    if (!z.iso.date().safeParse(query.get('waDate')).success) query.delete('waDate')
    if (
      !z
        .union([z.iso.date(), z.enum(['general', 'invite', 'announcement'])])
        .safeParse(query.get('waTask')).success
    )
      query.delete('waTask')
    return
  }
  for (const key of waKeys) query.delete(key)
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
  const search = useSyncExternalStore(subscribe, workspaceSearch)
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
  if (query.get('view') !== 'homework')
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

// A direct link has no visited parent. Use its explicit context to build one.
function workspaceParent(query: URLSearchParams): URLSearchParams | undefined {
  const view = query.get('view') ?? 'notebook'
  const tab = query.get('tab')
  const section = query.get('settingsSection')
  const courseView = query.get('courseView')
  const fromHub = section === 'hub'
  function parent(values: Record<string, string>) {
    const next = new URLSearchParams(query)
    next.delete('historyEnd')
    for (const [key, value] of Object.entries(values)) {
      if (value) next.set(key, value)
      else next.delete(key)
    }
    return sanitizedSearch(next.toString())
  }
  const notebook = (tab = '') =>
    parent({
      view: 'notebook',
      tab,
      student: '',
      courseView: '',
      settingsSection: '',
      pointsView: '',
      pointsAction: '',
      q: '',
      before: '',
    })
  const settings = (settingsSection = 'hub') =>
    parent({
      view: 'settings',
      settingsSection,
      student: '',
      account: '',
      inviteMessage: '',
      rosterTeacher: '',
      rosterTeacherView: '',
      rosterGroup: '',
      rosterGroupView: '',
      courseView: '',
      before: '',
    })
  switch (view) {
    case 'notebook':
      if (tab === 'history') return settings()
      if (tab === 'summary') return notebook('attendance')
      return tab === 'attendance' || tab === 'roster' ? notebook() : undefined
    case 'settings':
    case 'administration': {
      if (isSettingsHub(query)) return notebook()
      if (query.has('student') || query.has('account') || section === 'student-trash')
        return settings('students')
      const teacherView = query.get('rosterTeacherView')
      if (section === 'teachers' && teacherView === 'remove')
        return parent({ rosterTeacherView: 'edit' })
      if (
        section === 'teacher-invites' ||
        (section === 'teachers' && teacherView && teacherView !== 'list')
      )
        return settings('teachers')
      return settings()
    }
    case 'courses': {
      const groupView = query.get('rosterGroupView')
      if (courseView === 'group-assignments') return parent({ courseView: 'groups' })
      if (courseView === 'groups' && groupView && groupView !== 'list') {
        return ['teacher', 'transfer', 'remove'].includes(groupView)
          ? parent({ rosterGroupView: 'group' })
          : parent({ rosterGroupView: '', rosterGroup: '' })
      }
      return courseView && !fromHub
        ? parent({ courseView: '', course: '', student: '', q: '', group: '', before: '' })
        : settings()
    }
    case 'student':
      return courseView === 'students' || courseView === 'points' || courseView === 'grades'
        ? parent({ view: 'courses', student: '' })
        : parent({ view: 'notebook', tab: tab || 'roster', student: '' })
    case 'edit-student':
      return parent({ view: 'student' })
    case 'memorization':
      return courseView === 'memorization'
        ? parent({ view: 'courses', student: '' })
        : parent({ view: 'student' })
    case 'record-pages':
      return parent({ view: 'memorization' })
    case 'add-student':
      if (courseView === 'students' && query.has('course')) return parent({ view: 'courses' })
      if (section === 'students' || fromHub) return settings(section)
      return parent({ view: 'notebook', student: '' })
    case 'qr-scanner':
    case 'add-attendance-student':
      return parent({ view: 'notebook', tab: 'attendance', student: '' })
    case 'points':
      return query.get('pointsAction') === 'add' ? parent({ pointsAction: '' }) : notebook()
    case 'homework':
      return query.has('homeworkOccurrence') ? parent({ homeworkOccurrence: '' }) : notebook()
    case 'messages':
      if (query.has('waPage')) return parent({ waPage: '', waStudent: '', waTask: '' })
      return query.has('messagePeer') || query.has('messageView')
        ? parent(messagesInbox)
        : notebook()
    case 'history':
      return settings()
    case 'telegram':
      return query.has('telegramConversation') ? parent({ telegramConversation: '' }) : settings()
    case 'invitation-message':
      return settings('students')
    case 'profile':
    case 'changes':
      return notebook(tab ?? '')
    default:
      return undefined
  }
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
  'whatsapp-groups': { view: 'courses', settingsSection: 'hub', courseView: 'whatsapp-groups' },
  'whatsapp-diff': { view: 'courses', settingsSection: 'hub', courseView: 'whatsapp-diff' },
  'whatsapp-invites': { view: 'courses', settingsSection: 'hub', courseView: 'whatsapp-invites' },
  whatsapp: { view: 'courses', settingsSection: 'hub', courseView: 'whatsapp' },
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
    ...(destination === 'qr-cards' && courseId ? { qrCourse: courseId } : {}),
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
  ) {
    query.delete('before')
    query.delete('historyEnd')
  }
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
      'qrCardFilter',
      'qrAttended',
    ])
      query.delete(key)
  }
  const search = query.toString()
  return window.location.pathname + (search ? `?${search}` : '')
}

function workspaceChain(query: URLSearchParams) {
  const chain = [query]
  for (let parent = workspaceParent(query); parent; parent = workspaceParent(parent))
    chain.unshift(parent)
  return chain
}

function workspaceDepth(): number | undefined {
  return window.history.state?.workspaceDepth
}

function writeWorkspaceEntry(query: URLSearchParams, depth: number, push: boolean) {
  const href = window.location.pathname + '?' + query.toString()
  window.history[push ? 'pushState' : 'replaceState']({ workspaceDepth: depth }, '', href)
}

export function initializeWorkspaceHistory() {
  const query = sanitizedSearch(window.location.search)
  if (query.get('page') !== 'app' || workspaceDepth() !== undefined) return
  const fragment = window.location.hash
  workspaceChain(query).forEach((entry, depth, chain) => {
    // Keep an ordinary fragment on the linked destination only.
    const href = window.location.pathname + '?' + entry.toString()
    const hash = depth === chain.length - 1 ? fragment : ''
    window.history[depth ? 'pushState' : 'replaceState']({ workspaceDepth: depth }, '', href + hash)
  })
}

function publishNavigation(scroll: boolean) {
  window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }))
  if (scroll) window.scrollTo(0, 0)
}

export function setQuery(values: Record<string, string>) {
  const href = queryHref(values)
  const current = window.location.pathname + window.location.search + window.location.hash
  if (href === current) return
  window.history.replaceState(window.history.state, '', href)
  publishNavigation(false)
}

function destinationQuery(values: Record<string, string>) {
  return sanitizedSearch(new URL(queryHref(values), window.location.href).search)
}

export function openChildView(values: Record<string, string>) {
  if (sectionTraversal || queryHref(values) === window.location.pathname + window.location.search)
    return
  const destination = destinationQuery(values)
  initializeWorkspaceHistory()
  writeWorkspaceEntry(destination, (workspaceDepth() ?? 0) + 1, true)
  publishNavigation(true)
}

// A render between history.go and popstate must not request the intermediate
// ancestor's data (for example Home before its default course was loaded).
let sectionTraversal: string | undefined
function workspaceSearch() {
  return sectionTraversal ?? window.location.search
}
let queuedTab: (() => void) | undefined

// History traversal is asynchronous. Notify that the new branch is ready after
// writing it, including when a native popstate already notified subscribers.
function afterWorkspaceTraversal(steps: number, write: () => void) {
  if (sectionTraversal) return
  if (!steps) {
    write()
    publishNavigation(true)
    return
  }
  sectionTraversal = window.location.search
  const finish = (event: PopStateEvent) => {
    if (!event.isTrusted) return
    window.removeEventListener('popstate', finish, true)
    sectionTraversal = undefined
    write()
    publishNavigation(true)
    const queued = queuedTab
    queuedTab = undefined
    queued?.()
  }
  window.addEventListener('popstate', finish, true)
  window.history.go(-steps)
}

export function navigateWorkspaceTab(values: Record<string, string>, reload = false) {
  if (sectionTraversal) {
    queuedTab = () =>
      navigateWorkspaceTab(
        values.view === 'notebook' && values.tab === 'attendance'
          ? { ...values, date: '' }
          : values,
        reload,
      )
    return
  }
  if (queryHref(values) === window.location.pathname + window.location.search) return
  const destination = destinationQuery(values)
  initializeWorkspaceHistory()
  const depth = workspaceDepth() ?? 0
  const chain = workspaceChain(destination)
  if (depth === 1 && chain.length === 2) {
    writeWorkspaceEntry(destination, 1, false)
    if (reload) window.location.reload()
    else publishNavigation(true)
    return
  }
  afterWorkspaceTraversal(depth, () => {
    if (chain.length === 1) writeWorkspaceEntry(destination, 0, false)
    else chain.slice(1).forEach((entry, index) => writeWorkspaceEntry(entry, index + 1, true))
    if (reload) window.location.reload()
  })
}

export function replaceWorkspaceView(values: Record<string, string>, levels = 0) {
  const destination = destinationQuery(values)
  const depth = workspaceDepth() ?? 0
  const steps = Math.min(levels, depth)
  afterWorkspaceTraversal(steps, () => writeWorkspaceEntry(destination, depth - steps, false))
}

export function returnToParent(fallback: Record<string, string>, levels = 1) {
  if (sectionTraversal) return
  initializeWorkspaceHistory()
  const depth = workspaceDepth() ?? 0
  if (depth) window.history.go(-Math.min(depth, levels))
  else setQuery(fallback)
}

export function backToSettings(ar: boolean) {
  return {
    label: ar ? 'العودة إلى الإعدادات' : 'Back to settings',
    onClick: () => returnToParent(settingsDestination('hub')),
  }
}

export function courseListBack(ar: boolean, { clearStudentFilters = false } = {}) {
  if (sanitizedSearch(window.location.search).get('settingsSection') === 'hub')
    return backToSettings(ar)
  return {
    label: ar ? 'كل الدورات' : 'All courses',
    onClick: () =>
      returnToParent({
        view: 'courses',
        courseView: '',
        course: '',
        q: '',
        ...(clearStudentFilters ? { group: '', student: '' } : {}),
      }),
  }
}

export function navigatePage(page: 'home' | 'app') {
  window.history.pushState(
    page === 'app' ? { workspaceDepth: 0 } : null,
    '',
    window.location.pathname + (page === 'app' ? '?page=app' : ''),
  )
  publishNavigation(true)
}

const coursePreferenceKey = (accountId: string) => `halaqa-course:${accountId}`

export function readCoursePreference(accountId: string) {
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
    if (view === 'notebook' && courseParam !== scope) setQuery({ course: scope, student: '' })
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
  navigateWorkspaceTab(notebookDestination(tab, defaultCourse, values))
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
  const search = useSyncExternalStore(subscribe, workspaceSearch)
  return readTableStates(search)[id] ?? emptyTableState
}
export function setTableQuery(id: string, state: TableState) {
  const states = readTableStates(window.location.search)
  if (!state.sorting.length && !state.filters.length) delete states[id]
  else states[id] = state
  setQuery({ tables: Object.keys(states).length ? encodeTableState(JSON.stringify(states)) : '' })
}
