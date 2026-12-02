import { expect, test } from '@playwright/test'
import { neonAdminStudentSchema, type StudentNameError } from '../shared/neon'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

test('student creation preserves the draft and qualifies only colliding names', async ({
  page,
}, testInfo) => {
  const ar = testInfo.project.name === 'mobile'
  const label = (en: string, arabic: string) => (ar ? arabic : en)
  await page.setViewportSize({ width: ar ? 320 : 1440, height: 844 })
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
  const legacyLast = label('Example', 'تجريبي')
  const legacyFather = label('Older Parent', 'والد قديم')
  const legacyName = `${legacyFirst} ${legacyLast} (${legacyFather})`
  const unshownFather = label('Unshown Parent', 'اسم أب مخفي')
  const { students, enrollments } = await mockSyntheticNotebook(page, {
    names: [name, `${unique} ${lastName}`, legacyName],
    studentDetails: [
      { firstName, lastName, birthYear: 2010 },
      { firstName: unique, lastName },
      { firstName: legacyName, lastName: '' },
    ],
  })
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
    const error: StudentNameError | null = !body.fatherName
      ? 'student_father_name_required'
      : body.birthYear === null
        ? 'student_birth_year_required'
        : body.birthYear === 2010
          ? 'student_name_duplicate'
          : null
    if (error) return route.fulfill({ status: 409, json: { error } })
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
  await expect(form).toHaveCount(0)
  expect(calls).toHaveLength(4)
  expect(new Set(calls).size).toBe(1)
  const studentId = calls[0]
  const display = `${name} (${fatherName}, 2011)`
  const attendanceName = `${firstName} ${fatherName} ${lastName}`
  await page.goto(`/?page=app&tab=attendance&course=${courseId}`)
  const attendance = page.getByRole('region', { name: label('Attendance list', 'قائمة الحضور') })
  const student = attendance.getByRole('button', { name: `${attendanceName}, 2011`, exact: true })
  await expect(student).toBeVisible()
  await expect(attendance.getByText(`${attendanceName}, 2010`, { exact: true })).toBeVisible()
  await expect(attendance.getByText(`${unique} ${lastName}`, { exact: true })).toBeVisible()
  await expect(attendance.getByText(unshownFather, { exact: false })).toHaveCount(0)
  await expect(
    attendance.getByRole('button', {
      name: `${legacyFirst} ${legacyFather} ${legacyLast}`,
      exact: true,
    }),
  ).toBeVisible()
  await expect(attendance.getByText(legacyName, { exact: true })).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  const search = page.getByRole('searchbox', { name: label('Find a student', 'ابحث عن طالب') })
  await search.fill(`${attendanceName}, 2011`)
  await expect(attendance.getByText(`${attendanceName}, 2010`, { exact: true })).toHaveCount(0)
  await search.fill(display)
  await expect(student).toBeVisible()
  await student.click()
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
