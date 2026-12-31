import { offlineCheckpoint } from './offlineCheckpoint'
import { mockSyntheticNotebook } from './syntheticNotebook'
import { clickAccountAction } from './profileActions'
import { expect, test } from '@playwright/test'
import { expectMobileBack } from './headerLayout'
import { mkdir } from 'node:fs/promises'
import { photoColors, stripedProfilePhoto } from './profilePhotoFixture'

test(
  'profile menu preserves the attendance mark and dismisses',
  { tag: '@offline' },
  async ({ page }) => {
    await mockSyntheticNotebook(page)
    await page.goto('/?page=app')
    const offline = await offlineCheckpoint(page)
    await page.getByRole('button', { name: 'Attendance', exact: true }).click()
    const attendance = page.getByRole('group', { name: / Omar$/ })
    await attendance.getByRole('button', { name: 'present', exact: true }).click()
    const trigger = page.locator('.profile-trigger')
    await expect(trigger.locator('svg')).toBeVisible()
    await trigger.click()
    await page
      .getByRole('button', { name: '\u0627\u0644\u0639\u0631\u0628\u064a\u0629', exact: true })
      .click()
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl')
    const menu = await page.locator('.profile-panel').boundingBox()
    expect(menu?.x).toBeGreaterThanOrEqual(0)
    expect(menu ? menu.x + menu.width : Infinity).toBeLessThanOrEqual(
      page.viewportSize()?.width ?? 0,
    )
    await expect(attendance.getByRole('button', { pressed: true })).toHaveAccessibleName('حاضر')
    await page.keyboard.press('Escape')
    await expect(page.locator('.profile-panel')).toHaveCount(0)
    await expect(trigger).toBeFocused()
    await trigger.click()
    await page.locator('main').click({ position: { x: 5, y: 5 } })
    await expect(page.locator('.profile-panel')).toHaveCount(0)
    await trigger.click()
    await clickAccountAction(page, 'English')
    await clickAccountAction(page, 'Sign out')
    if (offline) {
      await expect(page.getByRole('alert')).toContainText('Could not confirm sign-out')
      await expect(attendance).toHaveCount(0)
    } else {
      await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
    }
  },
)

