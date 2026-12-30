// @vitest-environment happy-dom
import { ArrowLeft, BookOpen, Plus, Trash2 } from 'lucide-react'
import { act, createRef, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest-runner'
import {
  bilingual,
  Button,
  DestinationCard,
  DestinationLink,
  Dialog,
  IconButton,
  isNumericValueInRange,
  localizedDynamic,
  NumericField,
  useBilingual,
} from '../src/ui'
import { LanguageContext, type Language } from '../src/useLanguage'
import { WorkspaceBackButton } from '../src/WorkspaceBackButton'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const mounted: { root: Root; container: HTMLDivElement }[] = []

function render(node: ReactNode, language: Language = 'en') {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => {
    root.render(
      <LanguageContext.Provider value={{ language, setLanguage: () => {} }}>
        {node}
      </LanguageContext.Provider>,
    )
  })
  mounted.push({ root, container })
  return container
}

afterEach(() => {
  while (mounted.length) {
    const entry = mounted.pop()!
    act(() => {
      entry.root.unmount()
    })
    entry.container.remove()
  }
})

describe('localized helpers', () => {
  it('selects English or Arabic copy and exposes useBilingual()', () => {
    expect(bilingual('en', { en: 'Save', ar: 'حفظ' })).toBe('Save')
    expect(bilingual('ar', { en: 'Save', ar: 'حفظ' })).toBe('حفظ')
    expect(localizedDynamic('أحمد العلي')).toBe('أحمد العلي')

    function Probe() {
      const tr = useBilingual()
      return <p>{tr({ en: 'Students', ar: 'الطلاب' })}</p>
    }

    expect(render(<Probe />, 'en').textContent).toBe('Students')
    expect(render(<Probe />, 'ar').textContent).toBe('الطلاب')
  })
})

