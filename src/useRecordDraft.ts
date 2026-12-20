import { useState } from 'react'

// A warm form can receive a fresher record after it opens. Follow those
// reads until the first edit, then preserve both the draft and the original
// revision. Submitting against a newer, unseen revision could lose an edit.
export function useRecordDraft<T extends object>(record: T) {
  const [draft, setDraft] = useState<T>()
  function change(patch: Partial<T>) {
    setDraft((current) => ({ ...(current ?? record), ...patch }))
  }
  return [draft ?? record, change] as const
}
