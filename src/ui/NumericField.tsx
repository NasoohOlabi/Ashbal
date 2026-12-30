import { useId, useLayoutEffect, useRef, type ComponentPropsWithRef, type Ref } from 'react'
import type { LocalizedText } from './localized'
import { isNumericValueInRange, type NumericFieldMode } from './numeric'

export type NumericFieldProps = Omit<
  ComponentPropsWithRef<'input'>,
  'children' | 'className' | 'inputMode' | 'max' | 'min' | 'type'
> & {
  label: LocalizedText
  mode?: NumericFieldMode
  min?: number
  max?: number
  rangeError?: LocalizedText
  className?: string
  inputClassName?: string
}

const defaultPattern: Record<NumericFieldMode, string> = {
  integer: '[0-9]*',
  decimal: '[0-9]*[.,]?[0-9]*',
}

function defaultRangeMessage(label: LocalizedText, min?: number, max?: number): string {
  if (min !== undefined && max !== undefined) return `${label} (${min}–${max})`
  if (min !== undefined) return `${label} (≥ ${min})`
  if (max !== undefined) return `${label} (≤ ${max})`
  return label
}

function assignRef<T>(ref: Ref<T> | undefined, value: T | null) {
  if (typeof ref === 'function') return ref(value)
  if (ref) ref.current = value
  return undefined
}

export function NumericField({
  label,
  mode = 'integer',
  min,
  max,
  rangeError,
  id,
  pattern,
  className,
  inputClassName,
  ref,
  onChange,
  ...inputProps
}: NumericFieldProps) {
  const generatedId = useId()
  const fieldId = id ?? generatedId
  const internalRef = useRef<HTMLInputElement | null>(null)
  const hasRange = min !== undefined || max !== undefined

  const syncValidity = (element: HTMLInputElement | null) => {
    if (!element) return
    if (!hasRange) {
      element.setCustomValidity('')
      return
    }
    const valid = isNumericValueInRange(element.value, { mode, min, max })
    element.setCustomValidity(valid ? '' : (rangeError ?? defaultRangeMessage(label, min, max)))
  }

  useLayoutEffect(() => {
    syncValidity(internalRef.current)
  })

  return (
    <label htmlFor={fieldId} className={className}>
      {label}
      <input
        {...inputProps}
        ref={(node) => {
          internalRef.current = node
          syncValidity(node)
          return assignRef(ref, node)
        }}
        id={fieldId}
        type="text"
        inputMode={mode === 'decimal' ? 'decimal' : 'numeric'}
        pattern={pattern ?? defaultPattern[mode]}
        className={inputClassName}
        onChange={(event) => {
          syncValidity(event.currentTarget)
          onChange?.(event)
        }}
      />
    </label>
  )
}
