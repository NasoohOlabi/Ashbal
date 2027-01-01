import { expect, test, type Page, type TestInfo } from '@playwright/test'
import {
  offlineStudentSyncSchema,
  profileFields,
  type EditableProfile,
} from '../shared/offlineStudent'
import { makeEvent } from '../shared/ledger'
import {
  neonAdminStudentSchema,
  type StudentDuplicateCandidate,
  type StudentNameError,
} from '../shared/neon'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

for (const language of ['en', 'ar'] as const) {
  test(`student names follow Syrian order across the notebook (${language}) @landscape`, ({
    page,
  }, testInfo) => checkStudentNames(page, testInfo, language))
}

async function checkStudentNames(page: Page, testInfo: TestInfo, language: 'en' | 'ar') {
  const ar = language === 'ar'
  const compact = testInfo.project.name !== 'chromium'
  const label = (en: string, arabic: string) => (ar ? arabic : en)
  if (testInfo.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 844 })
  await page.addInitScript(
    (language) => localStorage.setItem('halaqa-language-preference', language),
    label('en', 'ar'),
  )
  const firstName = label('Synthetic', 'عبد النور')
  const lastName = label('Sample Family', 'آل المثال')
  const fatherName = label('Sample Parent', 'أبو المثال')
  const name = `${firstName} ${lastName}`
  const unique = label('Unique', 'مختلف')
  const legacyFirst = label('Legacy', 'قديم')
  const legacyLast = label('Example', 'أبو المثال')
  const legacyFather = label('Older Parent', 'والد قديم')
  const legacyName = `${legacyFirst} ${legacyLast} (${legacyFather})`
  const unshownFather = label('Unshown Parent', 'اسم أب مخفي')
  const { students, enrollments, events, teacher } = await mockSyntheticNotebook(page, {
    names: [name, `${unique} ${lastName}`, legacyName, name],
    studentDetails: [
      { firstName, lastName, birthYear: 2010 },
      { firstName: unique, lastName },
      { firstName: legacyName, lastName: '' },
      { firstName, lastName },
    ],
  })
  students[3].active = false
  const date = '2026-11-18'
  const candidate: StudentDuplicateCandidate = {
    studentId: students[0].studentId,
    name: students[0].name,
    active: true,
    group: 'Synthetic group',
    teacher: 'Synthetic teacher',
    fatherName,
    birthYear: 2010,
    enrollments: [{ courseId, name: 'Synthetic course', active: true }],
    recentAttendance: [{ date, status: 'excused' }],
  }
  const duplicateCandidates = [
    candidate,
    {
      ...candidate,
      studentId: students[3].studentId,
      name: students[3].name,
      active: false,
      birthYear: null,
    },
  ]
  const fathers = new Map([
    [students[0].studentId, fatherName],
    [students[1].studentId, unshownFather],
    [students[3].studentId, fatherName],
  ])
  const calls: string[] = []
  let lookups = 0
  await page.route('**/api/student/name-suggestions', (route) => {
    lookups++
    return route.fulfill({ json: { suggestions: [] } })
  })
  for (const index of [0, 2]) {
    events.push(
      makeEvent(teacher.name, {
        kind: 'attendance',
        studentId: students[index].studentId,
        enrollmentId: enrollments[index].id,
        date: '2026-10-31',
        status: 'absent',
      }),
    )
  }
  await page.route('**/api/admin', (route) =>
    route.fulfill({
      json: {
        accounts: [],
        teachers: [],
        students: students.map((student) => ({
          ...student,
          teacherId: null,
          fatherName: fathers.get(student.studentId),
        })),
      },
    }),
  )
  await page.route('**/api/admin/students', (route) => {
    const body = neonAdminStudentSchema.parse(route.request().postDataJSON())
    if (!('firstName' in body)) throw new Error('Expected separate name fields')
    calls.push(body.studentId)
    expect(body).toMatchObject({ firstName, lastName, whatsapp: '12345678' })
    const error: StudentNameError | null = body.allowDuplicate
      ? null
      : !body.fatherName
        ? 'student_father_name_required'
        : body.birthYear === null
          ? 'student_birth_year_required'
          : 'student_name_duplicate'
    if (error) return route.fulfill({ status: 409, json: { error, duplicateCandidates } })
    expect(body.fatherName).toBe(fatherName)
    expect(body.birthYear).toBe(2011)
    students[0].nameQualifier = `${fatherName}, 2010`
    const { fatherName: _, ...student } = body
    fathers.set(body.studentId, fatherName)
    students.push({ ...student, kind: 'student', name, nameQualifier: `${fatherName}, 2011` })
    enrollments.push({ ...enrollments[0], id: crypto.randomUUID(), studentId: body.studentId })
    return route.fulfill({ json: { ok: true } })
  })
  await page.goto('/?page=app&tab=dashboard')
  await page.getByRole('button', { name: label('Add student', 'إضافة طالب'), exact: true }).click()
  const form = page.locator('form.role-editor')
  const first = form.getByLabel(label('First name', 'الاسم الأول'))
  const last = form.getByLabel(label('Last name', 'اسم العائلة'))
  const father = form.getByLabel(label('Father’s name', 'اسم الأب'))
  const year = form.getByLabel(label('Birth year', 'سنة الميلاد'))
  const phone = form.getByLabel(label('Phone number: Unspecified', 'رقم الهاتف: غير محدد'))
  const save = form.getByRole('button', { name: label('Save student', 'حفظ الطالب') })
  const alert = form.getByRole('alert')
  const warning = form.getByRole('region', {
    name: label('Students already registered with this name', 'يوجد طلاب مسجلون بهذا الاسم'),
  })
  await expect(father).toBeVisible()
  await expect(father).not.toHaveAttribute('required', '')
  await expect(year).not.toHaveAttribute('required', '')
  await first.fill(firstName)
  await save.click()
  await expect(last).toBeFocused()
  expect(calls).toHaveLength(0)
  await last.fill(lastName)
  await phone.fill('12345678')
  await save.click()
  await expect(father).toBeFocused()
  await expect(alert).toContainText(label('Enter the father’s name.', 'أدخل اسم الأب.'))
  await expect(
    warning
      .getByRole('link', {
        name: candidate.name,
        exact: true,
      })
      .and(page.locator(`[href*="student=${candidate.studentId}"]`)),
  ).toHaveAttribute('href', new RegExp(`student=${candidate.studentId}`))
  for (const detail of [
    'Synthetic group',
    'Synthetic teacher',
    'Synthetic course',
    date,
    label('Inactive', 'غير نشط'),
  ])
    await expect(warning.getByText(detail, { exact: true }).first()).toBeVisible()
  await expect(year).not.toHaveAttribute('required', '')
  await father.fill(fatherName)
  await save.click()
  await expect(year).toBeFocused()
  await expect(year).toHaveAttribute('required', '')
  await expect(alert).toContainText(label('Enter the birth year.', 'أدخل سنة الميلاد.'))
  await father.fill(label('Revised father', 'اسم أب آخر'))
  await expect(year).not.toHaveAttribute('required', '')
  await expect(father).not.toHaveAttribute('required', '')
  await expect(form.getByRole('region')).toHaveCount(0)
  await expect(alert).toHaveCount(0)
  await father.fill(fatherName)
  await year.fill(label('2010', '٢٠١٠'))
  await save.click()
  await expect(alert).toContainText(label('Review the details', 'راجع البيانات'))
  await expect(first).toHaveValue(firstName)
  await expect(last).toHaveValue(lastName)
  await expect(father).toHaveValue(fatherName)
  await expect(phone).toHaveValue('12345678')
  await expect(year).toHaveValue(label('2010', '٢٠١٠'))
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await testInfo.attach('student-name-conflict', {
    body: await page.screenshot(),
    contentType: 'image/png',
  })
  await warning.evaluate((element) => element.scrollIntoView({ block: 'start' }))
  await testInfo.attach('duplicate-candidates', {
    body: await page.screenshot(),
    contentType: 'image/png',
  })
  if (compact) {
    const confirmation = warning.getByRole('button')
    await confirmation.evaluate((element) =>
      element.scrollIntoView({ block: 'center', behavior: 'instant' }),
    )
    await confirmation.click({ trial: true })
    expect(
      await confirmation.evaluate((button) => {
        const { left, right, bottom } = button.getBoundingClientRect()
        return button.contains(document.elementFromPoint((left + right) / 2, bottom - 2))
      }),
    ).toBe(true)
    await testInfo.attach('duplicate-confirmation', {
      body: await page.screenshot(),
      contentType: 'image/png',
    })
  }
  await year.fill(label('2011', '٢٠١١'))
  await save.click()
  await expect(alert).toContainText(label('Review the details', 'راجع البيانات'))
  await warning
    .getByRole('button', {
      name: label('Create a new record anyway', 'إنشاء سجل جديد رغم التطابق'),
    })
    .click()
  await expect(form).toHaveCount(0)
  expect(calls).toHaveLength(5)
  expect(lookups).toBeGreaterThanOrEqual(4)
  expect(new Set(calls).size).toBe(1)
  const studentId = calls[0]
  const attendanceName = `${firstName} ${fatherName} ${lastName}`
  const display = `${attendanceName}, 2011`
  const legacyDisplay = `${legacyFirst} ${legacyFather} ${legacyLast}`
  await page.goto('/?page=app&tab=dashboard&date=2026-10-31')
  const followups = page.locator('.dashboard-followups')
  await expect(
    followups.getByRole('button', { name: `${attendanceName}, 2010`, exact: true }),
  ).toBeVisible()
  await expect(followups.getByRole('button', { name: legacyDisplay, exact: true })).toBeVisible()
  await expect(followups.getByText(legacyName, { exact: true })).toHaveCount(0)
  await testInfo.attach('absence-followup-names', {
    body: await followups.screenshot(),
    contentType: 'image/png',
  })
  await page.goto(`/?page=app&tab=attendance&course=${courseId}`)
  const attendance = page.getByRole('region', { name: label('Attendance list', 'قائمة الحضور') })
  const student = attendance.getByRole('button', { name: `${attendanceName}, 2011`, exact: true })
  await expect(student).toBeVisible()
  await expect(attendance.getByText(`${attendanceName}, 2010`, { exact: true })).toBeVisible()
  await expect(attendance.getByText(`${unique} ${lastName}`, { exact: true })).toBeVisible()
  await expect(attendance.getByText(unshownFather, { exact: false })).toHaveCount(0)
  await expect(
    attendance.getByRole('button', {
      name: legacyDisplay,
      exact: true,
    }),
  ).toBeVisible()
  await expect(attendance.getByText(legacyName, { exact: true })).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  const search = page.getByRole('searchbox', { name: label('Find a student', 'ابحث عن طالب') })
  await search.fill(`${attendanceName}, 2011`)
  await expect(attendance.getByText(`${attendanceName}, 2010`, { exact: true })).toHaveCount(0)
  await search.fill(`${name} (${fatherName}, 2011)`)
  await expect(student).toBeVisible()
  await student.click()
  await expect(page.locator('.student-detail-name')).toHaveText(display)
  await expect(page).toHaveURL(new RegExp(`student=${studentId}`))
  await page.goto(`/?page=app&tab=summary&course=${courseId}`)
  await expect(page.getByText(display, { exact: true })).toBeVisible()
  await expect(page.getByText(legacyDisplay, { exact: true })).toBeVisible()

  await page.goto('/?page=app&tab=roster&course=all')
  const roster = page.getByRole('region', { name: label('Student list', 'قائمة الطلاب') })
  const row = roster.locator(`tr[data-student-id="${studentId}"]`)
  await expect(
    compact
      ? row.getByText(display, { exact: true })
      : row.getByText(`${fatherName} ${lastName}, 2011`, { exact: true }),
  ).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  if (compact)
    expect(await roster.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    )
  await page.goto(`/?page=app&view=courses&courseView=students&course=${courseId}`)
  const membership = page.getByRole('region', { name: label('Course students', 'طلاب الدورة') })
  await expect(
    membership.getByRole('switch', { name: `${label('Enrolled', 'مسجل')}: ${display}` }),
  ).toBeChecked()
  await expect(
    compact
      ? membership
          .getByRole('link', { name: display, exact: true })
          .getByText(`${fatherName} ${lastName}, 2011`, { exact: true })
      : membership.getByRole('cell', { name: `${fatherName} ${lastName}, 2011`, exact: true }),
  ).toBeVisible()
  await page.goto(`/?page=app&view=edit-student&student=${studentId}`)
  await expect(last).toHaveValue(lastName)
  await expect(father).toHaveValue(fatherName)
  await expect(year).toHaveValue('2011')
}

