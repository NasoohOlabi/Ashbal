import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium, devices, expect } from '@playwright/test'
import { startMeter } from './meter.mjs'

const [label, proxyArg, appArg, fixture, ...extra] = process.argv.slice(2)
const proxyPort = Number(proxyArg)
const appPort = Number(appArg)
const { ASHBAL_PERF_WEB: web, ASHBAL_PERF_DB: db, ASHBAL_PERF_PASSWORD: password } = process.env
if (
  !/^[a-z0-9-]+$/.test(label ?? '') ||
  !['small', 'large'].includes(fixture) ||
  extra.length ||
  ![proxyPort, appPort].every((port) => Number.isInteger(port) && port > 0 && port <= 65535) ||
  proxyPort === appPort
)
  throw new Error(
    'Usage: node scripts/performance/staff-tabs.mjs LABEL PROXY_PORT APP_PORT FIXTURE',
  )
if (
  ![web, db].every((name) => /^ashbal-perf-(?:[a-z0-9]+-)*(?:web|run-db)$/.test(name ?? '')) ||
  !password
)
  throw new Error('Staff navigation requires isolated synthetic performance containers')
const binding = execFileSync('docker', ['port', web, '3000/tcp'], { encoding: 'utf8' }).trim()
if (binding !== `127.0.0.1:${appPort}`)
  throw new Error('Staff navigation app port must match the synthetic web container')

const output = '.artifacts/performance'
const android = devices['Pixel 7']
const desktop = { width: 1440, height: 900 }
const landscape = { width: 800, height: 360 }
const profiles = [
  { name: 'desktop', options: { viewport: desktop } },
  { name: 'android-portrait', options: android },
  { name: 'android-landscape', options: { ...android, viewport: landscape, screen: landscape } },
]
const timeoutMs = 6_000
const settleMs = 500
const repeats = 3
const positionTolerancePx = 1
const courseOn = 'Fixture course 1'
const courseOff = 'Fixture course 2'
const navSelector = '.workspace-rail > nav'
const copy = {
  en: {
    phone: 'Phone number',
    password: 'Password',
    signIn: 'Sign in',
    students: 'Students',
    messages: 'Messages',
    points: 'Points',
    dashboard: 'Dashboard',
    attendance: 'Attendance',
    settings: 'Settings',
    changeCourse: 'Change course',
    pointsEmpty: 'No records yet.',
    loading: ['Loading messages…', 'Loading records…', 'Loading…'],
  },
  ar: {
    phone: 'رقم الهاتف',
    password: 'كلمة المرور',
    signIn: 'تسجيل الدخول',
    students: 'الطلاب',
    messages: 'الرسائل',
    points: 'نقاط',
    dashboard: 'الرئيسية',
    attendance: 'الحضور',
    settings: 'الإعدادات',
    changeCourse: 'تغيير الدورة',
    pointsEmpty: 'لا توجد سجلات بعد.',
    loading: ['جارٍ تحميل الرسائل…', 'جارٍ تحميل السجلات…', 'جارٍ التحميل…'],
  },
}
const check = expect.configure({ timeout: timeoutMs })
const roster = { selector: 'main .roster-count' }
const firstRow = {
  selector: 'main .roster-students-table tbody tr:first-child .roster-student-name',
}
const register = [roster, firstRow]
const studentsSeeded = fixture === 'large' ? 480 : 48
const activeStudents = studentsSeeded - Math.floor(studentsSeeded / 29)
const inbox = [
  { selector: 'main .inbox-assistant-open bdi', text: 'Fixture navigation chat' },
  { selector: 'main .messages-list bdi', text: 'Fixture learner 0001' },
]
const courseMarker = (course) => ({ selector: `.workspace-course-name[title="${course}"]` })
const rosterIn = (course) => [roster, courseMarker(course)]

