const week = 7 * 24 * 60 * 60 * 1000
const preference = (userId: string) => `ashbal:message-prompt:${userId}`

export function canSuggestNotifications(userId: string) {
  if (!('Notification' in window) || Notification.permission !== 'default') return false
  try {
    const saved = localStorage.getItem(preference(userId))
    return saved === null || (saved !== 'never' && Number(saved) <= Date.now())
  } catch {
    // Don't ask if the browser can't remember a dismissal.
    return false
  }
}

export function rememberChoice(userId: string, choice: 'later' | 'never') {
  try {
    localStorage.setItem(
      preference(userId),
      choice === 'never' ? choice : String(Date.now() + week),
    )
  } catch {
    // The card can still be dismissed for this visit.
  }
}
