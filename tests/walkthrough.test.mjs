// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest-runner'
import { WorkspaceNavigation } from '../src/WorkspaceNavigation'
import { Walkthrough } from '../src/walkthrough/Walkthrough'
import { tours } from '../src/walkthrough/catalog'

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
})
const container = document.createElement('div')
const root = createRoot(container)
function render(node) {
  act(() => root.render(node))
}

afterEach(() => {
  render(null)
  vi.unstubAllGlobals()
  localStorage.clear()
})

for (const role of ['student', 'teacher']) {
  it(`covers each ${role} navigation destination with one bilingual tour step`, () => {
    const audience =
      role === 'student'
        ? {
            workspaceRole: role,
            studentCourse: { id: 'course', pointsEnabled: true, hasHomework: true },
          }
        : { workspaceRole: role, pointsEnabled: true }
    render(
      createElement(WorkspaceNavigation, { ...audience, contentReady: false, leave: () => {} }),
    )
    const targets = Array.from(container.querySelectorAll('nav button, nav a'), (node) =>
      node.getAttribute('data-tour'),
    )
    expect(targets.sort(), 'Update tourTarget and src/walkthrough/catalog.ts together').toEqual(
      Object.keys(tours[role]).sort(),
    )
    for (const copy of Object.values(tours[role])) {
      expect(copy.en).toMatch(/[a-z]/i)
      expect(copy.ar).toMatch(/\p{Script=Arabic}/u)
    }
  })
}

it('keeps the replay button and scopes dismissal to the account and role', () => {
  const prompt = (userId, audience) => {
    render(createElement(Walkthrough, { key: userId + audience, userId, audience }))
    return container.querySelectorAll('button')
  }
  const invitation = prompt('one', 'student')
  expect(invitation).toHaveLength(2)
  act(() => invitation[1].click())
  expect(prompt('two', 'student')).toHaveLength(2)
  expect(prompt('one', 'teacher')).toHaveLength(2)
  expect(prompt('one', 'student')).toHaveLength(1)
})

it('leaves replay available when device storage is blocked', () => {
  vi.stubGlobal('localStorage', undefined)
  render(createElement(Walkthrough, { userId: 'one', audience: 'teacher' }))
  expect(container.querySelectorAll('button')).toHaveLength(1)
})
