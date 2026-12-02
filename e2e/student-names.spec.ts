import { expect, test } from '@playwright/test'
import {
  neonAdminStudentSchema,
  type StudentDuplicateCandidate,
  type StudentNameError,
} from '../shared/neon'
import {
  offlineStudentSyncSchema,
  profileFields,
  type EditableProfile,
} from '../shared/offlineStudent'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

test('student creation reviews active and inactive records before an explicit override', async ({
  page,
}, testInfo) => {
  const ar = testInfo.project.name === 'mobile'
  const label = (en: string, arabic: string) => (ar ? arabic : en)
  await page.setViewportSize({ width: ar ? 320 : 1440, height: 844 })
  await page.addInitScript(
    (language) => localStorage.setItem('halaqa-language-preference', language),
    label('en', 'ar'),
  )
  const firstName = label('Synthetic', 'أحمد')
  const storedFirstName = label('Synthetic', 'احمد')
  const lastName = label('Family', 'تجريبي')
  const fatherName = label('Parent', 'والد')
  const name = `${firstName} ${lastName}`
  const unique = label('Unique', 'مختلف')
  const unshownFather = label('Unshown Parent', 'اسم أب مخفي')
  const { students, enrollments } = await mockSyntheticNotebook(page, {
    names: [`${storedFirstName} ${lastName}`, `${unique} ${lastName}`, name],
    studentDetails: [
      { firstName: storedFirstName, lastName, birthYear: 2010 },
      { firstName: unique, lastName },
      { firstName, lastName },
    ],
  })
  students[2].active = false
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
      studentId: students[2].studentId,
      name: students[2].name,
      active: false,
      birthYear: null,
    },
  ]
  const fathers = new Map([
    [students[0].studentId, fatherName],
    [students[1].studentId, unshownFather],
  ])
  const calls: string[] = []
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
  const phone = form.getByLabel(label('WhatsApp number', 'رقم واتساب'))
  const save = form.getByRole('button', { name: label('Save student', 'حفظ الطالب') })
  const alert = form.getByRole('alert')
  const warning = form.getByRole('region', {
    name: label('Students already registered with this name', 'يوجد طلاب مسجلون بهذا الاسم'),
  })
  await expect(father).toHaveCount(0)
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
        name: label(`Open record for ${candidate.name}`, `فتح سجل ${candidate.name}`),
      })
      .and(page.locator(`[href$="student=${candidate.studentId}"]`)),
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
  await expect(father).toHaveAttribute('required', '')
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
  expect(new Set(calls).size).toBe(1)
  const studentId = calls[0]
  const display = `${name} (${fatherName}, 2011)`
  await page.goto(`/?page=app&tab=attendance&course=${courseId}`)
  const attendance = page.getByRole('region', { name: label('Attendance list', 'قائمة الحضور') })
  await expect(attendance.getByRole('button', { name: display, exact: true })).toBeVisible()
  await expect(
    attendance.getByText(`${candidate.name} (${fatherName}, 2010)`, { exact: true }),
  ).toBeVisible()
  await expect(attendance.getByText(`${unique} ${lastName}`, { exact: true })).toBeVisible()
  await expect(attendance.getByText(unshownFather, { exact: false })).toHaveCount(0)
  await attendance.getByRole('button', { name: display, exact: true }).click()
  await expect(page.locator('.student-detail-name')).toHaveText(display)
  await expect(page).toHaveURL(new RegExp(`student=${studentId}`))
  await page.goto('/?page=app&tab=roster&course=all')
  const roster = page.getByRole('region', { name: label('Student list', 'قائمة الطلاب') })
  const row = roster.locator(`tr[data-student-id="${studentId}"]`)
  await expect(
    ar
      ? row.getByText(display, { exact: true })
      : row.getByText(`${lastName} (${fatherName}, 2011)`, { exact: true }),
  ).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  if (ar)
    expect(await roster.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    )
  await page.goto(`/?page=app&view=courses&courseView=students&course=${courseId}`)
  const membership = page.getByRole('region', { name: label('Course students', 'طلاب الدورة') })
  await expect(
    membership.getByRole('switch', { name: `${label('Enrolled', 'مسجل')}: ${display}` }),
  ).toBeChecked()
  await page.goto(`/?page=app&view=edit-student&student=${studentId}`)
  await expect(last).toHaveValue(lastName)
  await expect(father).toHaveValue(fatherName)
  await expect(year).toHaveValue('2011')
})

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
      json: { accounts: [], teachers: [], students: [{ ...students[0], teacherId: null }] },
    }),
  )
  let added = 0
  await page.route('**/api/admin/students/attendance', (route) => {
    const value = neonAdminStudentSchema.parse(route.request().postDataJSON().student)
    expect(value).toMatchObject({ firstName: 'احمد', lastName: 'علي', active: true })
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
  const save = form.getByRole('button', { name: ar ? 'حفظ الطالب' : 'Save student' })
  await expect(save).toBeEnabled()
  await save.click()
  await expect(form).toHaveCount(0)
  expect(added).toBe(1)
})

