import { useEffect, useState } from 'react'
import type { DirectRoom } from './directMessagesApi'

// Only the title and room list survive a short trip to another section. Never
// retain transcripts, contacts or drafts, or write private previews to disk.
function recent<T>() {
  let value: T | undefined
  let savedAt = -Infinity
  return {
    read: () => (performance.now() - savedAt < 60_000 ? value : undefined),
    fresh: () => performance.now() - savedAt < 15_000,
    save(next: T) {
      value = next
      savedAt = performance.now()
    },
    clear() {
      value = undefined
      savedAt = -Infinity
    },
  }
}

// Workspace is keyed by account, role and write access.
export function useInboxPreview(connected: boolean, inConversation: boolean) {
  const [preview] = useState(() => ({
    title: recent<string>(),
    rooms: recent<DirectRoom[]>(),
  }))
  useEffect(() => {
    const clear = () => {
      preview.title.clear()
      preview.rooms.clear()
    }
    if (!connected || !navigator.onLine) clear()
    if (inConversation) preview.rooms.clear()
    window.addEventListener('offline', clear)
    return () => window.removeEventListener('offline', clear)
  }, [connected, inConversation, preview])
  return preview
}

export type InboxPreview = ReturnType<typeof useInboxPreview>