// Measure in Chromium so Playwright dispatch and polling delays stay outside the timing.
function armProbe({ source, destination, controls, navSelector, loading, timeoutMs, settleMs }) {
  const visible = (element) => {
    if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false
    const { top, bottom, left, right, width, height } = element.getBoundingClientRect()
    return (
      width > 0 && height > 0 && right > 0 && bottom > 0 && left < innerWidth && top < innerHeight
    )
  }
  const matches = ({ selector, text }) =>
    Array.from(document.querySelectorAll(selector)).some(
      (element) => (text === undefined || element.textContent.trim() === text) && visible(element),
    )
  const controlLabel = (element) => element.getAttribute('aria-label') || element.textContent.trim()
  function boxes() {
    const entries = []
    for (const element of document.querySelectorAll(`${navSelector} :is(button, a)`)) {
      const key = controls.find(({ label }) => controlLabel(element) === label)?.key
      if (!key || !visible(element)) continue
      const { left, top, right, bottom } = element.getBoundingClientRect()
      entries.push([key, [left, top, right, bottom]])
    }
    return Object.fromEntries(entries)
  }
  const start = boxes()
  const controlMovementPx = Object.fromEntries(Object.keys(start).map((key) => [key, 0]))
  const max = (array) => Math.max(0, ...array)
  const flashes = { skeleton: 0, loading: 0, blank: 0 }
  let previous = {}
  let clickAt = null
  let readyAt = null
  let frame
  let end = start
  let lastReady = false
  const shifts = []
  const shiftObserver = new PerformanceObserver((entries) => shifts.push(...entries.getEntries()))
  shiftObserver.observe({ type: 'layout-shift' })

  globalThis.staffTabProbe = new Promise((resolve) => {
    let timer = setTimeout(finish, timeoutMs)
    function finish() {
      cancelAnimationFrame(frame)
      clearTimeout(timer)
      document.removeEventListener('click', onClick, true)
      shifts.push(...shiftObserver.takeRecords())
      shiftObserver.disconnect()
      const observedShifts = shifts.filter(
        ({ startTime }) => clickAt !== null && startTime >= clickAt,
      )
      resolve({
        readyMs: clickAt !== null && readyAt !== null && lastReady ? readyAt - clickAt : null,
        flashes,
        controlMovementPx,
        maxMovementPx: max(Object.values(controlMovementPx)),
        startBoxes: start,
        endBoxes: end,
        layoutShiftCount: observedShifts.length,
        layoutShiftWithInputCount: observedShifts.filter(({ hadRecentInput }) => hadRecentInput)
          .length,
      })
    }
    function sample() {
      const now = performance.now()
      lastReady = destination.every(matches)
      const skeleton = matches({ selector: '.workspace-loading' })
      const busy = loading.some((text) => matches({ selector: 'main [role="status"]', text }))
      const blank = !skeleton && !busy && !lastReady && !source.every(matches)
      const state = { skeleton, loading: busy, blank }
      for (const key of Object.keys(state)) if (state[key] && !previous[key]) flashes[key]++
      previous = state
      end = boxes()
      for (const [key, origin] of Object.entries(start)) {
        if (!end[key]) continue
        const distance = max(origin.map((edge, index) => Math.abs(edge - end[key][index])))
        controlMovementPx[key] = Math.max(controlMovementPx[key], distance)
      }
      if (lastReady && readyAt === null && now - clickAt <= timeoutMs) readyAt = now
      if (readyAt === null ? now - clickAt >= timeoutMs : now - readyAt >= settleMs) finish()
      else frame = requestAnimationFrame(sample)
    }
    function onClick(event) {
      if (!event.isTrusted) return
      document.removeEventListener('click', onClick, true)
      clickAt = performance.now()
      clearTimeout(timer)
      timer = setTimeout(finish, timeoutMs + settleMs)
      frame = requestAnimationFrame(sample)
    }
    document.addEventListener('click', onClick, true)
  })
}

function isRead({ method, path }) {
  // This journey opens the assistant list and never opens or changes a chat.
  return (
    (method === 'GET' && path.startsWith('/api/')) ||
    (method === 'POST' && path === '/api/assistant/chats')
  )
}

function summarize(samples) {
  return [...new Set(samples.map(({ transition }) => transition))].map((transition) => {
    const group = samples.filter((sample) => sample.transition === transition)
    const timings = group
      .flatMap(({ readyMs }) => (readyMs === null ? [] : [readyMs]))
      .sort((a, b) => a - b)
    const percentile = (fraction) => timings[Math.ceil(timings.length * fraction) - 1] ?? null
    return {
      transition,
      attempted: group.length,
      timed: timings.length,
      p50Ms: percentile(0.5),
      p95Ms: percentile(0.95),
      maxMovementPx: Math.max(...group.map(({ maxMovementPx }) => maxMovementPx)),
      skeletonFlashes: group.reduce((total, { flashes }) => total + flashes.skeleton, 0),
      loadingFlashes: group.reduce((total, { flashes }) => total + flashes.loading, 0),
      blankFlashes: group.reduce((total, { flashes }) => total + flashes.blank, 0),
      reads: group.reduce((total, sample) => total + sample.reads.length, 0),
      pointsSlotChanges: group.filter(({ pointsSlotRetained }) => pointsSlotRetained === false)
        .length,
    }
  })
}

