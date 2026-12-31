import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { z } from 'zod'

// Keep these IDs aligned with fixture.sql. The synthetic rows are shared by the audit.
function fixtureId(label) {
  const hash = createHash('md5').update(label).digest('hex')
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20)}`
}

const courseId = fixtureId('course-1')
const studentId = fixtureId('student-1')
const learner = 'Fixture learner 0001'
const courseName = 'Fixture course 1'
const fixtureDate = '2026-10-31'
export const studentCalendarDay = (page) =>
  page.locator(`.student-calendar-grid time[datetime="${fixtureDate}"]`)
const workspace = '/?page=app'
const attendance = (date = fixtureDate) =>
  `${workspace}&tab=attendance&course=${courseId}&date=${date}`
const student = (date = fixtureDate, id = studentId) =>
  `${workspace}&view=student&course=${courseId}&student=${id}&date=${date}`
const course = (view = '') =>
  `${workspace}&view=courses${view ? `&course=${courseId}&courseView=${view}` : ''}`
const points = (view, add = false) =>
  `${workspace}&view=points&course=${courseId}&pointsView=${view}${add ? '&pointsAction=add' : ''}`
const settings = (section) => `${workspace}&view=settings&settingsSection=${section}`
const summary = `${workspace}&tab=summary&course=${courseId}`
const nav = (page) => page.getByRole('navigation', { name: 'Main navigation' })
const button = (page, name) => page.getByRole('button', { name, exact: true })
const heading = (page, name) => page.getByRole('heading', { name })
const exact = (page, text) => page.getByText(text, { exact: true })
const field = (page, name) => page.getByLabel(name, { exact: true })
const save = (page) => button(page, 'Save').click()
const profile = (page) => button(page, 'Profile').click()
const mark = (page, status) => button(page.getByLabel(`Attendance for ${learner}`), status)
const notes = (page) => page.getByRole('region', { name: 'Student notes' })
const findStudent = (page) => page.getByRole('searchbox', { name: 'Find a student' })
const membership = (page, name = learner) => page.getByRole('switch', { name: `Enrolled: ${name}` })
const materials = (page) => field(page, `Folder received: ${learner}`)
const pending = (page) => page.getByRole('status').filter({ hasText: /1 pending changes/ })
const offlineStatus = (page) => page.getByRole('status').filter({ hasText: /^Offline/ })
const waitForOffline = (page, verify) => verify(offlineStatus(page)).toBeVisible()

function cached(id, role, url, exercise, ready = exercise) {
  return {
    id,
    role,
    requirement: 'cached interaction',
    flow({ open }) {
      const interact = async (page, verify) => {
        await open(page, url)
        await exercise(page, verify)
      }
      return {
        async prepare(page, verify) {
          await open(page, url)
          await ready(page, verify)
        },
        offline: interact,
        reconnect: interact,
      }
    },
  }
}

function mutation(id, role, make) {
  return {
    id,
    role,
    requirement: 'local commit, durable restart and server delivery',
    flow(data) {
      const { setup, submit, local, read, server = read, replayPath, disconnected } = make(data)
      const apply = async (page, verify) => {
        await submit(page)
        await local(page, verify)
      }
      return {
        prepare: setup,
        offline: apply,
        async cold(page, verify) {
          await setup(page, verify)
          await apply(page, verify)
        },
        persist: read,
        server,
        replayPath,
        disconnected,
      }
    },
  }
}

function connectionRequired(id, role, url, available, unavailable) {
  return {
    id,
    role,
    requirement: 'connection required with no misleading success',
    flow({ open }) {
      const openAndCheck = (assert) => async (page, verify) => {
        await open(page, url)
        await assert(page, verify)
      }
      return {
        prepare: openAndCheck(available),
        cold: openAndCheck(unavailable),
        stalled: openAndCheck(unavailable),
        offline: unavailable,
        reconnect: openAndCheck(available),
      }
    },
  }
}

const notebookEvents = z.object({
  events: z.array(z.object({ payload: z.record(z.string(), z.unknown()) })),
})

async function countEvents(page, verify, predicate, expected, role = 'teacher') {
  await verify
    .poll(async () => {
      const response = await page.request.get('/api/notebook', {
        headers: { 'x-user-id': fixtureId(role === 'teacher' ? 'staff-login-1' : 'staff-login-0') },
      })
      if (!response.ok()) throw new Error(`Notebook readback HTTP ${response.status()}`)
      const snapshot = notebookEvents.parse(await response.json())
      return snapshot.events.filter(({ payload }) => predicate(payload)).length
    })
    .toBe(expected)
}

function attendanceMutation(status, clear = false) {
  return mutation(
    clear ? 'attendance-clear' : `attendance-${status}`,
    'teacher',
    ({ index, open }) => {
      const date = clear
        ? `2026-10-${29 - (index % 3)}`
        : new Date(Date.UTC(2026, 10, index + 2)).toISOString().slice(0, 10)
      const url = status === 'excused' ? student(date) : attendance(date)
      const control = (page) =>
        status === 'excused'
          ? button(page.getByRole('region', { name: 'Attendance', exact: true }), status)
          : mark(page, status)
      const verifyMark = (page, verify) =>
        verify(control(page)).toHaveAttribute('aria-pressed', clear ? 'false' : 'true')
      return {
        replayPath: status === 'present' && !clear ? '/api/attendance/sync' : undefined,
        disconnected: waitForOffline,
        async setup(page, verify) {
          await open(page, url)
          await verify(control(page)).toBeEnabled()
          await verify(control(page)).toHaveAttribute('aria-pressed', clear ? 'true' : 'false')
        },
        async submit(page) {
          await control(page).click()
          await button(page, 'Record for this date').click()
        },
        async local(page, verify) {
          await verifyMark(page, verify)
          if (!(await page.evaluate(() => navigator.onLine)))
            await verify(pending(page)).toBeVisible()
        },
        async read(page, verify) {
          await open(page, url)
          await verifyMark(page, verify)
        },
        async server(page, verify) {
          await countEvents(
            page,
            verify,
            (payload) =>
              payload.kind === 'attendance' &&
              payload.studentId === studentId &&
              payload.enrollmentId === fixtureId('enrollment-1-0') &&
              payload.date === date &&
              payload.status === (clear ? null : status),
            1,
          )
          await open(page, url)
          await verifyMark(page, verify)
        },
      }
    },
  )
}

function pointsMutation(view) {
  return mutation(`points-${view}`, 'administrator', ({ index, value, open }) => {
    const pageNumber = String(101 + index)
    const recorded = view === 'manual' ? value : view === 'pages' ? pageNumber : '91'
    return {
      async setup(page, verify) {
        await open(page, points(view, true))
        const picker = page.getByRole('combobox', { name: 'Student', exact: true })
        await picker.fill(learner)
        await picker.press('Enter')
        await verify(page.getByLabel('Change course', { exact: true })).toHaveAttribute(
          'title',
          courseName,
        )
        if (view === 'pages') {
          await field(page, 'From page or surah').fill(pageNumber)
          await field(page, 'To page or surah').fill(pageNumber)
        } else if (view === 'manual') {
          await field(page, 'Points').fill('7')
          await field(page, 'Reason').fill(value)
        } else {
          await field(page, 'Assessment').fill(value)
          await field(page, 'Mark (optional)').fill(recorded)
        }
        await verify(button(page, 'Save')).toBeEnabled()
      },
      submit: save,
      local: (page, verify) => verify(page.getByText(/^Saved( on this device)?\.$/)).toBeVisible(),
      async read(page, verify) {
        await open(page, points(view))
        await verify(exact(page, recorded)).toHaveCount(1)
      },
    }
  })
}

function courseEditor(create) {
  return mutation(
    create ? 'course-create' : 'course-edit',
    'administrator',
    ({ index, value, open }) => {
      const id = fixtureId(`course-${2 + (index % 3)}`)
      const record = (page, verify) => verify(exact(page, value).first()).toBeVisible()
      return {
        async setup(page, verify) {
          await open(
            page,
            create ? `${course()}&courseView=create` : `${course()}&courseView=edit&course=${id}`,
          )
          await field(page, 'Course name').fill(value)
          await verify(button(page, 'Save course')).toBeEnabled()
        },
        submit: (page) => button(page, 'Save course').click(),
        local: record,
        async read(page, verify) {
          await open(page, course())
          await record(page, verify)
        },
      }
    },
  )
}

function rosterCreate(inCourse) {
  return mutation(
    inCourse ? 'course-add-student' : 'roster-add-student',
    'administrator',
    ({ value, open }) => {
      const name = `${value} Learner`
      return {
        async setup(page, verify) {
          await open(page, `${workspace}&view=add-student${inCourse ? `&course=${courseId}` : ''}`)
          await field(page, 'First name').fill(value)
          await field(page, 'Last name').fill('Learner')
          await verify(button(page, 'Save student')).toBeEnabled()
        },
        submit: (page) => button(page, 'Save student').click(),
        local: (page, verify) => verify(button(page, 'Save student')).toHaveCount(0),
        async read(page, verify) {
          await open(page, inCourse ? course('students') : `${workspace}&tab=roster&course=all`)
          await findStudent(page).fill(name)
          if (inCourse) await verify(membership(page, name)).toBeChecked()
          else
            await verify(
              button(page, `Open student: ${name}`).or(button(page, value)),
            ).toBeVisible()
        },
      }
    },
  )
}

function addStudentAndMarkPresent() {
  return mutation('attendance-add-student-present', 'administrator', ({ value, open }) => {
    const name = `${value} Learner`
    const mark = (page) => button(page.getByLabel(`Attendance for ${name}`), 'present')
    return {
      async setup(page, verify) {
        await open(page, `${workspace}&tab=attendance&course=${courseId}`)
        await button(page, 'Add student').click()
        await field(page, 'First name').fill(value)
        await field(page, 'Last name').fill('Learner')
        await verify(button(page, 'Save student')).toBeEnabled()
      },
      submit: (page) => button(page, 'Save student').click(),
      local: (page, verify) => verify(mark(page)).toHaveAttribute('aria-pressed', 'true'),
      async read(page, verify) {
        await open(page, `${workspace}&tab=attendance&course=${courseId}`)
        await findStudent(page).fill(name)
        await verify(mark(page)).toHaveAttribute('aria-pressed', 'true')
      },
    }
  })
}

function enrollmentMutation(id, control, submit, verifyValue, studentName = learner) {
  return mutation(id, 'administrator', ({ open }) => {
    const assert = (page, verify) => verifyValue(verify(control(page)))
    const load = async (page) => {
      await open(page, course('students'))
      await findStudent(page).fill(studentName)
      if (page.viewportSize().width <= 1024 && !['course-enroll', 'course-withdraw'].includes(id))
        await button(page, 'Group and materials · ' + studentName).click()
    }
    return {
      async setup(page, verify) {
        await load(page)
        await verify(control(page)).toBeEnabled()
        await verifyValue(verify(control(page)).not)
      },
      submit: (page) => submit(control(page)),
      local: assert,
      async read(page, verify) {
        await load(page)
        await assert(page, verify)
      },
    }
  })
}

function courseStatus(close) {
  return mutation(close ? 'course-close' : 'course-reopen', 'administrator', ({ open }) => {
    const name = `Fixture course ${close ? 7 : 8}`
    const row = (page) => page.getByRole('row').filter({ hasText: name })
    const action = (page) => button(row(page), close ? 'Close course' : 'Reopen course')
    return {
      async setup(page, verify) {
        await open(page, course())
        await verify(row(page)).toContainText(close ? 'Open' : 'Closed')
        if (!(await action(page).isVisible()))
          await button(row(page), `Actions for ${name}`).click()
        await verify(action(page)).toBeEnabled()
      },
      submit: (page) => action(page).click(),
      local: (page, verify) => verify(row(page)).toContainText(close ? 'Closed' : 'Open'),
      async read(page, verify) {
        await open(page, course())
        await verify(row(page)).toContainText(close ? 'Closed' : 'Open')
      },
    }
  })
}

function studentEditor(id, apply, assert) {
  return mutation(id, 'administrator', ({ open, value }) => {
    const url = `${workspace}&view=edit-student&course=all&student=${fixtureId('student-17')}`
    return {
      async setup(page) {
        await open(page, url)
        await apply(page, value)
      },
      submit: (page) => button(page, 'Save student').click(),
      local: (page, verify) => verify(button(page, 'Save student')).toHaveCount(0),
      async read(page, verify) {
        await open(page, url)
        await assert(page, verify, value)
      },
    }
  })
}

async function download(page, action, extension, verify) {
  const [file] = await Promise.all([page.waitForEvent('download'), action()])
  verify(file.suggestedFilename()).toMatch(extension)
  verify(await file.failure()).toBeNull()
  return file
}

export const scenarios = [
  cached(
    'dashboard',
    'teacher',
    `${workspace}&course=${courseId}&date=${fixtureDate}`,
    async (page, verify) => {
      await verify(field(page, 'Session date')).toHaveValue(fixtureDate)
      await button(page, 'Take attendance').click()
      await verify(mark(page, 'present')).toBeVisible()
    },
  ),
  cached('attendance-search-date', 'teacher', attendance(), async (page, verify) => {
    await findStudent(page).fill('0001')
    await verify(mark(page, 'present')).toBeVisible()
    await verify(findStudent(page)).toHaveValue('0001')
    await field(page, 'Session date').fill('2026-10-30')
    await verify(field(page, 'Session date')).toHaveValue('2026-10-30')
  }),
  cached('attendance-filters', 'teacher', attendance(), async (page, verify) => {
    await button(page, 'Filter options').first().click()
    await field(page, 'Add filter').selectOption({ label: 'Student' })
    await field(page, 'Filter Student').first().fill('This learner does not exist')
    await verify(mark(page, 'present')).toHaveCount(0)
    await button(page, 'Clear filters').click()
    await button(page, 'Close').click()
    await verify(mark(page, 'present')).toBeVisible()
  }),
  attendanceMutation('present'),
  attendanceMutation('excused'),
  attendanceMutation('present', true),
  mutation('student-note', 'teacher', ({ open, value }) => {
    const recorded = (page, verify) => verify(exact(notes(page), value)).toHaveCount(1)
    return {
      replayPath: '/api/student/sync',
      disconnected: waitForOffline,
      async setup(page) {
        await open(page, student())
        await button(notes(page), 'Add note').click()
        await field(notes(page), 'Note').fill(value)
        await field(notes(page), 'Tags, separated by commas').fill('offline, follow-up')
      },
      submit: (page) => button(notes(page), 'Save note').click(),
      async local(page, verify) {
        await recorded(page, verify)
        await verify(field(notes(page), 'Note')).toHaveCount(0)
        if (!(await page.evaluate(() => navigator.onLine)))
          await verify(pending(page)).toBeVisible()
      },
      async read(page, verify) {
        await open(page, student())
        await recorded(page, verify)
      },
      async server(page, verify) {
        await countEvents(
          page,
          verify,
          (payload) =>
            payload.kind === 'note' && payload.studentId === studentId && payload.text === value,
          1,
        )
        await open(page, student())
        await recorded(page, verify)
      },
    }
  }),
  mutation('student-contact', 'teacher', ({ open, value }) => {
    const url = student(fixtureDate, fixtureId('student-13')).replace(
      `course=${courseId}`,
      'course=all',
    )
    const recorded = async (page, verify) => {
      const meta = page.locator('.student-detail-meta')
      await verify(
        exact(page.locator('.student-detail-name'), 'Updated fixture learner 0013'),
      ).toBeVisible()
      await verify(exact(meta, value)).toBeVisible()
      await verify(exact(meta, '2005')).toBeVisible()
      await verify(page.locator('a[href="https://wa.me/12025550183"]')).toBeVisible()
    }
    return {
      disconnected: waitForOffline,
      async setup(page, verify) {
        await open(page, url)
        await button(page, /^Edit (student|phone)$/).click()
        await field(page, 'First name').fill('Updated fixture learner')
        await field(page, 'Location').fill(value)
        await page.getByRole('combobox', { name: 'Phone label' }).selectOption('motherPhone')
        await field(page, 'Phone number: Mother’s phone').fill('+12025550183')
        const phones = page.locator('.teacher-student-form .student-contact-phones')
        await verify(phones.getByRole('combobox')).toHaveValue('motherPhone')
        await verify(exact(phones.locator('legend'), 'Primary')).toBeVisible()
        await field(page, 'Birth year').fill('2005')
      },
      submit: (page) => button(page.locator('.teacher-student-form'), 'Save changes').click(),
      local: recorded,
      async read(page, verify) {
        await open(page, url)
        await recorded(page, verify)
      },
    }
  }),
  cached('attendance-summary', 'teacher', summary, async (page, verify) => {
    await verify(heading(page, 'Attendance overview')).toBeVisible()
    await verify(exact(page, learner).first()).toBeVisible()
  }),
  cached(
    'attendance-chart-download',
    'teacher',
    summary,
    async (page, verify) => {
      await button(page, 'Export attendance chart').click()
      await verify(heading(page, 'Attendance chart preview')).toBeVisible()
      const png = await download(
        page,
        () => page.getByRole('link', { name: /^Download (this page as )?PNG$/ }).click(),
        /\.png$/,
        verify,
      )
      const bytes = await readFile(await png.path())
      verify(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
    },
    (page, verify) => verify(button(page, 'Export attendance chart')).toBeVisible(),
  ),
  cached(
    'roster-search',
    'teacher',
    `${workspace}&tab=roster&course=${courseId}`,
    async (page, verify) => {
      await findStudent(page).fill(learner)
      await verify(page.getByLabel('Change course', { exact: true })).toHaveAttribute(
        'title',
        courseName,
      )
      await verify(button(page, /^[Oo]pen student/).first()).toBeVisible()
      await verify(exact(page, '0001').or(exact(page, learner)).first()).toBeVisible()
    },
  ),
  cached('student-profile-history', 'teacher', student(), async (page, verify) => {
    await verify(heading(page, 'Student information')).toBeVisible()
    await verify(field(page, 'Session date')).toHaveValue(fixtureDate)
    // fixture.sql seeds this note on day 14. The October 31 note only exists
    // when student-note/reconnect happened to run first on the same database.
    await verify(exact(notes(page), '2026-10-18')).toBeVisible()
    const history = page.getByRole('region', { name: 'Attendance history' })
    await verify(history.getByRole('table').getByRole('button').first()).toBeVisible()
  }),
  cached('student-portal', 'student', workspace, async (page, verify) => {
    await verify(heading(page, 'My attendance')).toBeVisible()
    await verify(studentCalendarDay(page)).toBeVisible()
    await verify(button(page, 'Students')).toHaveCount(0)
    await verify(notes(page)).toHaveCount(0)
  }),
  pointsMutation('pages'),
  pointsMutation('manual'),
  pointsMutation('cst'),
  cached(
    'points-tally-export',
    'administrator',
    course('points'),
    async (page, verify) => {
      const tally = page.getByRole('region', { name: 'Course points tally' })
      await tally.getByLabel('Points per page').fill('5')
      await download(page, () => button(tally, 'Export Excel').click(), /\.xlsx$/, verify)
    },
    (page, verify) =>
      verify(
        button(page.getByRole('region', { name: 'Course points tally' }), 'Export Excel'),
      ).toBeEnabled(),
  ),
  cached('course-list', 'administrator', course(), async (page, verify) => {
    await verify(page.getByRole('link', { name: courseName, exact: true })).toBeVisible()
  }),
  courseEditor(true),
  courseEditor(false),
  courseStatus(true),
  courseStatus(false),
  rosterCreate(false),
  rosterCreate(true),
  addStudentAndMarkPresent(),
  studentEditor(
    'roster-edit',
    (page, value) => field(page, 'First name').fill(value),
    (page, verify, value) => verify(field(page, 'First name')).toHaveValue(value),
  ),
  studentEditor(
    'roster-deactivate',
    (page) => field(page, 'Active').uncheck(),
    (page, verify) => verify(field(page, 'Active')).not.toBeChecked(),
  ),
  enrollmentMutation(
    'course-enroll',
    (page) => membership(page, 'Fixture learner 0002'),
    (control) => control.check(),
    (check) => check.toBeChecked(),
    'Fixture learner 0002',
  ),
  enrollmentMutation(
    'course-withdraw',
    (page) => membership(page, 'Fixture learner 0009'),
    (control) => control.uncheck(),
    (check) => check.toBeChecked({ checked: false }),
    'Fixture learner 0009',
  ),
  enrollmentMutation(
    'course-group-assignment',
    (page) => field(page, `Course group: ${learner}`),
    (control) => control.selectOption({ label: 'Fixture group' }),
    (check) => check.toHaveValue(fixtureId('course-group')),
  ),
  enrollmentMutation(
    'folder-receipt',
    materials,
    (control) => control.check(),
    (check) => check.toBeChecked(),
  ),
  enrollmentMutation(
    'juz-receipt',
    (page) => field(page, `Qur’an juz’ received: ${learner}`),
    (control) => control.check(),
    (check) => check.toBeChecked(),
  ),
  cached('course-group-list', 'administrator', course('groups'), async (page, verify) => {
    await page.getByRole('link', { name: 'Course teacher assignments' }).click()
    await verify(
      page.locator('summary').filter({ has: exact(page, 'Fixture teacher 1') }),
    ).toBeVisible()
  }),
  mutation('course-group-create', 'administrator', ({ open, value }) => ({
    async setup(page) {
      await open(page, course('groups'))
      await button(page, 'Add group').click()
      await field(page, 'Group name').fill(value)
    },
    submit: save,
    local: (page, verify) => verify(heading(page, value)).toBeVisible(),
    async read(page, verify) {
      await open(page, course('groups'))
      await verify(button(page, value)).toBeVisible()
    },
  })),
  mutation('teacher-directory-save', 'administrator', ({ open, value }) => ({
    async setup(page) {
      await open(page, settings('teachers'))
      await button(page, 'Add teacher').click()
      await field(page, 'Name').fill(value)
      await field(page, 'Phone').fill('+12025550182')
    },
    submit: save,
    local: (page, verify) => verify(button(page, value)).toBeVisible(),
    async read(page, verify) {
      await open(page, settings('teachers'))
      await verify(button(page, value)).toBeVisible()
    },
  })),
  cached(
    'history-review',
    'administrator',
    `${workspace}&view=history&q=0001`,
    async (page, verify) => {
      await verify(heading(page, 'History & corrections')).toBeVisible()
      const record = page.locator('main ol > li').first()
      await button(record, 'Actions for record').click()
      await button(record, 'Record details').click()
      await verify(record.locator('pre')).toContainText('"payload"')
    },
  ),
  mutation('attendance-correction', 'administrator', ({ index, open, value }) => {
    const url = attendance(`2026-10-${24 - (index % 3)}`)
    const correction = (page) => button(page, `Correct this mark: ${learner}`)
    return {
      async setup(page) {
        await open(page, url)
        await correction(page).click()
        await field(page, 'Reason').fill(value)
      },
      submit: (page) => button(page, 'Append correction').click(),
      local: (page, verify) =>
        verify(
          page.getByLabel(`Attendance for ${learner}`).getByRole('button', { pressed: true }),
        ).toHaveCount(0),
      async read(page, verify) {
        await open(page, url)
        await verify(
          page.getByLabel(`Attendance for ${learner}`).getByRole('button', { pressed: true }),
        ).toHaveCount(0)
      },
      async server(page, verify) {
        await countEvents(
          page,
          verify,
          (payload) => payload.kind === 'reversal' && payload.reason === value,
          1,
          'administrator',
        )
      },
    }
  }),
  mutation('student-memorization', 'teacher', ({ index, open }) => {
    const url = (view) => `${workspace}&view=${view}&student=${studentId}&course=${courseId}`
    const from = String(101 + index)
    const to = String(102 + index)
    return {
      async setup(page, verify) {
        await open(page, url('record-pages'))
        await field(page, 'From page').fill(from)
        await field(page, 'To page').fill(to)
        await verify(button(page, 'Save pages')).toBeEnabled()
      },
      submit: (page) => button(page, 'Save pages').click(),
      local: (page, verify) => verify(exact(page, 'Saved.')).toBeVisible(),
      async read(page, verify) {
        await open(page, url('memorization'))
        await verify(exact(page, `${from} → ${to}`)).toBeVisible()
      },
    }
  }),
  cached(
    'course-roster-export',
    'teacher',
    `${workspace}&tab=roster&course=${courseId}`,
    async (page, verify) => {
      await button(page, 'Export students').click()
      await download(page, () => button(page, 'CSV').click(), /\.csv$/, verify)
    },
    (page, verify) => verify(button(page, 'Export students')).toBeVisible(),
  ),
  cached(
    'course-workbook',
    'administrator',
    course('students'),
    async (page, verify) => {
      await button(page, 'Export Excel').click()
      await download(page, () => button(page, 'Download Excel').click(), /\.xlsx$/, verify)
    },
    (page, verify) => verify(button(page, 'Export Excel')).toBeEnabled(),
  ),
  mutation('own-profile', 'teacher', ({ open, value }) => ({
    async setup(page) {
      await open(page, `${workspace}&view=profile`)
      await field(page, 'Name').fill(value)
    },
    submit: (page) => button(page, 'Save changes').click(),
    local: (page, verify) =>
      verify(page.getByRole('status').filter({ hasText: 'Profile saved' })).toBeVisible(),
    async read(page, verify) {
      await open(page, `${workspace}&view=profile`)
      await verify(field(page, 'Name')).toHaveValue(value)
    },
  })),
  cached(
    'local-language-theme',
    'teacher',
    workspace,
    async (page, verify) => {
      if ((await page.locator('html').getAttribute('dir')) !== 'rtl') {
        await profile(page)
        await button(page, 'Dark').click()
        await button(page, 'العربية').click()
      }
      await verify(page.locator('html')).toHaveAttribute('dir', 'rtl')
      await verify(page.locator('html')).toHaveAttribute('data-theme', 'dark')
      verify(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      ).toBe(true)
      await page.reload({ waitUntil: 'domcontentloaded' })
      await verify(page.locator('html')).toHaveAttribute('dir', 'rtl')
      await verify(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    },
    (page, verify) => verify(button(page, 'Profile')).toBeVisible(),
  ),
  {
    id: 'public-home',
    role: 'visitor',
    requirement: 'open page stays usable and a fresh visit requires a connection',
    flow({ open }) {
      const visible = async (page, verify) => {
        await verify(button(page, 'Sign in')).toBeVisible()
        await verify(page.getByRole('heading', { name: 'Attendance journey' })).toBeVisible()
      }
      const visit = async (page, verify) => {
        await open(page, '/')
        await visible(page, verify)
      }
      return {
        prepare: visit,
        async cold(page, verify) {
          // A failed navigation can replace its document after Playwright reports the error.
          const visit = await page.context().newPage()
          try {
            const engine = visit.context().browser().browserType().name()
            if (engine === 'chromium') {
              await verify(open(visit, '/')).rejects.toThrow(/ERR_INTERNET_DISCONNECTED/)
              return
            }
            // Firefox can reuse the previous document even with no-cache.
            // A pass-through route disables its HTTP cache for this visit.
            if (engine === 'firefox') await visit.route('**/*', (route) => route.continue())
            const offline =
              engine === 'firefox' ? /NS_ERROR_OFFLINE/ : /WebKit encountered an internal error/
            let failure
            visit.on('requestfailed', (request) => {
              if (request.isNavigationRequest()) failure = request.failure()?.errorText
            })
            await verify(open(visit, '/')).rejects.toThrow(offline)
            verify(failure).toMatch(offline)
            verify(visit.url()).toBe('about:blank')
          } finally {
            await visit.close()
          }
        },
        offline: visible,
        reconnect: visit,
      }
    },
  },
  {
    id: 'sign-out',
    role: 'teacher',
    freshSession: true,
    requirement: 'local privacy lock before server confirmation',
    flow({ open }) {
      async function leave(page, verify) {
        await profile(page)
        await button(page, 'Sign out').click()
        await verify(nav(page)).toHaveCount(0)
        verify(await page.evaluate(() => localStorage.getItem('halaqa-offline-access'))).toBeNull()
      }
      return {
        async prepare(page, verify) {
          await open(page, attendance())
          await verify(mark(page, 'present')).toBeVisible()
        },
        async cold(page, verify) {
          await open(page, attendance())
          await leave(page, verify)
          await open(page, attendance())
          await verify(mark(page, 'present')).toHaveCount(0)
        },
        offline: leave,
        async reconnect(page, verify) {
          await button(page, 'Sign out').click()
          await verify(button(page, 'Sign in')).toBeVisible()
          await open(page, workspace)
          await verify(field(page, 'Password')).toBeVisible()
        },
      }
    },
  },
  {
    id: 'fresh-sign-in',
    role: 'visitor',
    requirement: 'connection required with no misleading success',
    flow({ open, fixturePassword }) {
      const noPrivateContent = (page, verify) => verify(nav(page)).toHaveCount(0)
      async function attempt(page, verify) {
        await button(page, 'Sign in').click()
        const status = page.getByRole('status').filter({ hasText: 'Waiting for a connection' })
        await verify(page.getByRole('alert').or(status)).toContainText(
          /unavailable|connect|try again/i,
        )
        await verify(field(page, 'Phone number')).toHaveValue('+12025551002')
        await noPrivateContent(page, verify)
      }
      return {
        async prepare(page) {
          await open(page, workspace)
          await field(page, 'Phone number').fill('+12025551002')
          await field(page, 'Password').fill(fixturePassword)
        },
        async cold(page, verify) {
          await open(page, workspace)
          await verify(page.getByRole('main')).toBeVisible()
          await noPrivateContent(page, verify)
        },
        offline: attempt,
        async reconnect(page, verify) {
          await verify(field(page, 'Phone number')).toHaveValue('+12025551002')
          await button(page, 'Sign in').click()
          await verify(nav(page)).toBeVisible()
        },
      }
    },
  },
  connectionRequired(
    'telegram-diagnostics',
    'administrator',
    `${workspace}&view=telegram`,
    (page, verify) => verify(exact(page, 'No conversations.')).toBeVisible(),
    async (page, verify) => {
      await verify(heading(page, 'Telegram conversations')).toBeVisible()
      await verify(
        page
          .getByRole('status')
          .filter({ hasText: /Connect to .* to open this page|Checking your access/ }),
      ).toBeVisible()
      await verify(exact(page, 'No conversations.')).toHaveCount(0)
    },
  ),
  connectionRequired(
    'qr-scanner',
    'teacher',
    `${attendance()}&view=qr-scanner`,
    (page, verify) => verify(heading(page, 'QR attendance')).toBeVisible(),
    (page, verify) => verify(exact(page, 'The QR scanner is unavailable.')).toBeVisible(),
  ),
  connectionRequired(
    'account-settings',
    'administrator',
    settings('teachers'),
    (page, verify) => verify(button(page, 'Create accounts')).toBeEnabled(),
    async (page, verify) => {
      await verify(
        page.getByText(/Connect to .* to save administration changes/).first(),
      ).toBeVisible()
      await verify(button(page, 'Create accounts')).toBeDisabled()
    },
  ),
  connectionRequired(
    'private-qr-card-export',
    'administrator',
    `${settings('qr-cards')}&qrScope=all`,
    (page, verify) => verify(button(page, 'Download PDF')).toBeEnabled(),
    async (page, verify) => {
      await verify(nav(page)).toBeVisible()
      await verify(button(page, 'Download PDF')).toBeHidden()
    },
  ),
]
