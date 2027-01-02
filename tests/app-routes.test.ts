import { describe, expect, test, vi } from 'vitest-runner'
import {
  formatRoute,
  isSameDestination,
  navigateRoute,
  parseAppRoute,
  parseRoute,
  routeHref,
  routeToParams,
  type AppRoute,
  type AppRouteView,
  type RouteHref,
} from '../src/navigation'
import { appViewQueryKeys } from '../src/appViewQueryKeys'
import { sanitizedSearch } from '../src/queryState'

const COURSE_ID = '40000000-0000-4000-8000-000000000001'
const COURSE_ID_2 = '40000000-0000-4000-8000-000000000002'
const ASSIGNMENT_ID = '50000000-0000-4000-8000-000000000001'
const OCCURRENCE_ID = '50000000-0000-4000-8000-000000000002'
const GROUP_ID = '60000000-0000-4000-8000-000000000001'
const TEACHER_ID = '70000000-0000-4000-8000-000000000001'
const PEER_ID = '80000000-0000-4000-8000-000000000001'
const STUDENT_UUID = '90000000-0000-4000-8000-000000000001'
const INVITE_ID = 'a0000000-0000-4000-8000-000000000001'
const TELEGRAM_CONVERSATION_ID = 'a'.repeat(64)

describe('AppRoute round-trip coverage for every workspace view', () => {
  const canonicalByView: Record<AppRouteView, AppRoute> = {
    home: { view: 'home', dawnPeriod: '3', login: 'phone' },
    notebook: {
      view: 'notebook',
      tab: 'attendance',
      course: COURSE_ID,
      date: '2026-12-30',
      from: '2026-12-01',
      to: '2026-12-30',
      recordingDay: '2026-12-29',
      q: 'أحمد',
      group: 'Morning',
      student: 'student-1',
      studentScope: 'all',
      rosterView: 'groups',
      rosterStudentStatus: 'inactive',
      all: true,
      attendanceRecords: 'without',
    },
    courses: {
      view: 'courses',
      course: COURSE_ID,
      courseView: 'groups',
      settingsSection: 'hub',
      rosterGroup: GROUP_ID,
      rosterGroupView: 'teacher',
      studentMode: 'groups',
      missing: true,
      student: 'student-1',
      group: 'Morning',
      q: 'فجر',
      before: '12345',
      historyEnd: 200,
    },
    points: {
      view: 'points',
      pointsView: 'pages',
      pointsAction: 'add',
      course: COURSE_ID,
      studentScope: 'all',
      date: '2026-12-30',
    },
    homework: {
      view: 'homework',
      homeworkView: 'standings',
      course: COURSE_ID,
      student: 'student-1',
      homeworkAssignment: ASSIGNMENT_ID,
      homeworkOccurrence: OCCURRENCE_ID,
      homeworkDate: '2026-12-30',
      homeworkFrom: '2026-12-01',
      homeworkGroup: GROUP_ID,
      homeworkType: 'changed',
      homeworkFilter: 'outstanding',
      homeworkMetric: 'pages',
      homeworkRange: 'custom',
    },
    student: {
      view: 'student',
      student: 'student-1',
      course: COURSE_ID,
      courseView: 'students',
      tab: 'roster',
      date: '2026-12-30',
      studentScope: 'inactive',
      q: 'أحمد',
      group: 'Morning',
    },
    memorization: {
      view: 'memorization',
      student: 'student-1',
      course: COURSE_ID,
      courseView: 'memorization',
      memoView: 'map',
      memoPage: 582,
      memoScope: COURSE_ID_2,
      memoSearch: 'النبأ',
    },
    'record-pages': {
      view: 'record-pages',
      student: 'student-1',
      course: COURSE_ID,
      courseView: 'memorization',
      memoView: 'surahs',
      memoPage: 604,
      memoScope: COURSE_ID_2,
      memoSearch: 'الناس',
    },
    'qr-scanner': {
      view: 'qr-scanner',
      course: COURSE_ID,
      date: '2026-12-30',
      tab: 'attendance',
    },
    settings: {
      view: 'settings',
      settingsSection: 'qr-cards',
      course: COURSE_ID,
      qrScope: 'course',
      qrGroup: 'Morning',
      qrCourse: COURSE_ID_2,
      qrCourseStudents: 'enrolled',
      qrIncludeInactive: true,
      qrCardFilter: 'printed',
      qrAttended: false,
    },
    administration: {
      view: 'administration',
      settingsSection: 'students',
      adminStudentSearch: 'طارق',
      studentStatus: 'all',
      student: 'student-1',
      account: 'auth/subject',
      course: 'none',
    },
    'add-student': {
      view: 'add-student',
      course: COURSE_ID,
      courseView: 'students',
      settingsSection: 'hub',
    },
    'add-attendance-student': {
      view: 'add-attendance-student',
      course: COURSE_ID,
      date: '2026-12-30',
    },
    'edit-student': {
      view: 'edit-student',
      student: 'student-1',
      course: COURSE_ID,
      courseView: 'students',
      tab: 'roster',
    },
    profile: {
      view: 'profile',
      tab: 'dashboard',
      course: 'all',
    },
    history: {
      view: 'history',
      course: COURSE_ID,
      student: 'student-1',
      group: 'Morning',
      q: 'correction',
      before: '987654321',
      historyEnd: 100,
    },
    telegram: {
      view: 'telegram',
      telegramConversation: TELEGRAM_CONVERSATION_ID,
    },
    messages: {
      view: 'messages',
      messageView: 'whatsapp',
      waPage: 'tasks',
      waStudent: STUDENT_UUID,
      waCourse: COURSE_ID,
      waDate: '2026-12-30',
      waTask: 'announcement',
    },
    changes: {
      view: 'changes',
      tab: 'attendance',
      course: COURSE_ID,
    },
    'invitation-message': {
      view: 'invitation-message',
      inviteMessage: INVITE_ID,
    },
  }

  for (const [viewName, route] of Object.entries(canonicalByView)) {
    test(`round-trips view=${viewName} through routeHref and parseAppRoute`, () => {
      const href = routeHref(route)
      expect(href).toBe(formatRoute(route))
      expect(parseAppRoute(href)).toEqual(route)
      expect(parseRoute(routeToParams(route))).toEqual(route)
    })
  }

  const subVariants: [string, AppRoute][] = [
    ['home bare', { view: 'home' }],
    ['home all dawn periods', { view: 'home', dawnPeriod: 'all' }],
    ['notebook dashboard minimal', { view: 'notebook', tab: 'dashboard' }],
    ['notebook summary with course=none', { view: 'notebook', tab: 'summary', course: 'none' }],
    ['courses bare', { view: 'courses' }],
    ['points manual', { view: 'points', pointsView: 'manual', course: COURSE_ID }],
    ['points cst add', { view: 'points', pointsView: 'cst', pointsAction: 'add' }],
    [
      'points homework review queue',
      {
        view: 'points',
        pointsView: 'homework',
        course: COURSE_ID,
        student: 'student-1',
        homeworkAssignment: ASSIGNMENT_ID,
        homeworkOccurrence: OCCURRENCE_ID,
        homeworkDate: '2026-12-30',
        homeworkFrom: '2026-12-20',
        homeworkGroup: GROUP_ID,
        homeworkType: 'new',
        homeworkFilter: 'unread',
        homeworkRange: 'month',
      },
    ],
    ['homework day minimal', { view: 'homework', homeworkView: 'day' }],
    ['homework programs', { view: 'homework', homeworkView: 'programs', course: COURSE_ID }],
    [
      'settings hub with search',
      { view: 'settings', settingsSection: 'hub', settingsSearch: 'qr' },
    ],
    [
      'settings hub add teacher',
      { view: 'settings', settingsSection: 'hub', rosterTeacherView: 'new' },
    ],
    [
      'settings teachers edit',
      {
        view: 'settings',
        settingsSection: 'teachers',
        rosterTeacher: TEACHER_ID,
        rosterTeacherView: 'edit',
      },
    ],
    ['settings teacher invites', { view: 'settings', settingsSection: 'teacher-invites' }],
    ['settings student trash', { view: 'settings', settingsSection: 'student-trash' }],
    ['administration hub', { view: 'administration', settingsSection: 'hub' }],
    [
      'administration hub add teacher',
      { view: 'administration', settingsSection: 'hub', rosterTeacherView: 'new' },
    ],
    [
      'administration qr-cards',
      { view: 'administration', settingsSection: 'qr-cards', qrScope: 'all' },
    ],
    ['add-student from notebook tab', { view: 'add-student', tab: 'roster' }],
    ['messages inbox', { view: 'messages' }],
    ['messages direct peer', { view: 'messages', messagePeer: PEER_ID }],
    ['contact admin', { view: 'messages', messageView: 'contact' }],
    ['guardian contact', { view: 'messages', messageView: 'contact', student: PEER_ID }],
    ['family review queue', { view: 'messages', messageView: 'review' }],
    ['review family message', { view: 'messages', messageView: 'review', messagePeer: PEER_ID }],
    ['messages new contact search', { view: 'messages', messageView: 'new', q: 'علي' }],
    ['telegram list', { view: 'telegram' }],
    ['invitation-message bare', { view: 'invitation-message' }],
  ]

  for (const [label, route] of subVariants) {
    test(`round-trips sub-variant: ${label}`, () => {
      const href = routeHref(route)
      expect(parseAppRoute(href)).toEqual(route)
    })
  }
})