test('teacher rename requires confirmation and retains the original profile until approved', async ({
  page,
}, testInfo) => {
  const ar = testInfo.project.name === 'mobile'
  await page.addInitScript(
    (language) => localStorage.setItem('halaqa-language-preference', language),
    ar ? 'ar' : 'en',
  )
  const { students } = await mockSyntheticNotebook(page, {
    names: ['أحمد علي', 'Zayd Ali'],
    studentDetails: [
      { firstName: 'أحمد', lastName: 'علي' },
      { firstName: 'Zayd', lastName: 'Ali' },
    ],
    role: 'teacher',
  })
  const [existing, editing] = students
  const submitted: string[] = []
  let profile: EditableProfile = {
    firstName: 'Zayd',
    lastName: 'Ali',
    whatsapp: null,
    location: null,
    birthYear: null,
  }
  await page.route('**/api/student/sync', (route) => {
    const { operation } = offlineStudentSyncSchema.parse(route.request().postDataJSON())
    if (operation.kind !== 'profile-v1') throw new Error('Expected profile edit')
    submitted.push(operation.id)
    if (operation.changes.firstName)
      expect(operation.changes).toMatchObject({ firstName: 'احمد', lastName: 'علي' })
    if (operation.changes.firstName && !operation.allowDuplicate)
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
    expect(operation.expected).toMatchObject(
      Object.fromEntries(
        profileFields
          .filter((field) => operation.changes[field] !== undefined)
          .map((field) => [field, profile[field]]),
      ),
    )
    profile = { ...profile, ...operation.changes }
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
  await form.getByRole('button', { name: ar ? 'حفظ' : 'Save', exact: true }).click()
  const confirm = form.getByRole('button', {
    name: ar ? 'حفظ الاسم رغم التطابق' : 'Save name anyway',
  })
  await expect(confirm).toBeVisible()
  await expect(page.locator('.student-detail-name')).toHaveText('Zayd Ali')
  expect(submitted).toHaveLength(1)
  if (ar) {
    await page.reload()
    await page.getByRole('button', { name: 'تعديل الطالب' }).click()
    await form.getByLabel('المنطقة').fill('Newer draft')
    await form.getByRole('button', { name: 'حفظ', exact: true }).click()
    await expect(form).toHaveCount(0)
    expect(submitted).toHaveLength(1)
    await page.goto('/?page=app&view=changes')
    await expect(page.getByRole('heading', { name: 'تغييراتي' })).toBeVisible()
    await page.getByRole('button', { name: 'حفظ الاسم رغم التطابق' }).click()
    await expect(page.getByText('لا توجد تغييرات بانتظار المزامنة.')).toBeVisible()
    await page.goto(`/?page=app&view=student&student=${editing.studentId}`)
  } else await confirm.click()
  await expect(form).toHaveCount(0)
  await expect(page.locator('.student-detail-name')).toHaveText('احمد علي')
  if (ar) await expect(page.getByText('Newer draft', { exact: true })).toBeVisible()
  expect(new Set(submitted).size).toBe(ar ? 3 : 2)
})
