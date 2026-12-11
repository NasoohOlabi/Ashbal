import { AlertDialog } from '@base-ui/react/alert-dialog'
import { Button } from '@base-ui/react/button'
import { useLayoutEffect, useRef, useState } from 'react'
import { attendanceToday } from './queryState'
import { useLanguage } from './useLanguage'

export function useAttendanceDateConfirmation(scope: string, date: string) {
  const { language, t } = useLanguage()
  const ar = language === 'ar'
  const [pending, setPending] = useState<(() => void) | null>(null)
  const approvedOn = useRef<string | null>(null)
  const cancel = useRef<HTMLButtonElement>(null)

  useLayoutEffect(() => {
    function reset() {
      approvedOn.current = null
      setPending(null)
    }
    function handleVisibility() {
      if (document.hidden) reset()
    }
    reset()
    document.addEventListener('visibilitychange', handleVisibility)
    return () => document.removeEventListener('visibilitychange', handleVisibility)
  }, [scope, date])

  function request(action: () => void) {
    const currentDay = attendanceToday()
    if (date === currentDay || approvedOn.current === currentDay) action()
    else setPending((previous) => previous ?? action)
  }

  const dialog = (
    <AlertDialog.Root
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open) setPending(null)
      }}
    >
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="fixed inset-0 z-50 bg-black/55" />
        <AlertDialog.Popup
          className="grade-dialog fixed inset-0 z-50 h-fit rounded-xl"
          initialFocus={cancel}
          dir={ar ? 'rtl' : 'ltr'}
        >
          <AlertDialog.Title className="text-lg font-semibold">
            {ar ? 'تأكيد تاريخ الحضور' : 'Confirm attendance date'}
          </AlertDialog.Title>
          <AlertDialog.Description className="mt-2">
            {ar ? 'سيُسجَّل الحضور لتاريخ ' : 'Attendance will be recorded for '}
            <time className="font-semibold" dateTime={date}>
              {new Intl.DateTimeFormat(ar ? 'ar-SY' : 'en-GB', {
                dateStyle: 'full',
                timeZone: 'UTC',
              }).format(new Date(`${date}T00:00:00Z`))}
            </time>
            {'.'}
          </AlertDialog.Description>
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <AlertDialog.Close ref={cancel} className="secondary min-h-11">
              {t('Cancel')}
            </AlertDialog.Close>
            <Button
              className="primary min-h-11"
              onClick={() => {
                if (!pending) return
                approvedOn.current = attendanceToday()
                setPending(null)
                pending()
              }}
            >
              {ar ? 'التسجيل لهذا التاريخ' : 'Record for this date'}
            </Button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  )

  return { request, dialog }
}