describe('IconButton and WorkspaceBackButton', () => {
  it('renders type="button", icon-button class, aria-label, title, and hidden svg', () => {
    const onClick = vi.fn()
    const ref = createRef<HTMLButtonElement>()
    const label = bilingual('en', { en: 'Add student', ar: 'إضافة طالب' })
    const container = render(
      <IconButton
        ref={ref}
        icon={Plus}
        label={label}
        size={18}
        className="extra-action"
        popoverTarget="menu"
        onClick={onClick}
      />,
    )
    const button = container.querySelector('button')!
    expect(ref.current).toBe(button)
    expect(button.type).toBe('button')
    expect(button.className).toBe('icon-button extra-action')
    expect(button.getAttribute('aria-label')).toBe('Add student')
    expect(button.getAttribute('title')).toBe('Add student')
    expect(button.getAttribute('popovertarget')).toBe('menu')

    const svg = button.querySelector('svg')!
    expect(svg.getAttribute('aria-hidden')).toBe('true')
    expect(svg.getAttribute('focusable')).toBe('false')
    expect(svg.classList.contains('icon-directional')).toBe(false)

    act(() => {
      button.click()
    })
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('applies icon-directional when directional is true and matches WorkspaceBackButton DOM', () => {
    const onClick = vi.fn()
    const container = render(
      <WorkspaceBackButton label="العودة إلى الطلاب" onClick={onClick} />,
      'ar',
    )
    const button = container.querySelector('button')!
    expect(button.type).toBe('button')
    expect(button.className).toBe('icon-button workspace-page-back')
    expect(button.getAttribute('aria-label')).toBe('العودة إلى الطلاب')
    expect(button.getAttribute('title')).toBe('العودة إلى الطلاب')

    const svg = button.querySelector('svg')!
    expect(svg.classList.contains('icon-directional')).toBe(true)
    expect(svg.getAttribute('aria-hidden')).toBe('true')
    expect(svg.getAttribute('focusable')).toBe('false')
    expect(svg.getAttribute('width')).toBe('20')
    expect(svg.getAttribute('height')).toBe('20')

    act(() => {
      button.click()
    })
    expect(onClick).toHaveBeenCalledTimes(1)
  })
})

describe('Button', () => {
  it('renders variants, default type="button", optional icon, and localized label', () => {
    const container = render(
      <>
        <Button variant="primary" label={bilingual('en', { en: 'Save', ar: 'حفظ' })} />
        <Button
          variant="secondary"
          type="submit"
          label={bilingual('en', { en: 'Cancel', ar: 'إلغاء' })}
        />
        <Button
          variant="danger"
          icon={Trash2}
          label={bilingual('ar', { en: 'Delete', ar: 'حذف' })}
        />
      </>,
    )
    const [primary, secondary, danger] = Array.from(container.querySelectorAll('button'))
    expect(primary.type).toBe('button')
    expect(primary.classList.contains('primary')).toBe(true)
    expect(primary.dataset.variant).toBe('primary')
    expect(primary.textContent).toBe('Save')

    expect(secondary.type).toBe('submit')
    expect(secondary.classList.contains('secondary')).toBe(true)
    expect(secondary.dataset.variant).toBe('secondary')

    expect(danger.type).toBe('button')
    expect(danger.dataset.variant).toBe('danger')
    expect(danger.textContent).toBe('حذف')
    const svg = danger.querySelector('svg')!
    expect(svg.getAttribute('aria-hidden')).toBe('true')
    expect(svg.getAttribute('focusable')).toBe('false')
  })
})

describe('NumericField', () => {
  it('always renders type="text" with numeric/decimal inputMode and bound label/id', () => {
    const container = render(
      <>
        <NumericField
          label={bilingual('en', { en: 'Birth year', ar: 'سنة الميلاد' })}
          placeholder="2012"
          value="2012"
          onChange={() => {}}
        />
        <NumericField
          id="score-input"
          mode="decimal"
          label={bilingual('en', { en: 'Score', ar: 'الدرجة' })}
          value="9.5"
          onChange={() => {}}
        />
      </>,
    )
    const labels = Array.from(container.querySelectorAll('label'))
    const inputs = Array.from(container.querySelectorAll('input'))

    expect(inputs[0].type).toBe('text')
    expect(inputs[0].getAttribute('type')).not.toBe('number')
    expect(inputs[0].getAttribute('inputmode')).toBe('numeric')
    expect(inputs[0].getAttribute('pattern')).toBe('[0-9]*')
    expect(inputs[0].id).toBeTruthy()
    expect(labels[0].getAttribute('for')).toBe(inputs[0].id)

    expect(inputs[1].id).toBe('score-input')
    expect(labels[1].getAttribute('for')).toBe('score-input')
    expect(inputs[1].type).toBe('text')
    expect(inputs[1].getAttribute('inputmode')).toBe('decimal')
    expect(inputs[1].getAttribute('pattern')).toBe('[0-9]*[.,]?[0-9]*')
  })

  it('validates min/max ranges with localized custom validity messages', () => {
    const enError = bilingual('en', {
      en: 'Enter a birth year between 1900 and 2026.',
      ar: 'أدخل سنة ميلاد بين 1900 و2026.',
    })
    const arError = bilingual('ar', {
      en: 'Enter a birth year between 1900 and 2026.',
      ar: 'أدخل سنة ميلاد بين 1900 و2026.',
    })

    expect(isNumericValueInRange('', { mode: 'integer', min: 1900, max: 2026 })).toBe(true)
    expect(isNumericValueInRange('2012', { mode: 'integer', min: 1900, max: 2026 })).toBe(true)
    expect(isNumericValueInRange('1899', { mode: 'integer', min: 1900, max: 2026 })).toBe(false)
    expect(isNumericValueInRange('2027', { mode: 'integer', min: 1900, max: 2026 })).toBe(false)
    expect(isNumericValueInRange('2012.5', { mode: 'integer', min: 1900, max: 2026 })).toBe(false)
    expect(isNumericValueInRange('abc', { mode: 'integer', min: 1900, max: 2026 })).toBe(false)
    expect(isNumericValueInRange('9.5', { mode: 'decimal', min: 0, max: 10 })).toBe(true)
    expect(isNumericValueInRange('10.5', { mode: 'decimal', min: 0, max: 10 })).toBe(false)

    const ref = createRef<HTMLInputElement>()
    const container = render(
      <>
        <NumericField
          ref={ref}
          label={bilingual('en', { en: 'Birth year', ar: 'سنة الميلاد' })}
          min={1900}
          max={2026}
          rangeError={enError}
          value="1850"
          onChange={() => {}}
        />
        <NumericField
          label={bilingual('ar', { en: 'Birth year', ar: 'سنة الميلاد' })}
          min={1900}
          max={2026}
          rangeError={arError}
          value="2099"
          onChange={() => {}}
        />
        <NumericField
          label={bilingual('en', { en: 'Birth year', ar: 'سنة الميلاد' })}
          min={1900}
          max={2026}
          rangeError={enError}
          value="2012"
          onChange={() => {}}
        />
      </>,
    )

    const [belowMin, aboveMax, valid] = Array.from(container.querySelectorAll('input'))
    expect(ref.current).toBe(belowMin)
    expect(belowMin.validity.valid).toBe(false)
    expect(belowMin.validity.customError).toBe(true)
    expect(belowMin.validationMessage).toBe('Enter a birth year between 1900 and 2026.')

    expect(aboveMax.validity.valid).toBe(false)
    expect(aboveMax.validationMessage).toBe('أدخل سنة ميلاد بين 1900 و2026.')

    expect(valid.validity.valid).toBe(true)
    expect(valid.validationMessage).toBe('')
  })
})

describe('DestinationLink and DestinationCard', () => {
  it('renders one full-surface anchor named by its heading with sibling actions outside', () => {
    const onDelete = vi.fn()
    const container = render(
      <DestinationCard
        heading={bilingual('en', { en: 'Memorization', ar: 'الحفظ' })}
        value="12"
        description={bilingual('en', { en: 'Recorded pages', ar: 'الصفحات المسجلة' })}
        icon={BookOpen}
        href="/?page=app&view=memorization"
        actions={
          <IconButton
            icon={Trash2}
            label={bilingual('en', { en: 'Remove', ar: 'إزالة' })}
            onClick={onDelete}
          />
        }
      />,
    )

    const links = container.querySelectorAll('a')
    expect(links).toHaveLength(1)
    const link = links[0]
    expect(link.getAttribute('href')).toBe('/?page=app&view=memorization')

    const heading = container.querySelector('h3')!
    expect(heading.textContent).toBe('Memorization')
    expect(link.getAttribute('aria-labelledby')).toBe(heading.id)
    expect(link.contains(heading)).toBe(true)
    expect(link.textContent).toContain('12')

    const actionButton = container.querySelector('button[aria-label="Remove"]')!
    expect(link.contains(actionButton)).toBe(false)
    act(() => {
      ;(actionButton as HTMLButtonElement).click()
    })
    expect(onDelete).toHaveBeenCalledTimes(1)
  })

  it('renders a single native button when onNavigate is passed without href', () => {
    const onNavigate = vi.fn()
    const container = render(
      <DestinationLink
        heading={bilingual('en', { en: 'Attendance', ar: 'الحضور' })}
        onNavigate={onNavigate}
      />,
    )
    expect(container.querySelectorAll('a')).toHaveLength(0)
    const button = container.querySelector('button')!
    expect(button.type).toBe('button')
    const headingId = button.getAttribute('aria-labelledby')!
    expect(container.querySelector(`#${CSS.escape(headingId)}`)?.textContent).toBe('Attendance')
    act(() => {
      button.click()
    })
    expect(onNavigate).toHaveBeenCalledTimes(1)
  })

  it('renders a static non-interactive surface when unavailable', () => {
    const container = render(
      <DestinationCard
        heading={bilingual('en', { en: 'Summary', ar: 'الملخص' })}
        value="—"
        unavailable
      />,
    )
    expect(container.querySelectorAll('a')).toHaveLength(0)
    expect(container.querySelectorAll('button')).toHaveLength(0)
    expect(container.querySelector('[tabindex]')).toBeNull()
    expect(container.querySelector('[data-unavailable="true"]')).not.toBeNull()
    expect(container.textContent).toContain('Summary')
  })
})

describe('Dialog', () => {
  it('renders RTL-safe @base-ui/react dialog with localized close IconButton', () => {
    const onOpenChange = vi.fn()
    render(
      <Dialog
        open
        onOpenChange={onOpenChange}
        title={bilingual('ar', { en: 'Student details', ar: 'تفاصيل الطالب' })}
        description={bilingual('ar', { en: 'Edit profile', ar: 'تعديل الملف' })}
        closeLabel={bilingual('ar', { en: 'Close', ar: 'إغلاق' })}
        footer={<Button variant="primary" label={bilingual('ar', { en: 'Save', ar: 'حفظ' })} />}
      >
        <p>محتوى الحوار</p>
      </Dialog>,
      'ar',
    )

    const popup = document.body.querySelector('[role="dialog"]')!
    expect(popup).not.toBeNull()
    expect(popup.getAttribute('dir')).toBe('rtl')
    expect(popup.textContent).toContain('تفاصيل الطالب')
    expect(popup.textContent).toContain('تعديل الملف')
    expect(popup.textContent).toContain('محتوى الحوار')

    const closeButton = popup.querySelector('button[aria-label="إغلاق"]') as HTMLButtonElement
    expect(closeButton).not.toBeNull()
    expect(closeButton.title).toBe('إغلاق')
    expect(closeButton.type).toBe('button')

    act(() => {
      closeButton.click()
    })
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})

// Compile-time type safety assertions (verified by `tsc -b` via `bun run typecheck`).
export function _compileTimeTypeChecks() {
  const ok = bilingual('en', { en: 'Save', ar: 'حفظ' })
  return (
    <>
      {/* @ts-expect-error raw unlocalized string cannot be passed to IconButton */}
      <IconButton label="Save" icon={Plus} />
      {/* @ts-expect-error IconButton forbids children */}
      <IconButton label={ok} icon={ArrowLeft}>
        Back
      </IconButton>
      {/* @ts-expect-error Button rejects unknown variants */}
      <Button variant="ghost" label={ok} />
      {/* @ts-expect-error raw unlocalized string cannot be passed to Button */}
      <Button variant="primary" label="Save" />
      {/* @ts-expect-error NumericField forbids type="number" */}
      <NumericField label={ok} type="number" />
      {/* @ts-expect-error DestinationCard requires href, onNavigate, or unavailable */}
      <DestinationCard heading={ok} />
    </>
  )
}