test('inactive-only matches are visible before attendance adds and marks a student', async ({
  page,
}, testInfo) => {
  const ar = testInfo.project.name === 'mobile'
  await page.addInitScript(
    (language) => localStorage.setItem('halaqa-language-preference', language),
    ar ? 'ar' : 'en',
  )
  const { students } = await mockSyntheticNotebook(page, {
    names: ['أَحْمَد علي'],
    studentDetails: [{ firstName: 'أَحْمَد', lastName: 'علي' }],
  })
  students[0].active = false
  await page.route('**/api/admin', (route) =>
    route.fulfill({
      json: {
        accounts: [],
        teachers: [],
        students: [{ ...students[0], teacherId: null, fatherName: 'إبراهيم' }],
      },
    }),
  )
  let added = 0
  await page.route('**/api/admin/students/attendance', (route) => {
    const value = neonAdminStudentSchema.parse(route.request().postDataJSON().student)
    expect(value).toMatchObject({
      firstName: 'احمد',
      lastName: 'علي',
      fatherName: 'خالد',
      active: true,
    })
    expect(value.allowDuplicate).toBeUndefined()
    added += 1
    return route.fulfill({ json: { ok: true } })
  })
  await page.goto(`/?page=app&view=add-attendance-student&course=${courseId}&date=2026-11-18`)
  const form = page.locator('form.role-editor')
  await form.getByLabel(ar ? 'الاسم الأول' : 'First name').fill('احمد')
  await form.getByLabel(ar ? 'اسم العائلة' : 'Last name').fill('علي')
  const warning = form.getByRole('region', {
    name: ar ? 'سجلات غير نشطة بهذا الاسم' : 'Inactive records with this name',
  })
  await expect(warning.getByText(ar ? 'غير نشط' : 'Inactive', { exact: true })).toBeVisible()
  await warning.getByRole('link').click()
  await expect(page.locator('.student-detail-name')).toHaveText('أَحْمَد علي')
  expect(added).toBe(0)
  await page.goBack()
  await form.getByLabel(ar ? 'الاسم الأول' : 'First name').fill('احمد')
  await form.getByLabel(ar ? 'اسم العائلة' : 'Last name').fill('علي')
  const father = form.getByLabel(ar ? 'اسم الأب' : 'Father’s name')
  await father.fill('ابراهيم')
  await expect(warning).toBeVisible()
  await father.fill('خالد')
  await expect(warning).toHaveCount(0)
  const save = form.getByRole('button', { name: ar ? 'حفظ الطالب' : 'Save student' })
  await expect(save).toBeEnabled()
  await save.click()
  await expect(form).toHaveCount(0)
  expect(added).toBe(1)
})