function retainsPointsSlot({ startBoxes, endBoxes }) {
  return ['dashboard', 'points', 'attendance', 'students', 'messages', 'settings'].every((key) => {
    const before = startBoxes[key]
    const after = endBoxes[key]
    return (
      before &&
      after &&
      before.every((edge, index) => Math.abs(edge - after[index]) <= positionTolerancePx)
    )
  })
}

const configurations = []
const screenshots = []
await mkdir(output, { recursive: true })
const meter = await startMeter(proxyPort, appPort)
let browser
let nextSignInAt = 0
try {
  browser = await chromium.launch({ timeout: 15_000 })
  for (const { name: device, options } of profiles) {
    for (const [language, labels] of Object.entries(copy)) {
      const configuration = { device, language, viewport: options.viewport, samples: [] }
      configurations.push(configuration)
      console.log(`staff-tabs ${device} ${language}`)
      const context = await browser.newContext({
        ...options,
        baseURL: `http://127.0.0.1:${proxyPort}`,
        locale: language === 'ar' ? 'ar-SY' : 'en-US',
        timezoneId: 'Asia/Damascus',
      })
      try {
        await context.addInitScript(
          (value) => localStorage.setItem('halaqa-language-preference', value),
          language,
        )
        const page = await context.newPage()
        page.setDefaultTimeout(timeoutMs)
        page.setDefaultNavigationTimeout(15_000)
        const nav = page.locator(navSelector)
        const button = (name) => nav.getByRole('button', { name, exact: true })
        const messages = nav.getByRole('link', { name: labels.messages, exact: true })
        const students = button(labels.students)
        const points = button(labels.points)
        const click = (target) => (options.hasTouch ? target.tap() : target.click())
        const pointsContent = [{ selector: 'main .points-records > p', text: labels.pointsEmpty }]
        const controls = [
          'dashboard',
          'points',
          'attendance',
          'students',
          'messages',
          'settings',
        ].map((key) => ({ key, label: labels[key] }))
        const waitRoster = async (timeout = timeoutMs) => {
          await check(page.locator(roster.selector)).toBeInViewport({ timeout })
          await check(page.locator('main .roster-students-table tbody tr')).toHaveCount(
            activeStudents,
          )
        }
        const waitInbox = async () => {
          for (const { selector, text } of inbox)
            await check(page.locator(selector).filter({ hasText: text })).toBeInViewport()
        }
        async function measure(transition, target, source, destination) {
          await target.scrollIntoViewIfNeeded()
          const phase = `${device}/${language}/${configuration.samples.length + 1}/${transition}`
          meter.phase(phase)
          const firstRequest = meter.samples.length
          await page.evaluate(armProbe, {
            source,
            destination,
            controls,
            navSelector,
            loading: labels.loading,
            timeoutMs,
            settleMs,
          })
          await click(target)
          const observation = await page.evaluate(() => globalThis.staffTabProbe)
          meter.phase('setup')
          const reads = meter.samples
            .slice(firstRequest)
            .filter(isRead)
            .map(({ method, path, view, status, finished }) => ({
              method,
              path,
              view,
              status,
              finished,
            }))
          const sample = { transition, ...observation, reads }
          configuration.samples.push(sample)
          if (sample.readyMs === null)
            throw new Error(`${transition}: destination missed the paint window`)
          if (reads.some(({ status }) => status >= 400))
            throw new Error(`${transition}: API read failed`)
          return sample
        }
        async function openCourseMenu(course) {
          await click(page.getByLabel(labels.changeCourse, { exact: true }))
          return page
            .locator('.workspace-course-menu')
            .getByRole('button', { name: course, exact: true })
        }
        async function proveRoster(course, student, excluded) {
          await check(page.locator(courseMarker(course).selector)).toBeInViewport()
          // Full-table text concatenates adjacent cells (0010 + 0010 includes 0001).
          const names = page.locator('main .roster-last-name')
          await check(names.getByText(student, { exact: true })).toHaveCount(1)
          await check(names.getByText(excluded, { exact: true })).toHaveCount(0)
        }
        async function capture(screen) {
          const file = `${label}-staff-tabs-${device}-${language}-${screen}.png`
          await page.screenshot({ path: join(output, file), timeout: timeoutMs })
          screenshots.push({ device, language, screen, file })
        }

        meter.phase('setup')
        await page.goto('/?page=app&tab=roster&course=all', { waitUntil: 'domcontentloaded' })
        await page.getByLabel(labels.phone, { exact: true }).fill('+12025551000')
        await page.getByLabel(labels.password, { exact: true }).fill(password)
        // The server allows three sign-ins per IP before requiring ten seconds
        // of inactivity. Count time already spent measuring the previous page.
        const remaining = nextSignInAt - performance.now()
        if (remaining > 0) await delay(Math.ceil(remaining))
        const [signIn] = await Promise.all([
          page.waitForResponse(
            (response) =>
              response.request().method() === 'POST' &&
              new URL(response.url()).pathname === '/api/auth/sign-in/phone',
            { timeout: 30_000 },
          ),
          click(page.getByRole('button', { name: labels.signIn, exact: true })),
        ])
        if (!signIn.ok()) throw new Error(`Fixture sign-in returned HTTP ${signIn.status()}`)
        if (configurations.length % 3 === 0) nextSignInAt = performance.now() + 10_000
        // The cold sign-in and initial database read are outside the switch timer.
        await waitRoster(30_000)
        await click(messages)
        await waitInbox()
        await click(students)
        await waitRoster()
        await page.waitForFunction(() => document.fonts.status === 'loaded', undefined, {
          timeout: timeoutMs,
        })

        for (let iteration = 0; iteration < repeats; iteration++) {
          await measure('students-to-messages', messages, register, inbox)
          await measure('messages-to-students', students, inbox, register)
          await waitRoster()
        }

        await click(await openCourseMenu(courseOn))
        await proveRoster(courseOn, '0001', '0002')
        await check(points).toBeEnabled()
        const pointsOff = await measure(
          'course-points-off',
          await openCourseMenu(courseOff),
          rosterIn(courseOn),
          rosterIn(courseOff),
        )
        const unavailable = !(await points.isVisible()) || !(await points.isEnabled())
        pointsOff.pointsUnavailable = unavailable
        pointsOff.pointsSlotRetained = retainsPointsSlot(pointsOff)
        if (!unavailable) throw new Error('Points can still be opened on the disabled course')
        await proveRoster(courseOff, '0002', '0001')
        const pointsOn = await measure(
          'course-points-on',
          await openCourseMenu(courseOn),
          rosterIn(courseOff),
          rosterIn(courseOn),
        )
        pointsOn.pointsSlotRetained = retainsPointsSlot(pointsOn)
        await check(points).toBeEnabled()
        await proveRoster(courseOn, '0001', '0002')
        await measure('students-to-points', points, rosterIn(courseOn), pointsContent)
        await measure('points-to-students', students, pointsContent, rosterIn(courseOn))

        await capture('students')
        await click(await openCourseMenu(courseOff))
        await proveRoster(courseOff, '0002', '0001')
        await capture('points-off')
        await click(messages)
        await waitInbox()
        await capture('messages')
      } catch (error) {
        configuration.error = String(error)
          .replaceAll(password, '[fixture password]')
          .slice(0, 1200)
        console.error(`${device}/${language}: ${configuration.error}`)
      } finally {
        configuration.summary = summarize(configuration.samples)
        await context.close()
      }
    }
  }
} finally {
  await browser?.close()
  await meter.close()
  await writeFile(
    join(output, `${label}-staff-tabs.json`),
    JSON.stringify(
      {
        protocol: 'staff-tabs-v1',
        browser: browser?.version(),
        role: 'administrator',
        fixture,
        activeStudents,
        settings: { timeoutMs, settleMs, repeats, positionTolerancePx },
        summary: summarize(configurations.flatMap(({ samples }) => samples)),
        configurations,
        screenshots,
      },
      null,
      2,
    ) + '\n',
  )
}
if (configurations.some(({ error }) => error)) process.exitCode = 1