describe('parseAppRoute fallbacks, sanitization, and legacy aliases', () => {
  test('defaults missing or invalid page to home and ignores invalid dawnPeriod', () => {
    expect(parseAppRoute('')).toEqual({ view: 'home' })
    expect(parseAppRoute('/')).toEqual({ view: 'home' })
    expect(parseAppRoute('/notebook/')).toEqual({ view: 'home' })
    expect(parseAppRoute('?page=invalid&dawnPeriod=0')).toEqual({ view: 'home' })
    expect(parseAppRoute('?dawnPeriod=2.5&token=secret')).toEqual({ view: 'home' })
    expect(parseAppRoute('?dawnPeriod=all')).toEqual({ view: 'home', dawnPeriod: 'all' })
    expect(parseAppRoute('?page=app&dawnPeriod=2')).toEqual({
      view: 'notebook',
      tab: 'dashboard',
    })
  })

  test('defaults missing or invalid workspace view and tab to notebook dashboard', () => {
    expect(parseAppRoute('?page=app')).toEqual({ view: 'notebook', tab: 'dashboard' })
    expect(parseAppRoute('?page=app&view=unknown&tab=bogus')).toEqual({
      view: 'notebook',
      tab: 'dashboard',
    })
  })

  test('drops malformed query params and private credentials matching queryState', () => {
    const parsed = parseAppRoute(
      '?page=app&view=notebook&tab=attendance&date=2026-99-99&course=not-a-uuid&attendanceRecords=bogus&token=secret&access=private&login=oauth',
    )
    expect(parsed).toEqual({ view: 'notebook', tab: 'attendance' })

    expect(
      parseAppRoute(
        '?page=app&view=memorization&memoPage=0&memoScope=bad&memoView=invalid&student=s1',
      ),
    ).toEqual({ view: 'memorization', student: 's1' })
    expect(parseAppRoute('?page=app&view=memorization&memoPage=605&student=s1')).toEqual({
      view: 'memorization',
      student: 's1',
    })
    expect(parseAppRoute('?page=app&view=history&before=0&historyEnd=-5&course=bad')).toEqual({
      view: 'history',
    })
    expect(parseAppRoute('?page=app&view=telegram&telegramConversation=not-64-hex')).toEqual({
      view: 'telegram',
    })
    expect(
      parseAppRoute('?page=app&view=settings&account=a&account=b&settingsSection=invalid'),
    ).toEqual({ view: 'settings', settingsSection: 'students' })
  })

  test('resolves legacy route aliases identically to src/queryState.ts', () => {
    expect(
      parseAppRoute(`?page=app&tab=notes&date=2026-11-18&course=${COURSE_ID}&q=drop&student=s1`),
    ).toEqual({
      view: 'notebook',
      tab: 'attendance',
      course: COURSE_ID,
      date: '2026-11-18',
    })
    expect(parseAppRoute('?page=app&tab=history&before=42')).toEqual({
      view: 'history',
      before: '42',
    })
    expect(
      parseAppRoute(
        `?page=app&view=homework&homeworkView=reviews&pointsAction=add&course=${COURSE_ID}&homeworkFilter=unread`,
      ),
    ).toEqual({
      view: 'points',
      pointsView: 'homework',
      course: COURSE_ID,
      homeworkFilter: 'unread',
    })
    expect(parseAppRoute(`?page=app&view=courses&course=${COURSE_ID}&courseView=grades`)).toEqual({
      view: 'courses',
      course: COURSE_ID,
      courseView: 'points',
    })
    expect(
      parseAppRoute(`?page=app&view=settings&settingsSection=groups&course=${COURSE_ID}`),
    ).toEqual({ view: 'courses' })
    expect(parseAppRoute('?page=app&view=diagnostics&account=auth/subject')).toEqual({
      view: 'settings',
      settingsSection: 'students',
    })
    expect(parseAppRoute('?page=app&view=settings&settingsSection=accounts')).toEqual({
      view: 'settings',
      settingsSection: 'students',
    })
    expect(parseAppRoute('?page=app&view=notebook&tab=attendance&unmarked=1')).toEqual({
      view: 'notebook',
      tab: 'attendance',
      attendanceRecords: 'without',
    })
    expect(parseAppRoute(`?page=app&view=add-student&course=${COURSE_ID}`)).toEqual({
      view: 'add-student',
      course: COURSE_ID,
      courseView: 'students',
    })
  })

  test('strips cross-view parameters and normalizes message sub-views', () => {
    expect(
      parseAppRoute(
        `?page=app&view=courses&homeworkAssignment=${ASSIGNMENT_ID}&memoPage=12&qrScope=all&settingsSearch=foo`,
      ),
    ).toEqual({ view: 'courses' })
    expect(
      parseAppRoute(
        `?page=app&view=messages&messagePeer=${PEER_ID.toUpperCase()}&messageView=new&q=secret`,
      ),
    ).toEqual({ view: 'messages', messagePeer: PEER_ID })
    expect(
      parseAppRoute(
        '?page=app&view=messages&messageView=whatsapp&waPage=new&q=private&waStudent=invalid&waTask=invalid&phone=555&text=test',
      ),
    ).toEqual({ view: 'messages', messageView: 'whatsapp', waPage: 'new' })
    expect(
      parseAppRoute('?page=app&view=settings&settingsSection=hub&account=auth/1&settingsSearch=x'),
    ).toEqual({ view: 'settings', settingsSection: 'students', account: 'auth/1' })
  })

  test('accepts full URLs, paths with hashes, and URLSearchParams', () => {
    expect(
      parseAppRoute(
        `https://ashbal.example/notebook/?page=app&view=courses&course=${COURSE_ID}#section`,
      ),
    ).toEqual({ view: 'courses', course: COURSE_ID })
    expect(
      parseAppRoute(new URLSearchParams({ page: 'app', view: 'profile', tab: 'roster' })),
    ).toEqual({ view: 'profile', tab: 'roster' })
  })

  test('routeHref uses deterministic appViewQueryKeys order and sanitizes baseSearch', () => {
    const legacyTables = { courses: { sorting: [], filters: [{ id: 'name', value: 'حلقة' }] } }
    const baseSearch = `?page=app&view=homework&homeworkAssignment=${ASSIGNMENT_ID}&login=username&token=secret&tables=${encodeURIComponent(JSON.stringify(legacyTables))}`

    const href = routeHref(
      { view: 'courses', course: COURSE_ID, courseView: 'students' },
      baseSearch,
    )
    const params = new URLSearchParams(href)
    expect(params.has('homeworkAssignment')).toBe(false)
    expect(params.has('token')).toBe(false)
    expect(params.get('login')).toBe('username')
    expect(params.get('tables')).toBeTruthy()
    expect(sanitizedSearch(href).toString()).toBe(params.toString())

    const orderedKeys = [...params.keys()]
    const keyPositions = orderedKeys.map((key) => {
      const idx = appViewQueryKeys.indexOf(key)
      return idx === -1 ? appViewQueryKeys.length + 1 : idx
    })
    expect(keyPositions).toEqual([...keyPositions].sort((a, b) => a - b))

    // Messages and Home never retain table state from baseSearch.
    expect(new URLSearchParams(routeHref({ view: 'messages' }, baseSearch)).has('tables')).toBe(
      false,
    )
    expect(new URLSearchParams(routeHref({ view: 'home' }, baseSearch)).has('tables')).toBe(false)
  })
})

