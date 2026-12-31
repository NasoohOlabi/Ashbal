import { Button } from '@base-ui/react/button'
import { SendHorizontal } from 'lucide-react'
import { type ComponentProps, type RefObject, useLayoutEffect, useRef } from 'react'
import { useLanguage } from '../useLanguage'
import './chat.css'

type ComposerProps = Pick<
  ComponentProps<'textarea'>,
  'onKeyDown' | 'maxLength' | 'aria-invalid' | 'enterKeyHint'
> & {
  tab: string
  label: string
  placeholder?: string
  sendLabel: string
  disabled: boolean
  readOnly: boolean
  value: string
  onChange: (value: string) => void
  inputRef?: RefObject<HTMLTextAreaElement | null>
}

export function ChatComposer({
  tab,
  label,
  placeholder = label,
  sendLabel,
  disabled,
  readOnly,
  value,
  onChange,
  inputRef,
  ...field
}: ComposerProps) {
  const { language } = useLanguage()
  const localInput = useRef<HTMLTextAreaElement>(null)
  const ref = inputRef ?? localInput

  useLayoutEffect(() => {
    const input = ref.current
    if (!input || CSS.supports('field-sizing', 'content')) return
    const fit = () => {
      input.style.height = '0px'
      input.style.height = `${input.scrollHeight}px`
    }
    fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [ref, value])

  return (
    <div className="chat-composer">
      <div className="chat-tab" aria-live="polite">
        {tab}
      </div>
      <div className="chat-compose">
        <textarea
          {...field}
          ref={ref}
          aria-label={label}
          placeholder={placeholder}
          rows={1}
          dir={value.trim() ? 'auto' : language === 'ar' ? 'rtl' : 'ltr'}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          readOnly={readOnly}
          autoComplete="off"
        />
        <Button
          type="submit"
          className="chat-send"
          aria-label={sendLabel}
          title={sendLabel}
          disabled={disabled}
        >
          <SendHorizontal size={21} fill="currentColor" aria-hidden="true" />
        </Button>
      </div>
    </div>
  )
}
