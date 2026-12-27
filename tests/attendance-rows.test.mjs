// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest-runner'
import { LanguageContext } from '../src/useLanguage'

// Every row renders one Toggle. Count that boundary while keeping the real control
// so its own focus and press state updates don't count as row renders.
const rendered = vi.fn()
vi.doMock('@base-ui/react/toggle', async (original) => {
  const { Toggle } = await original()
  return {
    Toggle(props) {
      rendered(props.pressed)
      return createElement(Toggle, props)
    },
  }
})

const { AttendanceRows } = await import('../src/AttendanceRows')

const student = (id) => ({
  id,
  name: id,
  groupName: 'Group',
  teacherName: 'Teacher',
  status: null,
  correctable: false,
  exiting: false,
})
const english = { language: 'en', setLanguage: () => {} }
function mount({ onTestFinished }) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  onTestFinished(() => {
    act(() => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })
  const render = (rows, overrides = {}, locale = english) => {
    rendered.mockClear()
    const handlers = { onOpenStudent: vi.fn(), onMark: vi.fn(), onCorrect: vi.fn() }
    act(() =>
      root.render(
        createElement(
          LanguageContext.Provider,
          { value: locale },
          createElement(AttendanceRows, {
            rows,
            showGroupName: true,
            showTeacher: true,
            canCorrect: true,
            ...handlers,
            ...overrides,
          }),
        ),
      ),
    )
    return handlers
  }
  return { render, find: (selector) => host.querySelector(selector) }
}

test('only the marked row renders on tap and confirmation, with current callbacks on skipped rows', (context) => {
  const { render, find } = mount(context)
  const rows = () => ['A', 'B', 'C'].map(student)
  const initial = render(rows())
  expect(rendered).toHaveBeenCalledTimes(3)
  const toggle = find('[data-student-id="B"] .attendance-present')
  act(() => toggle.click())
  expect(initial.onMark).toHaveBeenCalledWith('B', 'present')
  const marked = (correctable) =>
    rows().map((row) => (row.id === 'B' ? { ...row, status: 'present', correctable } : row))
  render(marked(false))
  expect(rendered.mock.calls).toEqual([[true]])
  expect(toggle.getAttribute('aria-pressed')).toBe('true')
  expect(find('.attendance-correct-button')).toBeNull()
  render(marked(true))
  expect(rendered.mock.calls).toEqual([[true]])
  const latest = render(marked(true).reverse())
  expect(rendered).not.toHaveBeenCalled()
  const name = find('[data-student-id="A"] .student-name-link')
  act(() => {
    name.click()
    toggle.click()
    find('.attendance-correct-button').click()
  })
  expect(latest.onOpenStudent).toHaveBeenCalledWith('A', name)
  expect(latest.onMark).toHaveBeenCalledWith('B', null)
  expect(latest.onCorrect).toHaveBeenCalledWith('B')
})

test('peer and absence cues, Excused, filter exits and shared controls stay live', (context) => {
  const { render, find } = mount(context)
  const update = (patch, controls, locale) =>
    render(
      [{ ...student('A'), checkDates: '2026-01-03', ...patch }, student('B')],
      controls,
      locale,
    )
  update({})
  expect(find('small').textContent).toContain('2026-01-03')
  update({ checkDates: '2026-01-05' })
  expect(rendered.mock.calls).toEqual([[false]])
  expect(find('small').textContent).toContain('2026-01-05')
  update({ peerLabel: 'Pending on peer' })
  expect(rendered.mock.calls).toEqual([[false]])
  expect(find('small')).toBeNull()
  expect(find('.attendance-excused-cue').textContent).toBe('Pending on peer')
  update({ peerLabel: 'Pending on peer', checkDates: '2026-01-03' })
  expect(rendered).not.toHaveBeenCalled()
  update({ status: 'excused' })
  expect(find('.attendance-excused-cue').textContent).toBe('excused')
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  update({ status: 'excused', exiting: true })
  expect(rendered.mock.calls).toEqual([[false]])
  expect(find('[data-attendance-exiting]').inert).toBe(true)
  render([student('B')])
  expect(rendered).not.toHaveBeenCalled()
  expect(find('[data-student-id="A"]')).toBeNull()
  render([student('B')], { disabled: true })
  expect(find('.attendance-present').disabled).toBe(true)
  render([student('B')], { disabled: true }, { ...english, language: 'ar' })
  expect(find('.attendance-present').title).toBe('حاضر')
})