describe('isSameDestination', () => {
  test('treats explicit defaults and omitted optional fields as the same destination', () => {
    expect(
      isSameDestination(
        { view: 'notebook', tab: 'attendance' },
        {
          view: 'notebook',
          tab: 'attendance',
          attendanceRecords: 'all',
          rosterView: 'list',
          rosterStudentStatus: 'active',
          all: false,
        },
      ),
    ).toBe(true)
    expect(
      isSameDestination(
        { view: 'settings', settingsSection: 'qr-cards' },
        {
          view: 'settings',
          settingsSection: 'qr-cards',
          qrScope: 'selection',
          qrCourseStudents: 'active',
          qrCardFilter: 'unprinted',
          qrAttended: true,
          qrIncludeInactive: false,
        },
      ),
    ).toBe(true)
    expect(
      isSameDestination(
        { view: 'courses' },
        { view: 'courses', studentMode: 'all', rosterGroupView: 'list', missing: false },
      ),
    ).toBe(true)
    expect(
      isSameDestination(
        { view: 'homework', homeworkView: 'summary' },
        {
          view: 'homework',
          homeworkView: 'summary',
          homeworkFilter: 'all',
          homeworkMetric: 'all',
          homeworkRange: 'all',
        },
      ),
    ).toBe(true)
  })

  test('detects equivalent normalized routes and ignores login mode differences', () => {
    expect(isSameDestination(parseAppRoute('?page=app&tab=history'), { view: 'history' })).toBe(
      true,
    )
    expect(
      isSameDestination(
        parseAppRoute(`?page=app&view=homework&homeworkView=reviews&course=${COURSE_ID}`),
        { view: 'points', pointsView: 'homework', course: COURSE_ID },
      ),
    ).toBe(true)
    expect(
      isSameDestination(
        parseAppRoute(`?page=app&view=courses&course=${COURSE_ID}&courseView=grades`),
        { view: 'courses', course: COURSE_ID, courseView: 'points' },
      ),
    ).toBe(true)
    expect(
      isSameDestination(
        { view: 'messages', messagePeer: PEER_ID.toUpperCase() },
        { view: 'messages', messagePeer: PEER_ID },
      ),
    ).toBe(true)
    expect(
      isSameDestination(
        { view: 'add-student', course: COURSE_ID },
        { view: 'add-student', course: COURSE_ID, courseView: 'students' },
      ),
    ).toBe(true)
    expect(
      isSameDestination(
        { view: 'notebook', tab: 'dashboard' },
        { view: 'notebook', tab: 'dashboard', login: 'phone' },
      ),
    ).toBe(true)
  })

  test('distinguishes genuinely different destinations', () => {
    expect(
      isSameDestination(
        { view: 'notebook', tab: 'dashboard' },
        { view: 'notebook', tab: 'attendance' },
      ),
    ).toBe(false)
    expect(
      isSameDestination(
        { view: 'homework', homeworkView: 'day', course: COURSE_ID },
        {
          view: 'homework',
          homeworkView: 'day',
          course: COURSE_ID,
          homeworkAssignment: ASSIGNMENT_ID,
        },
      ),
    ).toBe(false)
    expect(
      isSameDestination(
        { view: 'points', pointsView: 'pages', course: COURSE_ID },
        { view: 'points', pointsView: 'pages', course: COURSE_ID, pointsAction: 'add' },
      ),
    ).toBe(false)
    expect(
      isSameDestination(
        { view: 'settings', settingsSection: 'students' },
        { view: 'administration', settingsSection: 'students' },
      ),
    ).toBe(false)
    expect(isSameDestination({ view: 'messages' }, { view: 'messages', messageView: 'new' })).toBe(
      false,
    )
  })
})