test('teacher rename holds a duplicate for explicit review after sync', async ({
  page,
}, testInfo) => {
  const ar = testInfo.project.name === 'mobile'
  await page.addInitScript(
    (language) => localStorage.setItem('halaqa-language-preference', language),
    ar ? 'ar' : 'en',
  )
  const { students } = await mockSyntheticNotebook(page, {
    names: ['أحمد علي', 'Zayd Ali', 'احمد علي'],
    studentDetails: [
      { firstName: 'أحمد', lastName: 'علي' },
      { firstName: 'Zayd', lastName: 'Ali' },
      { firstName: 'احمد', lastName: 'علي' },
    ],
    role: 'teacher',
  })
  const [existing, editing] = students
  students[2].active = false
  const submitted: string[] = []
  const releaseDuplicate = Promise.withResolvers<void>()
  let lookups = 0
  await page.route('**/api/student/name-suggestions', (route) => {
    lookups++
    expect(route.request().postDataJSON()).toEqual({
      studentId: editing.studentId,
      firstName: 'احمد',
      lastName: 'علي',
    })
    return route.fulfill({ json: { suggestions: [] } })
  })
  const profile: EditableProfile = {
    firstName: 'Zayd',
    lastName: 'Ali',
    whatsapp: null,
    location: null,
    birthYear: null,
  }
  await page.route('**/api/student/sync', async (route) => {
    const { operation } = offlineStudentSyncSchema.parse(route.request().postDataJSON())
    if (operation.kind !== 'profile-v1') throw new Error('Expected profile edit')
    submitted.push(operation.id)
    if (operation.changes.firstName)
      expect(operation.changes).toMatchObject({ firstName: 'احمد', lastName: 'علي' })
    if (operation.changes.firstName && !operation.allowDuplicate) {
      if (ar) await releaseDuplicate.promise
      return route.fulfill({
        status: 409,
        json: {
          error: 'student_name_duplicate',
          duplicateCandidates: [
            {
              studentId: existing.studentId,
              name: existing.name,
              active: true,
              group: existing.groupName,
              teacher: 'Synthetic teacher',
              fatherName: null,
              birthYear: null,
              enrollments: [{ courseId, name: 'Synthetic course', active: true }],
              recentAttendance: [],
            },
          ],
        },
      })
    }
    expect(operation.expected).toMatchObject(
      Object.fromEntries(
        profileFields
          .filter((field) => operation.changes[field] !== undefined)
          .map((field) => [field, profile[field]]),
      ),
    )
    Object.assign(profile, operation.changes)
    Object.assign(editing, profile, { name: `${profile.firstName} ${profile.lastName}` })
    return route.fulfill({
      json: { id: operation.id, kind: 'saved', profile, currentWhatsapp: null },
    })
  })
  await page.goto(`/?page=app&view=student&student=${editing.studentId}`)
  await page.getByRole('button', { name: ar ? 'تعديل الطالب' : 'Edit student' }).click()
  const form = page.locator('form.role-editor')
  await form.getByLabel(ar ? 'الاسم الأول' : 'First name').fill('احمد')
  await form.getByLabel(ar ? 'اسم العائلة' : 'Last name').fill('علي')
  await expect(form.getByRole('region')).toHaveCount(0)
  await form
    .getByRole('button', { name: ar ? 'حفظ التغييرات' : 'Save changes', exact: true })
    .click()
  const confirm = form.getByRole('button', {
    name: ar ? 'حفظ الاسم رغم التطابق' : 'Save name anyway',
  })
  if (ar) {
    try {
      await expect(form).toHaveCount(0, { timeout: 1000 })
      await expect(page.locator('.student-detail-name')).toHaveText('احمد علي')
    } finally {
      releaseDuplicate.resolve()
    }
    await expect(page.locator('.student-detail-name')).toHaveText('Zayd Ali')
    expect(submitted).toHaveLength(1)
    await page.reload()
    await page.getByRole('button', { name: 'تعديل الطالب' }).click()
    await form.getByLabel('المنطقة').fill('Newer draft')
    await form.getByRole('button', { name: 'حفظ التغييرات', exact: true }).click()
    await expect(form).toHaveCount(0)
    expect(submitted).toHaveLength(1)
    await page.goto('/?page=app&view=changes')
    await expect(page.getByRole('heading', { name: 'تغييراتي' })).toBeVisible()
    await page.getByRole('button', { name: 'حفظ الاسم رغم التطابق' }).click()
    await expect(page.getByText('لا توجد تغييرات بانتظار المزامنة.')).toBeVisible()
    await page.goto(`/?page=app&view=student&student=${editing.studentId}`)
  } else {
    await expect(confirm).toBeVisible()
    await expect(page.locator('.student-detail-name')).toHaveText('Zayd Ali')
    expect(submitted).toHaveLength(1)
    await confirm.click()
  }
  await expect(form).toHaveCount(0)
  await expect(page.locator('.student-detail-name')).toHaveText('احمد علي')
  if (ar) await expect(page.getByText('Newer draft', { exact: true })).toBeVisible()
  expect(new Set(submitted).size).toBe(ar ? 3 : 2)
  expect(lookups).toBeGreaterThanOrEqual(1)
})

