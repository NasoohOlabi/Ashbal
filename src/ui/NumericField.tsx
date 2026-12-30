import { useId, type ComponentPropsWithRef } from 'react'
import type { LocalizedText } from './localized'

export type NumericFieldMode = 'integer' | 'decimal'

export type NumericFieldProps = Omit<
  ComponentPropsWithRef<'input'>,
  'children' | 'className' | 'inputMode' | 'type'
> & {
  label: LocalizedText
  mode?: NumericFieldMode
  className?: string
  inputClassName?: string
}

const defaultPattern: Record<NumericFieldMode, string> = {
  integer: '[0-9]*',
  decimal: '[0-9]*[.,]?[0-9]*',
}

export function NumericField({
  label,
  mode = 'integer',
  id,
  pattern,
  className,
  inputClassName,
  ...inputProps
}: NumericFieldProps) {
  const generatedId = useId()
  const fieldId = id ?? generatedId
  return (
    <label htmlFor={fieldId} className={className}>
      {label}
      <input
        {...inputProps}
        id={fieldId}
        type="text"
        inputMode={mode === 'decimal' ? 'decimal' : 'numeric'}
        pattern={pattern ?? defaultPattern[mode]}
        className={inputClassName}
      />
    </label>
  )
}