describe('navigateRoute', () => {
  test('pushes and replaces history entries consistently with queryState', () => {
    const dispatched: Event[] = []
    const scrolled: [number, number][] = []
    let currentUrl = new URL(
      'https://ashbal.example/notebook/?page=app&view=notebook&tab=dashboard',
    )
    let historyState: unknown = { workspaceDepth: 0 }

    const pushState = vi.fn((state: unknown, _unused: string, url: string) => {
      historyState = state
      currentUrl = new URL(url, currentUrl)
    })
    const replaceState = vi.fn((state: unknown, _unused: string, url: string) => {
      historyState = state
      currentUrl = new URL(url, currentUrl)
    })

    vi.stubGlobal('window', {
      get location() {
        return currentUrl
      },
      history: {
        get state() {
          return historyState
        },
        pushState,
        replaceState,
      },
      dispatchEvent: (event: Event) => {
        dispatched.push(event)
        return true
      },
      scrollTo: (x: number, y: number) => {
        scrolled.push([x, y])
      },
    })

    try {
      const firstHref = navigateRoute({ view: 'courses', course: COURSE_ID })
      expect(pushState).toHaveBeenCalledTimes(1)
      expect(pushState).toHaveBeenLastCalledWith(
        { workspaceDepth: 1 },
        '',
        `/notebook/${firstHref}`,
      )
      expect(dispatched).toHaveLength(1)
      expect(dispatched[0]?.type).toBe('popstate')
      expect(scrolled).toEqual([[0, 0]])

      // Navigating to the exact same destination is a no-op.
      navigateRoute({ view: 'courses', course: COURSE_ID })
      expect(pushState).toHaveBeenCalledTimes(1)
      expect(dispatched).toHaveLength(1)

      // Replace preserves history state and does not scroll to top.
      const replacedHref = navigateRoute(
        { view: 'courses', course: COURSE_ID, courseView: 'students' },
        { replace: true },
      )
      expect(replaceState).toHaveBeenCalledTimes(1)
      expect(replaceState).toHaveBeenLastCalledWith(
        { workspaceDepth: 1 },
        '',
        `/notebook/${replacedHref}`,
      )
      expect(dispatched).toHaveLength(2)
      expect(scrolled).toEqual([[0, 0]])

      // Navigating to home clears workspaceDepth history state.
      navigateRoute({ view: 'home' })
      expect(pushState).toHaveBeenCalledTimes(2)
      expect(pushState).toHaveBeenLastCalledWith(null, '', '/notebook/?page=home')
      expect(scrolled).toEqual([
        [0, 0],
        [0, 0],
      ])
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('compile-time route & RouteHref type safety', () => {
  test('rejects invalid cross-view params and raw strings at compile time', () => {
    function acceptHref(href: RouteHref): string {
      return href
    }

    const validHref = routeHref({ view: 'courses', course: COURSE_ID })
    expect(acceptHref(validHref)).toBe(validHref)

    // @ts-expect-error raw strings must not be accepted where a branded RouteHref is required
    acceptHref('/?page=app&view=courses')

    const badCoursesRoute: AppRoute = {
      view: 'courses',
      // @ts-expect-error homeworkAssignment is not valid on a courses route
      homeworkAssignment: ASSIGNMENT_ID,
    }
    expect(badCoursesRoute.view).toBe('courses')

    const badPointsHomeworkRoute: AppRoute = {
      view: 'points',
      pointsView: 'homework',
      // @ts-expect-error pointsAction is not valid on the homework points view
      pointsAction: 'add',
    }
    expect(badPointsHomeworkRoute.view).toBe('points')

    const badPointsPagesRoute: AppRoute = {
      view: 'points',
      pointsView: 'pages',
      // @ts-expect-error homeworkOccurrence is not valid on the pages points view
      homeworkOccurrence: OCCURRENCE_ID,
    }
    expect(badPointsPagesRoute.view).toBe('points')

    const badSettingsStudentsRoute: AppRoute = {
      view: 'settings',
      settingsSection: 'students',
      // @ts-expect-error qrScope is only valid on settingsSection='qr-cards'
      qrScope: 'all',
    }
    expect(badSettingsStudentsRoute.view).toBe('settings')

    const badSettingsHubAddTeacher: AppRoute = {
      view: 'settings',
      settingsSection: 'hub',
      rosterTeacherView: 'new',
      // @ts-expect-error settingsSearch is cleared when adding a teacher from hub
      settingsSearch: 'groups',
    }
    expect(badSettingsHubAddTeacher.view).toBe('settings')

    const badMessagesConflict: AppRoute = {
      view: 'messages',
      messagePeer: PEER_ID,
      // @ts-expect-error waPage cannot be combined with a direct messagePeer thread
      waPage: 'new',
    }
    expect(badMessagesConflict.view).toBe('messages')

    const badWhatsappSearch: AppRoute = {
      view: 'messages',
      messageView: 'whatsapp',
      // @ts-expect-error q is never permitted in WhatsApp message routes
      q: 'private',
    }
    expect(badWhatsappSearch.view).toBe('messages')

    const badNotebookDawn: AppRoute = {
      view: 'notebook',
      tab: 'dashboard',
      // @ts-expect-error dawnPeriod is only valid on the home route
      dawnPeriod: '2',
    }
    expect(badNotebookDawn.view).toBe('notebook')

    const badHomeworkReviews: AppRoute = {
      view: 'homework',
      // @ts-expect-error homeworkView='reviews' redirects to points/homework and is unrepresentable on homework
      homeworkView: 'reviews',
    }
    expect(badHomeworkReviews.view).toBe('homework')

    const badViewRoute: AppRoute = {
      // @ts-expect-error unknown view name must fail typechecking
      view: 'non-existent-view',
    }
    expect(badViewRoute.view).toBe('non-existent-view')
  })
})