for (const flow of ['add', 'edit', 'course', 'invitation', 'teacher'] as const) {
  test(`near-match review keeps the draft before ${flow} saves`, async ({ page }, testInfo) => {
    const ar = testInfo.project.name === 'mobile'
    const label = (en: string, arabic: string) => (ar ? arabic : en)
    if (ar) await page.setViewportSize({ width: 320, height: 720 })
    await page.addInitScript(
      (language) => localStorage.setItem('halaqa-language-preference', language),
      label('en', 'ar'),
    )
    const firstName = label('Ahma', 'أحم')
    const existingFirstName = label('Ahmad', 'أحمد')
    const lastName = label('Hassan', 'حسن')
    const fatherName = label('Parent', 'والد')
    const { students } = await mockSyntheticNotebook(page, {
      names: [`${existingFirstName} ${lastName}`, `Zayd ${lastName}`],
      studentDetails: [
        { firstName: existingFirstName, lastName },
        { firstName: 'Zayd', lastName },
      ],
      role: flow === 'teacher' ? 'teacher' : 'administrator',
    })
    const [existing, editing] = students
    await page.route('**/api/admin', (route) =>
      route.fulfill({
        json: {
          accounts: [],
          teachers: [],
          students: students.map((student) => ({ ...student, teacherId: null, fatherName })),
        },
      }),
    )
    let checks = 0
    let writes = 0
    const isEditing = flow === 'edit' || flow === 'teacher'
    await page.route('**/api/student/name-suggestions', (route) => {
      checks++
      expect(route.request().postDataJSON()).toEqual({
        firstName,
        lastName,
        ...(isEditing ? { studentId: editing.studentId } : { fatherName }),
      })
      return route.fulfill({
        json: {
          suggestions: [
            { studentId: existing.studentId, name: existing.name, group: existing.groupName },
          ],
        },
      })
    })
    const writePath = {
      add: '/api/admin/students',
      edit: '/api/admin/students',
      course: '/api/admin/students/enroll',
      invitation: '/api/admin/accounts/invite',
      teacher: '/api/student/sync',
    }[flow]
    await page.route(`**${writePath}`, (route) => {
      writes++
      const body = route.request().postDataJSON()
      if (flow === 'teacher') {
        const { operation } = offlineStudentSyncSchema.parse(body)
        if (operation.kind !== 'profile-v1') throw new Error('Expected profile edit')
        expect(operation.changes).toEqual({ firstName })
        const profile = { firstName, lastName, whatsapp: null, location: null, birthYear: null }
        Object.assign(editing, profile, { name: `${firstName} ${lastName}` })
        return route.fulfill({
          json: { id: operation.id, kind: 'saved', profile, currentWhatsapp: null },
        })
      }
      if (flow === 'invitation') {
        expect(body.people).toEqual([
          {
            firstName,
            lastName,
            fatherName,
            phone: '+12025550101',
            phoneConfirmed: true,
            role: 'student',
          },
        ])
        return route.fulfill({
          json: { invitations: [{ ...body.people[0], temporaryPassword: 'Synthetic-password-1' }] },
        })
      }
      if (flow === 'edit') expect(body.updateOnly).toBe(true)
      const { updateOnly: _, ...fields } = flow === 'course' ? body.student : body
      const saved = neonAdminStudentSchema.parse(fields)
      expect(saved).toMatchObject({ firstName, lastName, fatherName })
      expect(saved.allowDuplicate).toBeUndefined()
      return route.fulfill({ json: { ok: true } })
    })
    const view = {
      add: 'add-student',
      edit: `edit-student&student=${editing.studentId}`,
      course: `add-student&courseView=students&course=${courseId}`,
      invitation: 'settings&settingsSection=teachers',
      teacher: `student&student=${editing.studentId}`,
    }[flow]
    await page.goto(`/?page=app&view=${view}`)
    if (flow === 'teacher')
      await page.getByRole('button', { name: label('Edit student', 'تعديل الطالب') }).click()
    if (flow === 'invitation') {
      await page
        .getByRole('button', { name: label('Create accounts', 'إنشاء حسابات'), exact: true })
        .click()
      await page.getByRole('combobox', { name: label('Role', 'الدور') }).selectOption('student')
      await page
        .getByLabel(label('Phone number', 'رقم الهاتف'), { exact: true })
        .fill('+12025550101')
      await page
        .getByRole('button', {
          name: label(
            'Confirm phone number after asking directly',
            'أكد رقم الهاتف بعد السؤال مباشرة',
          ),
        })
        .click()
    }
    const first = page.getByLabel(label('First name', 'الاسم الأول'), { exact: true })
    const save = page.getByRole('button', {
      name:
        flow === 'teacher'
          ? label('Save changes', 'حفظ التغييرات')
          : flow === 'invitation'
            ? label('Create account', 'إنشاء حساب')
            : label('Save student', 'حفظ الطالب'),
      exact: true,
    })
    await first.fill(firstName)
    await page.getByLabel(label('Last name', 'اسم العائلة'), { exact: true }).fill(lastName)
    if (!isEditing)
      await page.getByLabel(label('Father’s name', 'اسم الأب'), { exact: true }).fill(fatherName)
    const hint = page.getByRole('status').filter({ hasText: existing.name })
    await expect(hint).toHaveText(label('Did you mean Ahmad Hassan?', 'هل تقصد أحمد حسن؟'))
    expect(writes).toBe(0)
    const previewChecks = checks
    const popup = page.getByRole('alertdialog', {
      name: label('Is this name a typo?', 'هل يوجد خطأ إملائي في الاسم؟'),
    })
    await save.click()
    if (flow === 'add')
      await testInfo.attach('near-match', {
        body: await page.screenshot(),
        contentType: 'image/png',
      })
    await expect(popup.getByRole('link', { name: existing.name })).toHaveAttribute(
      'href',
      new RegExp(`student=${existing.studentId}`),
    )
    await expect(popup.getByText(label('Unassigned', 'غير معين'), { exact: true })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    expect(writes).toBe(0)
    await popup
      .getByRole('button', { name: label('Yes, it’s a typo', 'نعم، يوجد خطأ إملائي') })
      .click()
    await expect(popup).toHaveCount(0)
    await expect(first).toBeFocused()
    await expect(first).toHaveValue(firstName)
    expect(writes).toBe(0)
    await save.click()
    await popup
      .getByRole('button', { name: label('No, it’s a different person', 'لا، هذا طالب آخر') })
      .click()
    await expect(save).toHaveCount(0)
    expect(checks).toBe(previewChecks + 2)
    expect(writes).toBe(1)
  })
}

for (const language of ['en', 'ar'] as const) {
  test(`administrators review possible duplicates in the roster (${language}) @landscape`, async ({
    page,
  }, testInfo) => {
    await page.addInitScript(
      (language) => localStorage.setItem('halaqa-language-preference', language),
      language,
    )
    const { students } = await mockSyntheticNotebook(page, {
      seedDefaultCourse: false,
      names: [
        'نور المثال',
        'عبد النور التجريبي',
        'نور المثال',
        'عبدالنور التجريبي',
        'فريد المثال',
        'فريد المثال',
      ],
    })
    students[5].active = false
    await page.goto('/?page=app&tab=roster')
    const rows = page.locator('.roster-table tbody tr')
    await expect(rows).toHaveCount(5)
    const capture = async (name: string) => {
      await testInfo.attach(name, { body: await page.screenshot(), contentType: 'image/png' })
    }
    const status = page.getByRole('combobox', {
      name: language === 'ar' ? 'حالة الطلاب' : 'Student status',
    })
    await status.selectOption('duplicates')
    await expect(rows).toHaveCount(4)
    await expect(page.locator('.roster-count strong')).toHaveText('4')
    await expect(rows).toHaveText([
      /نور المثال/,
      /نور المثال/,
      /عبد النور التجريبي/,
      /عبدالنور التجريبي/,
    ])
    await expect(rows.nth(0)).toContainText('100.0%')
    await expect(rows.nth(1)).toContainText('0.0%')
    await capture('roster')
    await rows.last().scrollIntoViewIfNeeded()
    await capture('records')
    for (const [row, index] of [
      [0, 0],
      [1, 2],
    ]) {
      await rows.nth(row).locator('.roster-student-name button').click()
      await expect(page).toHaveURL(new RegExp(`student=${students[index].studentId}`))
      await page.goBack()
      await expect(status).toHaveValue('duplicates')
    }
    await status.selectOption('active')
    await expect(rows).toHaveCount(5)
    await page.context().setOffline(true)
    await status.selectOption('duplicates')
    await expect(rows).toHaveCount(4)
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true)
  })
}

test('teachers ignore the possible duplicates filter in a shared URL', async ({ page }) => {
  await mockSyntheticNotebook(page, {
    role: 'teacher',
    seedDefaultCourse: false,
    names: ['Sample One', 'Sample One', 'Sample Two'],
  })
  await page.goto('/?page=app&tab=roster&rosterStudentStatus=duplicates')
  await expect(page.locator('.roster-table tbody tr')).toHaveCount(3)
  await expect(page.locator('option[value="duplicates"]')).toHaveCount(0)
})
