import { expect, type Page, type TestInfo } from '@playwright/test'
import { z } from 'zod'
import { photoColors, stripedProfilePhoto } from './profilePhotoFixture'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

const change = z.strictObject({
  kind: z.enum(['student', 'teacher']),
  id: z.uuid(),
  image: z.string().max(120_000).startsWith('data:image/jpeg;base64,').nullable(),
})

export async function verifyRosterPhotos(page: Page, info: TestInfo, language: 'en' | 'ar') {
  const ar = language === 'ar'
  if (info.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 812 })
  await page.addInitScript(
    (value) => localStorage.setItem('halaqa-language-preference', value),
    language,
  )
  const { students, teacher } = await mockSyntheticNotebook(page, {
    phone: '+12025550123',
    names: ar ? ['نديم الحربي', 'أحمد سالم'] : ['Nadim Harbi', 'Ahmad Salem'],
  })
  const ids = { student: students[0].studentId, teacher: crypto.randomUUID() }
  const teacherName = ar ? 'المعلم يوسف' : 'Teacher Yusuf'
  await page.route('**/api/admin', (route) =>
    route.fulfill({
      json: {
        accounts: [],
        teachers: [],
        students: [],
        teacherDirectory: [
          { teacherId: ids.teacher, name: teacherName, groups: [], approvedAccess: false },
        ],
      },
    }),
  )
  const photos = new Map<string, string>()
  const reads: string[] = []
  await page.route('**/api/roster-photos?*', (route) => {
    const query = new URL(route.request().url()).searchParams
    const kind = change.shape.kind.parse(query.get('kind'))
    const id = query.get('id')
    if (id) reads.push(id)
    return route.fulfill({
      json: id
        ? { image: photos.get(id) ?? null }
        : { ids: photos.has(ids[kind]) ? [ids[kind]] : [] },
    })
  })
  let reject = true
  await page.route('**/api/admin/roster-photos', (route) => {
    const request = route.request()
    expect(request.method()).toBe('POST')
    expect(request.headers()['x-user-id']).toBe(teacher.id)
    const { kind, id, image } = change.parse(request.postDataJSON())
    expect(id).toBe(ids[kind])
    if (reject) {
      reject = false
      return route.fulfill({ status: 503 })
    }
    if (image) photos.set(id, image)
    else photos.delete(id)
    return route.fulfill({ json: { ok: true } })
  })
  const capture = async (label: string) => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
      true,
    )
    await info.attach(label + '-' + language, {
      body: await page.screenshot({ scale: 'css', animations: 'disabled' }),
      contentType: 'image/png',
    })
  }
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const profile = button(ar ? 'الصورة الشخصية' : 'Profile photo')
  const save = button(ar ? 'حفظ الصورة' : 'Save photo')
  const dialog = page.getByRole('dialog').last()
  const studentUrl = `/?page=app&view=student&student=${ids.student}&course=${courseId}`
  const listUrl = `/?page=app&tab=roster&course=${courseId}`
  const teachersUrl = '/?page=app&view=settings&settingsSection=teachers'
  const portrait = page.locator('.student-details-overview img')
  await page.goto(studentUrl)
  await expect(profile).toBeVisible()
  await expect(portrait).toHaveCount(0)
  await profile.click()
  const camera = button(ar ? 'التقاط صورة' : 'Take photo')
  const upload = button(ar ? 'اختيار صورة' : 'Choose photo')
  await expect(camera).toBeVisible()
  await expect(upload).toBeVisible()
  await capture('photo-sources')
  const photo = await stripedProfilePhoto(page)
  await dialog.locator('input[type=file]:not([capture])').setInputFiles({
    ...photo,
    buffer: Buffer.from('not an image'),
  })
  await expect(dialog.getByRole('alert')).toBeVisible()
  const chooser = page.waitForEvent('filechooser')
  await upload.click()
  await (await chooser).setFiles(photo)
  await expect(save).toBeEnabled()
  await capture('photo-crop')
  expect(photos.size).toBe(0)
  await save.click()
  await expect(dialog.getByRole('alert')).toBeVisible()
  expect(photos.size).toBe(0)
  await save.click()
  await expect(dialog).toHaveCount(0)
  await expect(portrait).toBeVisible()
  await page.reload()
  await expect(portrait).toBeVisible()
  expect(await photoColors(portrait)).toEqual(['red', 'green', 'blue'])
  await capture('student-photo')
  await page.goto(listUrl)
  await expect(page.locator('.roster-students-table img')).toHaveCount(1)
  expect(reads).not.toContain(students[1].studentId)
  await capture('student-list')
  await page.goto(teachersUrl)
  await button(teacherName).click()
  const name = page.getByLabel(ar ? 'الاسم' : 'Name', { exact: true })
  await name.fill('Draft')
  await profile.click()
  const captureFile = page.waitForEvent('filechooser')
  await camera.click()
  const picker = await captureFile
  expect(await picker.element().getAttribute('capture')).toBe('environment')
  await picker.setFiles(photo)
  await save.click()
  await expect(dialog).toHaveCount(0)
  await expect(name).toHaveValue('Draft')
  expect(photos.size).toBe(2)
  await capture('teacher-photo')
  await page.goto(teachersUrl)
  await expect(page.locator('.teacher-profiles-table img')).toBeVisible()
  await page.goto(studentUrl)
  const remove = button(ar ? 'إزالة الصورة' : 'Remove photo')
  await profile.click()
  await remove.click()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(portrait).toBeVisible()
  await profile.click()
  await remove.click()
  await save.click()
  await expect(dialog).toHaveCount(0)
  await expect(portrait).toHaveCount(0)
  expect([...photos.keys()]).toEqual([ids.teacher])
}