for (const role of ['administrator', 'teacher', 'student']) {
  test(`${role} can update their own profile and preferences`, async ({
    page,
    isMobile,
  }, testInfo) => {
    if (isMobile) await page.setViewportSize({ width: 320, height: 800 })
    let name = 'Synthetic User'
    let image: string | null = null
    let failNext = false
    const userId = '10000000-0000-4000-8000-000000000001'
    await page.route('**/api/auth/**', async (route) => {
      if (new URL(route.request().url()).pathname.endsWith('/update-user')) {
        if (failNext) {
          failNext = false
          return route.fulfill({ status: 500, json: { message: 'Synthetic failure' } })
        }
        const body = route.request().postDataJSON()
        name = body.name
        if ('image' in body) image = body.image
        return route.fulfill({ json: { status: true } })
      }
      const now = new Date().toISOString()
      return route.fulfill({
        json: {
          user: {
            id: userId,
            name,
            image,
            email: 'synthetic@example.test',
            emailVerified: true,
            createdAt: now,
            updatedAt: now,
          },
          session: {
            id: 'session',
            userId,
            token: 'synthetic',
            expiresAt: new Date(Date.now() + 3600000).toISOString(),
            createdAt: now,
            updatedAt: now,
          },
        },
      })
    })
    await page.route('**/api/me', (route) =>
      route.fulfill({
        json: {
          account: {
            role,
            id: userId,
            name: 'Synthetic User',
            canRead: true,
            canWrite: role !== 'student',
            expiresAt: null,
          },
        },
      }),
    )
    if (role === 'student')
      await page.route('**/api/student/attendance', (route) =>
        route.fulfill({
          json: { student: { studentId: userId, name, group: '' }, courses: [], attendance: [] },
        }),
      )
    await page.goto('/?page=app&view=profile')
    await expect(page.getByRole('heading', { name: 'Profile settings' })).toBeVisible()
    if (isMobile)
      await expectMobileBack(
        page,
        role === 'student' ? 'Back to my attendance' : 'Back to workspace',
      )
    await page.getByLabel('Name', { exact: true }).fill('Updated User')
    await page.getByLabel('Choose photo').setInputFiles({
      name: 'invalid.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('not an image'),
    })
    await expect(page.getByRole('alert')).toContainText('Choose a PNG')
    const png = await page.evaluate(() => {
      const canvas = document.createElement('canvas')
      canvas.width = 2
      canvas.height = 2
      const context = canvas.getContext('2d')
      if (!context) throw new Error('Could not create a synthetic photo')
      context.fillStyle = '#66714d'
      context.fillRect(0, 0, canvas.width, canvas.height)
      return canvas.toDataURL('image/png').split(',')[1]
    })
    await page.getByLabel('Choose photo').setInputFiles({
      name: 'portrait.png',
      mimeType: 'image/png',
      buffer: Buffer.from(png, 'base64'),
    })
    const editor = page.getByRole('dialog', { name: 'Edit photo' })
    await editor.getByRole('button', { name: 'Apply' }).click()
    const preview = page.locator('.profile-photo img')
    await expect(preview).toBeVisible()
    const uploadedImage = await preview.getAttribute('src')
    if (!uploadedImage) throw new Error('Missing uploaded photo')
    const camera = page.getByLabel('Take photo')
    await expect(camera).toHaveAttribute('accept', 'image/*')
    await expect(camera).toHaveAttribute('capture', 'user')
    await camera.dispatchEvent('cancel')
    await expect(preview).toHaveAttribute('src', uploadedImage)
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), camera.click()])
    await chooser.setFiles(await stripedProfilePhoto(page))
    await editor.getByRole('button', { name: 'Cancel' }).click()
    await expect(preview).toHaveAttribute('src', uploadedImage)
    await camera.setInputFiles(await stripedProfilePhoto(page))
    await editor.getByRole('button', { name: 'Apply' }).click()
    await expect(preview).not.toHaveAttribute('src', uploadedImage)
    const capturedImage = await preview.getAttribute('src')
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByRole('status')).toContainText('Profile saved')
    expect(name).toBe('Updated User')
    expect(image).toMatch(/^data:image\/jpeg;base64,/)
    expect(image).toBe(capturedImage)
    await page.reload()
    await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Updated User')
    await expect(preview).toHaveAttribute('src', image ?? '')
    const edit = page.getByRole('button', { name: 'Edit photo' })
    const editSize = await edit.boundingBox()
    expect(editSize?.width).toBeGreaterThanOrEqual(44)
    expect(editSize?.height).toBeGreaterThanOrEqual(44)
    await expect(edit).toHaveAttribute('title', 'Edit photo')
    await edit.click()
    const zoom = editor.getByRole('slider', { name: 'Zoom' })
    await zoom.press('End')
    const canvas = editor.locator('canvas')
    await expect.poll(() => photoColors(canvas)).toEqual(['green', 'green', 'green'])
    const centered = await canvas.evaluate((element: HTMLCanvasElement) => element.toDataURL())
    await canvas.press('ArrowRight')
    await expect
      .poll(() => canvas.evaluate((element: HTMLCanvasElement) => element.toDataURL()))
      .not.toBe(centered)
    if (role === 'administrator')
      await testInfo.attach('profile-photo-editor-en', {
        body: await page.screenshot({ scale: 'css' }),
        contentType: 'image/png',
      })
    await page.keyboard.press('Escape')
    await expect(editor).toHaveCount(0)
    await expect(edit).toBeFocused()
    await expect(preview).toHaveAttribute('src', capturedImage ?? '')
    await edit.click()
    await zoom.press('End')
    await editor.getByRole('button', { name: 'Apply' }).click()
    expect(image).toBe(capturedImage)
    await expect.poll(() => photoColors(preview)).toEqual(['green', 'green', 'green'])
    const cropped = await preview.getAttribute('src')
    expect(cropped).not.toBe(capturedImage)
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByRole('status')).toContainText('Profile saved')
    expect(image).toBe(cropped)
    await page.reload()
    await expect(preview).toHaveAttribute('src', cropped ?? '')
    if (role === 'administrator') {
      await clickAccountAction(page, 'العربية')
      await expect(page.locator('html')).toHaveAttribute('dir', 'rtl')
      const arabicEdit = page.getByRole('button', { name: 'تعديل الصورة' })
      await expect(arabicEdit).toHaveAttribute('title', 'تعديل الصورة')
      await arabicEdit.click()
      const arabicEditor = page.getByRole('dialog', { name: 'تعديل الصورة' })
      await arabicEditor.getByRole('slider', { name: 'التكبير' }).press('End')
      await expect(arabicEditor.getByRole('button', { name: 'تطبيق' })).toBeInViewport()
      await testInfo.attach('profile-photo-editor-ar', {
        body: await page.screenshot({ scale: 'css' }),
        contentType: 'image/png',
      })
      await arabicEditor.getByRole('button', { name: 'إلغاء' }).click()
      await clickAccountAction(page, 'English')
    }
    const remove = page.getByRole('button', { name: 'Remove photo' })
    await expect(remove.locator('svg')).toBeVisible()
    await remove.click()
    failNext = true
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByRole('alert')).toContainText('Could not save')
    expect(image).not.toBeNull()
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByRole('status')).toContainText('Profile saved')
    expect(image).toBeNull()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    if (role === 'administrator') {
      await mkdir('.artifacts/verification', { recursive: true })
      await page.setViewportSize({ width: 1280, height: 900 })
      for (const label of ['Choose photo', 'Take photo']) {
        const box = await page.getByTitle(label, { exact: true }).boundingBox()
        expect(box?.width).toBeGreaterThanOrEqual(44)
        expect(box?.height).toBeGreaterThanOrEqual(44)
      }
      await page.screenshot({ path: '.artifacts/verification/profile-settings-desktop.png' })
      await page.getByRole('button', { name: 'Profile', exact: true }).click()
      await page.screenshot({ path: '.artifacts/verification/profile-menu-desktop.png' })
      await page.getByRole('button', { name: 'العربية', exact: true }).click()
      await expect(page.getByRole('button', { name: 'English', exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: 'العربية', exact: true })).toHaveCount(0)
      await page.getByRole('button', { name: 'داكن', exact: true }).click()
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
      await page.setViewportSize({ width: 320, height: 800 })
      await page.screenshot({ path: '.artifacts/verification/profile-menu-arabic-dark-phone.png' })
      await page.keyboard.press('Escape')
      for (const label of ['اختيار صورة', 'التقاط صورة']) {
        await expect(page.getByLabel(label)).toBeVisible()
        const box = await page.getByTitle(label, { exact: true }).boundingBox()
        expect(box?.width).toBeGreaterThanOrEqual(44)
        expect(box?.height).toBeGreaterThanOrEqual(44)
      }
      await page.screenshot({
        path: '.artifacts/verification/profile-settings-arabic-dark-phone.png',
      })
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
    }
  })
}
