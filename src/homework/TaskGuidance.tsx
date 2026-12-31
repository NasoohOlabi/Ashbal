import { Info, X } from 'lucide-react'
import { Popover } from '@base-ui/react/popover'
import { useLanguage } from '../useLanguage'
import type { HomeworkTask } from './api'

export function TaskGuidance({
  task,
}: {
  task: Pick<HomeworkTask, 'label' | 'guidance' | 'type'>
}) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const name = task.label[language]
  const label = ar ? `إرشادات ${name}` : `Grading guidance for ${name}`
  const fallback =
    task.type === 'choice'
      ? ar
        ? 'اختر إجابة تصف ما حدث.'
        : 'Choose the answer that describes what happened.'
      : task.type === 'count'
        ? ar
          ? 'أدخل العدد الفعلي.'
          : 'Enter the actual count.'
        : ar
          ? 'اختر الرقم الذي يعبّر عن اليوم.'
          : 'Choose the number that reflects the day.'
  return (
    <Popover.Root>
      <Popover.Trigger className="homework-guidance-trigger" aria-label={label} title={label}>
        <Info size={16} aria-hidden="true" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          sideOffset={8}
          collisionPadding={12}
          className="homework-guidance-position"
        >
          <Popover.Popup className="homework-guidance" dir={ar ? 'rtl' : 'ltr'}>
            <header>
              <Popover.Title>{name}</Popover.Title>
              <Popover.Close
                className="icon-button"
                aria-label={ar ? 'إغلاق الإرشادات' : 'Close guidance'}
              >
                <X size={18} aria-hidden="true" />
              </Popover.Close>
            </header>
            <Popover.Description>{task.guidance?.[language] ?? fallback}</Popover.Description>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}
